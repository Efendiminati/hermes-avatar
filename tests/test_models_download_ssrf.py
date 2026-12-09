from email.message import Message
import io
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from dashboard import plugin_api  # noqa: E402


class _FakeResponse:
    def __init__(self, data: bytes):
        self._buf = io.BytesIO(data)

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class TestModelsDownloadSSRF(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        tmp_path = Path(self.tmp.name)
        self.models_dir = tmp_path / "models"
        self.settings_path = tmp_path / "settings.json"
        app = FastAPI()
        app.include_router(plugin_api.router)
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_rejects_loopback_private_link_local_before_connect(self) -> None:
        blocked_urls = [
            "http://127.0.0.1:8766/health",
            "http://[::1]:8766/health",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/model.vrm",
            "http://192.168.1.50/model.vrm",
            "http://[::ffff:127.0.0.1]/model.vrm",
            "https://user:pass@example.com/model.vrm",
            "file:///etc/passwd",
        ]
        with patch("urllib.request.OpenerDirector.open") as mock_open:
            for url in blocked_urls:
                res = self.client.post("/models/download", json={"url": url})
                self.assertEqual(res.status_code, 400, f"Expected 400 for {url}, got {res.status_code}: {res.text}")
            mock_open.assert_not_called()

    def test_rejects_hostname_resolving_to_private_ip(self) -> None:
        fake_addr = [(2, 1, 6, "", ("192.168.1.10", 443))]
        with patch("socket.getaddrinfo", return_value=fake_addr), patch("urllib.request.OpenerDirector.open") as mock_open:
            res = self.client.post("/models/download", json={"url": "https://rebind.example/model.vrm"})
            self.assertEqual(res.status_code, 400)
            mock_open.assert_not_called()

    def test_rejects_redirect_to_metadata_ip(self) -> None:
        public_addr = [(2, 1, 6, "", ("93.184.216.34", 443))]
        redirect_headers = Message()
        redirect_headers["Location"] = "http://169.254.169.254/latest/meta-data/"
        redirect_err = urllib.error.HTTPError(
            "https://public.example/start.vrm",
            302,
            "Found",
            redirect_headers,
            None,
        )
        def fake_getaddrinfo(host, port, *args, **kwargs):
            if host == "169.254.169.254":
                return [(2, 1, 6, "", ("169.254.169.254", port))]
            return public_addr

        with patch("socket.getaddrinfo", side_effect=fake_getaddrinfo), patch("urllib.request.OpenerDirector.open", side_effect=redirect_err) as mock_open:
            res = self.client.post("/models/download", json={"url": "https://public.example/start.vrm"})
            self.assertEqual(res.status_code, 400)
            self.assertEqual(mock_open.call_count, 1)

    def test_catalog_and_public_download_succeed(self) -> None:
        public_addr = [(2, 1, 6, "", ("93.184.216.34", 443))]
        valid_vrm = b"glTF\x02\x00\x00\x00\x20\x00\x00\x00" + b"\x00" * 20
        with (
            patch.object(plugin_api, "MODELS_DIR", self.models_dir),
            patch.object(plugin_api, "SETTINGS_PATH", self.settings_path),
            patch("socket.getaddrinfo", return_value=public_addr),
            patch("urllib.request.OpenerDirector.open", side_effect=[_FakeResponse(valid_vrm), _FakeResponse(valid_vrm)]),
        ):
            res = self.client.post("/models/download", json={"id": "annie"})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["model"]["name"], "Annie.vrm")
            self.assertTrue((self.models_dir / "Annie.vrm").is_file())

            res2 = self.client.post("/models/download", json={"url": "https://public.example/custom.vrm"})
            self.assertEqual(res2.status_code, 200, res2.text)
            self.assertEqual(res2.json()["model"]["name"], "custom.vrm")
            self.assertTrue((self.models_dir / "custom.vrm").is_file())


if __name__ == "__main__":
    unittest.main()
