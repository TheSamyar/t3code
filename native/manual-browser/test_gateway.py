"""Authentication must finish before any display is created."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from aiohttp import WSServerHandshakeError
from aiohttp.test_utils import TestClient, TestServer
from argon2 import PasswordHasher

_runtime = tempfile.TemporaryDirectory()
os.environ["RUNTIME_DIRECTORY"] = _runtime.name
import gateway

gateway.RESUME = Path(_runtime.name) / "resume"


class GatewayTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.password = "test-only-manual-session"
        digest = PasswordHasher(memory_cost=1024).hash(self.password)
        self.client = TestClient(TestServer(gateway.create_app(digest)))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)
        self.origin = str(self.client.make_url("/")).rstrip("/")

    async def test_cross_origin_and_bad_password_cannot_start_chrome(self):
        with patch.object(gateway.Desktop, "start") as start:
            response = await self.client.get("/", headers={"Host": "external.invalid:17940"})
            self.assertEqual(response.status, 403)
            with self.assertRaises(WSServerHandshakeError) as blocked:
                await self.client.ws_connect("/screen", origin="https://external.invalid")
            self.assertEqual(blocked.exception.status, 403)
            for candidate in ["incorrect-password"] * 5 + [self.password]:
                ws = await self.client.ws_connect("/screen", origin=self.origin)
                await ws.send_str(candidate)
                self.assertEqual((await ws.receive()).data, 4003)
            start.assert_not_called()

    async def test_single_viewer(self):
        with patch.object(gateway.Desktop, "start") as start:
            first = await self.client.ws_connect("/screen", origin=self.origin)
            await first.send_str(self.password)
            message = await first.receive_str()
            self.assertTrue(message.startswith("ready "))
            self.assertEqual((await self.client.get("/sharing")).status, 403)
            headers = {"Authorization": message.split(" ")[1]}
            self.assertEqual((await self.client.get("/sharing", headers=headers)).status, 200)
            second = await self.client.ws_connect("/screen", origin=self.origin)
            await second.send_str(self.password)
            self.assertEqual((await second.receive()).data, 4009)
            start.assert_awaited_once()
            await first.send_str("cancel")
            await first.close()

    async def test_only_an_authenticated_viewer_can_request_the_consent_page(self):
        with patch.object(gateway.Desktop, "start"), \
             patch.object(gateway.Desktop, "open_share_page") as launch, \
             patch.object(gateway, "sharing", return_value=False) as shared:
            path = "/sharing/request"
            headers = {"Origin": self.origin}
            self.assertEqual((await self.client.post(path, headers=headers)).status, 403)
            ws = await self.client.ws_connect("/screen", origin=self.origin)
            await ws.send_str(self.password)
            headers["Authorization"] = (await ws.receive_str()).split(" ")[1]
            bad = dict(headers, Origin="https://example.org")
            self.assertEqual((await self.client.post(path, headers=bad)).status, 403)
            launch.assert_not_awaited()
            response = await self.client.post(path, headers=headers)
            self.assertEqual(await response.json(), {"shared": False})
            shared.return_value = True
            response = await self.client.post(path, headers=headers)
            self.assertEqual(await response.json(), {"shared": True})
            launch.assert_awaited_once()
            await ws.send_str("cancel")
            await ws.close()

    async def test_disconnect_preserves_an_active_grant(self):
        desktop = gateway.Desktop()
        with patch.object(gateway, "sharing", return_value=True), \
             patch.object(desktop, "idle") as idle, \
             patch.object(desktop, "shutdown") as shutdown:
            desktop.children = [type("Browser", (), {"returncode": None})()]
            await desktop.close()
            idle.assert_called_once()
            shutdown.assert_not_called()
        with patch.object(gateway, "sharing", return_value=False), \
             patch.object(desktop, "shutdown") as shutdown:
            await desktop.close()
            shutdown.assert_awaited_once()
