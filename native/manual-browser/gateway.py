"""Private manual Chrome for the T3 localhost tunnel. No WebDriver or debugging port."""
import asyncio
import json
import os
import re
import secrets
import socket
import time
from collections import deque
from pathlib import Path

from aiohttp import WSMsgType, web
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

ROOT = Path(__file__).resolve().parent
RUNTIME = Path(os.environ["RUNTIME_DIRECTORY"])
RFB = RUNTIME / "desktop.sock"
DISPLAY = ":174"
MARKER = RUNTIME / "sharing"


RESUME = Path.home() / ".t3-browser-resume"
ADDRESS = b"\0t3.research.v3." + RUNTIME.name.encode()


def restore_session():
    # A service upgrade can restore open windows without granting any access.
    return RESUME.is_file() or os.environ.get("T3_MANUAL_RESTORE") == "1"


def sharing():
    try:
        pid = int(MARKER.read_text())
        return pid > 0 and Path(f"/proc/{pid}/comm").read_text().strip() == "agent_host.py"
    except (OSError, ValueError):
        return False


LOCAL = re.compile(r"(?:localhost|127\.0\.0\.1|\[::1\]):[0-9]{1,5}")
HEADERS = {
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'; "
                               "base-uri 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; "
                               "img-src 'self' data: blob:; connect-src 'self'",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}


async def stop(proc):
    if proc.returncode is None:
        proc.terminate()
        try:
            await asyncio.wait_for(proc.wait(), 8)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()


class Desktop:
    def __init__(self):
        self.children = []
        self.lock = asyncio.Lock()
        self.connected = False
        self.retire = None

    async def close(self):
        async with self.lock:
            if not self.connected:
                if sharing() and self.children and all(p.returncode is None for p in self.children):
                    self.idle(delay=15)
                else:
                    await self.shutdown()

    async def shutdown(self):
        for proc in reversed(self.children):
            await stop(proc)
        self.children.clear()
        RFB.unlink(missing_ok=True)
        MARKER.unlink(missing_ok=True)

    async def start(self):
        async with self.lock:
            if self.retire:
                self.retire.cancel()
            if self.children and all(p.returncode is None for p in self.children):
                return
            await self.shutdown()
            auth = RUNTIME / "Xauthority"
            auth.touch(mode=0o600)
            xauth = await asyncio.create_subprocess_exec(
                "/usr/bin/xauth", "-f", str(auth), "source", "-", stdin=asyncio.subprocess.PIPE)
            await xauth.communicate(f"add {DISPLAY} . {secrets.token_hex(16)}\n".encode())
            if xauth.returncode:
                raise RuntimeError("Could not authorize X display")
            env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG") if k in os.environ}
            env.update(DISPLAY=DISPLAY, XAUTHORITY=str(auth), XDG_RUNTIME_DIR=str(RUNTIME))
            async def spawn(*args):
                proc = await asyncio.create_subprocess_exec(
                    *args, env=env, stdin=asyncio.subprocess.DEVNULL,
                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
                self.children.append(proc)
                return proc

            # The VNC socket is accessible only to this dedicated uid. No TCP VNC or X11.
            server = await spawn("/usr/bin/Xtigervnc", DISPLAY, "-auth", str(auth),
                                 "-nolisten", "tcp", "-geometry", "1280x800", "-depth", "24",
                                 "-rfbport", "-1", "-rfbunixpath", str(RFB), "-rfbunixmode", "0600",
                                 "-SecurityTypes", "None", "-localhost", "-noreset",
                                 "-AcceptCutText=0", "-SendCutText=0", "-IdleTimeout", "900")
            async with asyncio.timeout(8):
                while not RFB.is_socket():
                    if server.returncode is not None:
                        raise RuntimeError("Desktop unavailable")
                    await asyncio.sleep(.05)
            await spawn("/usr/bin/openbox", "--config-file", str(ROOT / "openbox.xml"))
            await spawn("/usr/bin/google-chrome-stable", "--no-first-run", "--no-default-browser-check",
                        "--start-maximized", "--restore-last-session" if restore_session() else
                        "about:blank")

    async def open_share_page(self):
        # Only a fixed, installed extension URL can be opened by the viewer.
        manifest = ROOT / "messaging" / "local.t3.research.json"
        origin, = json.loads(manifest.read_text())["allowed_origins"]
        if not re.fullmatch(r"chrome-extension://[a-p]{32}/", origin):
            raise ValueError("Invalid extension origin")
        async with self.lock:
            if not self.connected or not self.children or self.children[-1].returncode is not None:
                raise RuntimeError("Chrome is not running")
            env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG") if k in os.environ}
            env.update(DISPLAY=DISPLAY, XAUTHORITY=str(RUNTIME / "Xauthority"), XDG_RUNTIME_DIR=str(RUNTIME))
            proc = await asyncio.create_subprocess_exec(
                "/usr/bin/google-chrome-stable", "--new-tab", origin + "share.html",
                env=env, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            try:
                if await asyncio.wait_for(proc.wait(), 4) != 0:
                    raise RuntimeError("Chrome did not open the sharing page")
            except asyncio.TimeoutError:
                await stop(proc)
                raise

    def idle(self, delay=90):
        self.connected = False
        self.retire = asyncio.get_running_loop().call_later(
            delay, lambda: asyncio.create_task(self.close()))


async def bridge(ws):
    reader, writer = await asyncio.open_unix_connection(RFB)

    async def to_phone():
        while chunk := await reader.read(65536):
            await ws.send_bytes(chunk)

    async def to_display():
        async for message in ws:
            if message.type != WSMsgType.BINARY:
                return
            writer.write(message.data)
            await writer.drain()

    tasks = [asyncio.create_task(to_phone()), asyncio.create_task(to_display())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        writer.close()
        await writer.wait_closed()


def create_app(digest):
    desktop = Desktop()
    failures = deque()
    hasher = PasswordHasher()
    checking = asyncio.Lock()

    @web.middleware
    async def loopback(request, handler):
        if not LOCAL.fullmatch(request.host):
            raise web.HTTPForbidden()
        return await handler(request)

    view_key = None

    async def share_status(request):
        if not view_key or not secrets.compare_digest(request.headers.get("Authorization", ""), view_key):
            raise web.HTTPForbidden()
        if request.method == "POST":
            if request.headers.get("Origin") != f"http://{request.host}":
                raise web.HTTPForbidden()
            if request.path == "/sharing/request":
                if not sharing():
                    try:
                        await desktop.open_share_page()
                    except (OSError, ValueError, KeyError, RuntimeError) as exc:
                        raise web.HTTPServiceUnavailable() from exc
                return web.json_response({"shared": sharing()}, headers=HEADERS)
            if not sharing():
                return web.json_response({"shared": False}, headers=HEADERS)
            try:
                async with asyncio.timeout(4):
                    reader, writer = await asyncio.open_unix_connection(ADDRESS)
                    try:
                        writer.write(b'{"op":"stop"}\n')
                        reply = await reader.read(128)
                        if not reply or not json.loads(reply).get("stopped"):
                            raise web.HTTPServiceUnavailable()
                        MARKER.unlink(missing_ok=True)
                        RESUME.unlink(missing_ok=True)
                    finally:
                        writer.close()
                        await writer.wait_closed()
            except (OSError, ValueError) as exc:
                raise web.HTTPServiceUnavailable() from exc
        return web.json_response({"shared": sharing()}, headers=HEADERS)

    async def connect(request):
        nonlocal view_key
        if request.headers.get("Origin") != f"http://{request.host}":
            raise web.HTTPForbidden()
        ws = web.WebSocketResponse(heartbeat=30, compress=False, max_msg_size=1024 * 1024)
        await ws.prepare(request)
        try:
            login = await ws.receive(timeout=30)
        except asyncio.TimeoutError:
            await ws.close(code=1008)
            return ws
        valid = False
        if login.type == WSMsgType.TEXT and 12 <= len(login.data) <= 256:
            async with checking:
                while failures and failures[0] < time.monotonic() - 60:
                    failures.popleft()
                if len(failures) < 5:
                    try:
                        valid = await asyncio.to_thread(hasher.verify, digest, login.data)
                    except VerifyMismatchError:
                        failures.append(time.monotonic())
                    if valid:
                        failures.clear()
        del login
        if not valid or desktop.connected:
            await ws.close(code=4009 if valid else 4003)
            return ws

        desktop.connected = True
        try:
            await desktop.start()
            view_key = secrets.token_urlsafe(32)
            await ws.send_str("ready " + view_key)
            # Wait until the client has attached its VNC decoder to the socket.
            if await ws.receive_str(timeout=8) == "start":
                await bridge(ws)
        except (OSError, asyncio.TimeoutError, RuntimeError, TypeError):
            await ws.close(code=1011)
        finally:
            view_key = None
            desktop.idle()
        return ws

    async def index(request):
        return web.FileResponse(ROOT / "index.html", headers=HEADERS)

    async def resume(app):
        # This flag only starts Chrome. The extension independently checks both
        # its saved opt-in and Chrome host permissions before it opens the bridge.
        if restore_session():
            await desktop.start()
            desktop.idle()

    async def cleanup(app):
        if desktop.retire:
            desktop.retire.cancel()
        await desktop.shutdown()

    app = web.Application(middlewares=[loopback])
    app.router.add_get("/", index)
    app.router.add_get("/screen", connect)
    app.router.add_get("/sharing", share_status)
    app.router.add_post("/sharing", share_status)
    app.router.add_post("/sharing/request", share_status)
    app.router.add_static("/assets/", ROOT / "assets")
    app.on_startup.append(resume)
    app.on_cleanup.append(cleanup)
    return app


if __name__ == "__main__":
    password = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "password").read_text().strip()
    listener = socket.socket(fileno=3)
    if listener.getsockname() != ("127.0.0.1", 17940):
        raise RuntimeError("Expected T3's loopback socket")
    web.run_app(create_app(password), sock=listener, shutdown_timeout=2, access_log=None, print=None)
