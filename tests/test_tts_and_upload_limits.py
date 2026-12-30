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

    def test_terminal_look_is_saved_within_its_range(self) -> None:
        with patch.object(plugin_api, "SETTINGS_PATH", self.settings_path):
            self.assertIs(self.client.get("/settings").json()["settings"]["ascii"], False)
            res = self.client.post("/settings", json={"ascii": True, "ascii_detail": 500})
            self.assertEqual(res.status_code, 200, res.text)
            got = self.client.get("/settings").json()["settings"]
            self.assertEqual((got["ascii"], got["ascii_detail"]), (True, 80.0))

    def test_trim_wav_caps_long_sample_under_payload_limit(self) -> None:
        import wave

        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(2)
            w.setsampwidth(2)
            w.setframerate(48000)
            w.writeframes(b"\x00\x00" * 2 * 48000 * 20)  # 20s stereo 48kHz (~3.84 MB)
        raw = buf.getvalue()
        trimmed = plugin_api._trim_wav_bytes(raw)
        self.assertLess(len(trimmed), 1_900_000)
        with wave.open(io.BytesIO(trimmed), "rb") as w:
            self.assertLessEqual(w.getnframes() / w.getframerate(), 10.0)

    def test_ensure_pocket_tts_falls_back_to_catalog_boot_voice_for_custom(self) -> None:
        spawned: list[list[str]] = []

        class _FakeProc:
            def poll(self):
                return None

        def fake_popen(cmd, **kwargs):
            spawned.append(cmd)
            return _FakeProc()

        with (
            patch.object(plugin_api, "_pocket_tts_healthy", return_value=False),
            patch.object(plugin_api, "_find_pocket_tts_bin", return_value=Path("pocket-tts.exe")),
            patch.object(plugin_api, "_load_settings", return_value={"tts_voice": "custom:teto.wav"}),
            patch.object(plugin_api, "_tts_proc", None),
            patch("subprocess.Popen", side_effect=fake_popen),
        ):
            plugin_api._ensure_pocket_tts(wait_s=0.0)
        self.assertEqual(len(spawned), 1)
        idx = spawned[0].index("--default-voice")
        self.assertEqual(spawned[0][idx + 1], "azelma")

    def test_tts_edge_voice_synthesizes_without_pocket_tts(self) -> None:
        with (
            patch.object(plugin_api, "_ensure_pocket_tts") as mock_ensure,
            patch("urllib.request.urlopen") as mock_open,
            patch.object(plugin_api, "_synthesize_edge_tts", return_value=b"ID3fakemp3") as mock_edge,
        ):
            res = self.client.post("/tts/speak", json={"text": "Merhaba dünya", "voice": "edge:tr-Emel"})
            self.assertEqual(res.status_code, 200, res.text)
            body = res.json()
            self.assertEqual(body["mime"], "audio/mpeg")
            self.assertEqual(body["size_bytes"], len(b"ID3fakemp3"))
            mock_edge.assert_called_once_with("Merhaba dünya", "tr-TR-EmelNeural")
            mock_ensure.assert_not_called()
            mock_open.assert_not_called()

    def _routing_settings(self, **over):
        base = dict(plugin_api.DEFAULT_SETTINGS)
        base.update({"tts_voice": "edge:tr-Emel", "tts_auto_language": True,
                     "tts_voice_en": "edge:EmmaMultilingual", "tts_voice_tr": "edge:tr-Emel"})
        base.update(over)
        return base

    def test_detect_text_language_tr_en_and_unknown(self) -> None:
        d = plugin_api._detect_text_language
        self.assertEqual(d("Merhaba, bugün nasılsın?"), "tr")
        self.assertEqual(d("Commit'i push ettim."), "tr")
        self.assertEqual(d("suan calisiyor olm"), "tr")
        self.assertEqual(d("The build passed and all tests are green."), "en")
        self.assertIsNone(d("Deploy done."))

    def test_tts_routes_english_sentence_off_turkish_voice(self) -> None:
        with (
            patch.object(plugin_api, "_load_settings", return_value=self._routing_settings()),
            patch.object(plugin_api, "_synthesize_edge_tts", return_value=b"ID3x") as mock_edge,
        ):
            res = self.client.post("/tts/speak", json={"text": "The tests are green and the build is done.", "voice": "edge:tr-Emel"})
            self.assertEqual(res.status_code, 200, res.text)
            self.assertEqual(res.json()["voice"], "edge:EmmaMultilingual")
            self.assertEqual(res.json()["language"], "en")
            mock_edge.assert_called_once_with("The tests are green and the build is done.", "en-US-EmmaMultilingualNeural")

    def test_tts_keeps_voice_when_auto_language_off_or_unknown(self) -> None:
        with (
            patch.object(plugin_api, "_load_settings", return_value=self._routing_settings(tts_auto_language=False)),
            patch.object(plugin_api, "_synthesize_edge_tts", return_value=b"ID3x") as mock_edge,
        ):
            self.client.post("/tts/speak", json={"text": "The build is done.", "voice": "edge:tr-Emel"})
            mock_edge.assert_called_once_with("The build is done.", "tr-TR-EmelNeural")
        with (
            patch.object(plugin_api, "_load_settings", return_value=self._routing_settings()),
            patch.object(plugin_api, "_synthesize_edge_tts", return_value=b"ID3x") as mock_edge,
        ):
            self.client.post("/tts/speak", json={"text": "Deploy done.", "voice": "edge:tr-Emel"})
            mock_edge.assert_called_once_with("Deploy done.", "tr-TR-EmelNeural")

    def test_tts_ignores_invalid_alt_voice(self) -> None:
        with (
            patch.object(plugin_api, "_load_settings", return_value=self._routing_settings(tts_voice_en="edge:evil")),
            patch.object(plugin_api, "_synthesize_edge_tts", return_value=b"ID3x") as mock_edge,
        ):
            self.client.post("/tts/speak", json={"text": "The build is done and it works.", "voice": "edge:tr-Emel"})
            mock_edge.assert_called_once_with("The build is done and it works.", "tr-TR-EmelNeural")

    def test_settings_round_trip_keeps_auto_language_keys(self) -> None:
        with patch.object(plugin_api, "SETTINGS_PATH", self.settings_path):
            self.client.post("/settings", json={"tts_voice_en": "edge:AvaMultilingual"})
            self.client.post("/settings", json={"tts_auto_language": False})
            got = self.client.get("/settings").json()
            got = got.get("settings", got)
            self.assertEqual(got["tts_voice_en"], "edge:AvaMultilingual")
            self.assertFalse(got["tts_auto_language"])

    def test_azelma_tr_uses_the_turkish_worker(self) -> None:
        sent: list = []

        def fake_urlopen(req, timeout=60.0):
            sent.append(req)
            return _FakeWavResponse(b"RIFFfakewav")

        settings = self._routing_settings(tts_voice="azelma-tr", tts_voice_tr="azelma-tr", tts_voice_en="azelma")
        with (
            patch.object(plugin_api, "_load_settings", return_value=settings),
            patch.object(plugin_api, "_ensure_pocket_tts", return_value=True) as en,
            patch.object(plugin_api, "_ensure_pocket_tts_tr", return_value=True) as tr,
            patch("urllib.request.urlopen", side_effect=fake_urlopen),
        ):
            res = self.client.post("/tts/speak", json={"text": "Işık açık, API çalışıyor."})
            self.assertEqual((res.status_code, res.json()["voice"]), (200, "azelma-tr"))
            self.assertTrue(sent[0].full_url.startswith(plugin_api.POCKET_TTS_TR_URL))
            self.assertIn("ışık açık, api çalışıyor.".encode(), sent[0].data)
            self.assertNotIn(b"voice_url", sent[0].data)
            en.assert_not_called()

            res = self.client.post("/tts/speak", json={"text": "The build is done and it works."})
            self.assertEqual((res.status_code, res.json()["voice"]), (200, "azelma"))
            self.assertTrue(sent[1].full_url.startswith(plugin_api.POCKET_TTS_URL))
            self.assertIn(b"The build is done", sent[1].data)
            tr.assert_called_once()

    def test_turkish_worker_boots_with_its_model_and_voice(self) -> None:
        with (
            patch.object(plugin_api, "_pocket_tts_healthy", return_value=False),
            patch.object(plugin_api, "_find_pocket_tts_bin", return_value=Path("pocket-tts.exe")),
            patch.object(plugin_api, "_tts_tr_proc", None),
            patch("subprocess.Popen") as popen,
        ):
            self.assertFalse(plugin_api._ensure_pocket_tts_tr())
        cmd = popen.call_args.args[0]
        self.assertEqual(cmd[cmd.index("--port") + 1], "8767")
        self.assertEqual(cmd[cmd.index("--config") + 1], plugin_api.POCKET_TTS_TR_CONFIG)
        self.assertNotIn("--language", cmd)

    def test_tts_rejects_unknown_edge_voice(self) -> None:
        with patch.object(plugin_api, "_synthesize_edge_tts") as mock_edge:
            res = self.client.post("/tts/speak", json={"text": "test", "voice": "edge:evil-voice"})
            self.assertEqual(res.status_code, 400)
            mock_edge.assert_not_called()

    def test_tts_status_reports_edge_ready_when_pocket_offline(self) -> None:
        with (
            patch.object(plugin_api, "_pocket_tts_healthy", return_value=False),
            patch.object(plugin_api, "_edge_tts_available", return_value=True),
        ):
            res = self.client.get("/tts/status")
            self.assertEqual(res.status_code, 200)
            data = res.json()
            self.assertTrue(data["ready"])
            self.assertFalse(data["pocket_ready"])
            self.assertTrue(data["edge_ready"])
            self.assertIn("edge:tr-Emel", data["voices"])
            self.assertIn("edge:AvaMultilingual", data["voices"])

    def test_ensure_pocket_tts_falls_back_to_azelma_for_edge_voice(self) -> None:
        spawned: list[list[str]] = []

        class _FakeProc:
            def poll(self):
                return None

        def fake_popen(cmd, **kwargs):
            spawned.append(cmd)
            return _FakeProc()

        with (
            patch.object(plugin_api, "_pocket_tts_healthy", return_value=False),
            patch.object(plugin_api, "_find_pocket_tts_bin", return_value=Path("pocket-tts.exe")),
            patch.object(plugin_api, "_load_settings", return_value={"tts_voice": "edge:tr-Emel"}),
            patch.object(plugin_api, "_tts_proc", None),
            patch("subprocess.Popen", side_effect=fake_popen),
        ):
            plugin_api._ensure_pocket_tts(wait_s=0.0)
        self.assertEqual(len(spawned), 1)
        idx = spawned[0].index("--default-voice")
        self.assertEqual(spawned[0][idx + 1], "azelma")

    def test_sync_hermes_tts_voice_updates_edge_and_respects_other_providers(self) -> None:
        cfg = Path(self.tmp.name) / "config.yaml"
        cfg.write_text("voice:\n  voice_chat_mode: chained\n", encoding="utf-8")
        self.assertTrue(plugin_api._sync_hermes_tts_voice("edge:tr-Emel", config_path=cfg))
        text = cfg.read_text(encoding="utf-8")
        self.assertIn("provider: edge", text)
        self.assertIn("voice: tr-TR-EmelNeural", text)
        self.assertFalse(plugin_api._sync_hermes_tts_voice("edge:tr-Emel", config_path=cfg))
        cfg.write_text("tts:\n  provider: elevenlabs\n", encoding="utf-8")
        self.assertFalse(plugin_api._sync_hermes_tts_voice("edge:AvaMultilingual", config_path=cfg))


if __name__ == "__main__": 
    unittest.main()
