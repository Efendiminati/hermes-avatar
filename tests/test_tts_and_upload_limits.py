import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from dashboard import plugin_api  # noqa: E402


class _FakeWavResponse:
    def __init__(self, data: bytes):
        self._data = data

    def read(self) -> bytes:
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class TestTtsVoiceAndUploadBounds(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        tmp_path = Path(self.tmp.name)
        self.models_dir = tmp_path / "models"
        self.anims_dir = tmp_path / "animations"
        self.voices_dir = tmp_path / "voices"
        self.settings_path = tmp_path / "settings.json"
        app = FastAPI()
        app.include_router(plugin_api.router)
        self.client = TestClient(app)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_tts_rejects_arbitrary_voice_url_before_tts_call(self) -> None:
        with (
            patch.object(plugin_api, "_ensure_pocket_tts", return_value=True) as mock_ensure,
            patch("urllib.request.urlopen") as mock_open,
        ):
            res = self.client.post(
                "/tts/speak",
                json={"text": "hello", "voice": "http://169.254.169.254/latest/meta-data"},
            )
            self.assertEqual(res.status_code, 400)
            mock_ensure.assert_not_called()
            mock_open.assert_not_called()

    def test_tts_allows_known_and_custom_voices_without_host_header_leak(self) -> None:
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        (self.voices_dir / "myvoice.safetensors").write_bytes(b"state-bytes")
        captured_bodies: list[bytes] = []

        def fake_urlopen(req, timeout=60.0):
            captured_bodies.append(req.data)
            return _FakeWavResponse(b"RIFFfakewav")

        with (
            patch.object(plugin_api, "VOICES_DIR", self.voices_dir),
            patch.object(plugin_api, "_ensure_pocket_tts", return_value=True),
            patch("urllib.request.urlopen", side_effect=fake_urlopen),
        ):
            res = self.client.post("/tts/speak", json={"text": "hello", "voice": "clara"})
            self.assertEqual(res.status_code, 200, res.text)

            res2 = self.client.post(
                "/tts/speak",
                headers={"Host": "evil.attacker:9999"},
                json={"text": "hello", "voice": "custom:myvoice.safetensors"},
            )
            self.assertEqual(res2.status_code, 200, res2.text)
            self.assertNotIn(b"evil.attacker", captured_bodies[-1])
            self.assertIn(b"http://127.0.0.1", captured_bodies[-1])

    def test_upload_bounds_enforced_while_streaming(self) -> None:
        with (
            patch.object(plugin_api, "MODELS_DIR", self.models_dir),
            patch.object(plugin_api, "ANIMATIONS_DIR", self.anims_dir),
            patch.object(plugin_api, "VOICES_DIR", self.voices_dir),
            patch.object(plugin_api, "SETTINGS_PATH", self.settings_path),
            patch.object(plugin_api, "MAX_VRM_BYTES", 1024),
            patch.object(plugin_api, "MAX_VRMA_BYTES", 1024),
            patch.object(plugin_api, "MAX_VOICE_BYTES", 1024),
        ):
            over = io.BytesIO(b"A" * 2048)
            res = self.client.post("/models/upload", files={"file": ("big.vrm", over, "application/octet-stream")})
            self.assertEqual(res.status_code, 413)
            self.assertFalse((self.models_dir / "big.vrm").exists())

            over2 = io.BytesIO(b"B" * 2048)
            res2 = self.client.post("/animations/upload", files={"file": ("big.vrma", over2, "application/octet-stream")})
            self.assertEqual(res2.status_code, 413)

            over3 = io.BytesIO(b"C" * 2048)
            res3 = self.client.post("/voices/upload", files={"file": ("big.wav", over3, "audio/wav")})
            self.assertEqual(res3.status_code, 413)

            ok = io.BytesIO(b"glTF" + b"D" * 100)
            res4 = self.client.post("/models/upload", files={"file": ("ok.vrm", ok, "application/octet-stream")})
            self.assertEqual(res4.status_code, 200, res4.text)
            self.assertTrue((self.models_dir / "ok.vrm").is_file())

    def test_partial_settings_preserves_tts_speed_and_pitch(self) -> None:
        with patch.object(plugin_api, "SETTINGS_PATH", self.settings_path):
            res = self.client.post("/settings", json={"tts_speed": 1.35, "tts_pitch": -2.5})
            self.assertEqual(res.status_code, 200, res.text)
            res2 = self.client.post("/settings", json={"overlay_x": 42.0})
            self.assertEqual(res2.status_code, 200, res2.text)
            got = self.client.get("/settings").json()["settings"]
            self.assertEqual(got["tts_speed"], 1.35)
            self.assertEqual(got["tts_pitch"], -2.5)
            self.assertEqual(got["overlay_x"], 42.0)


if __name__ == "__main__":
    unittest.main()
