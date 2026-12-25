#!/usr/bin/python3 -I
"""Route concurrent local requests to Chrome while the owner grants sharing."""
import asyncio
import itertools
import json
import os
import secrets
import socket
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MARKER = Path(os.environ["XDG_RUNTIME_DIR"]) / "sharing"
ADDRESS = b"\0t3.research.v3." + MARKER.parent.name.encode()
RESUME = Path.home() / ".t3-browser-resume"


async def main():
    uid = int((ROOT / "agent-uid").read_text())
    loop = asyncio.get_running_loop()
    pending = {}
    ids = itertools.count(1)
    stopped = asyncio.Event()

    async def exchange(command, owner):
        # One writer on the event loop. Chrome may answer in any order.
        number = next(ids)
        raw = json.dumps(dict(command, owner=owner, requestId=number)).encode()
        pending[number] = loop.create_future()
        try:
            sys.stdout.buffer.write(struct.pack("=I", len(raw)) + raw)
            sys.stdout.buffer.flush()
            return await asyncio.wait_for(pending[number], 6)
        finally:
            pending.pop(number, None)

    async def receive():
        reader = asyncio.StreamReader()
        pipe, _ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer)
        try:
            while True:
                size, = struct.unpack("=I", await reader.readexactly(4))
                if size > 1024 * 1024:
                    raise ValueError("Invalid extension response")
                reply = json.loads(await reader.readexactly(size))
                future = pending.get(reply["requestId"])
                if future and not future.done():
                    future.set_result(reply["result"])
        except asyncio.IncompleteReadError:
            pass
        finally:
            stopped.set()
            pipe.close()

    async def client(reader, writer):
        owner = None
        try:
            peer = writer.get_extra_info("socket").getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
            caller = struct.unpack("3i", peer)[1]
            if caller not in (uid, os.getuid()):
                return
            line = await asyncio.wait_for(reader.readline(), 3)
            while line and not stopped.is_set():
                command = json.loads(line)
                if not isinstance(command, dict):
                    return
                if command.get("op") == "stop":
                    result = await exchange({"op": "stop"}, None)
                    if result.get("stopped"):
                        RESUME.unlink(missing_ok=True)
                        stopped.set()
                elif caller == uid:
                    cli = command.pop("cli", None)
                    if cli is not None:
                        if owner or not isinstance(cli, str) or not 1 <= len(cli) <= 128:
                            return
                        result = await exchange(command, "cli:" + cli)
                    else:
                        # The connection, never a tool argument, owns the agent tab.
                        owner = owner or secrets.token_hex(16)
                        result = await exchange(command, owner)
                else:
                    return
                writer.write(json.dumps(result).encode() + b"\n")
                await writer.drain()
                if not owner or stopped.is_set():
                    break
                line = await reader.readline()
        except (ValueError, OSError):
            pass
        finally:
            writer.close()
            if owner and not stopped.is_set():
                try:
                    await exchange({"op": "close"}, owner)
                except OSError:
                    pass

    async with await asyncio.start_unix_server(client, ADDRESS, limit=4096):
        receiver = asyncio.create_task(receive())
        RESUME.touch(mode=0o600)
        MARKER.write_text(str(os.getpid()))
        try:
            await stopped.wait()
        finally:
            MARKER.unlink(missing_ok=True)
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)


if __name__ == "__main__":
    asyncio.run(main())
