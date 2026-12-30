"""Hermes Avatar dashboard plugin API.

Mounted by Hermes at /api/plugins/hermes-avatar/.
Loaded via importlib.util.spec_from_file_location (no package relative imports).
"""

from __future__ import annotations

import asyncio
import base64
import http.client
import io
import ipaddress
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
ASSETS_DIR = PLUGIN_ROOT / "assets"
MODELS_DIR = ASSETS_DIR / "models"
ANIMATIONS_DIR = ASSETS_DIR / "animations"
VOICES_DIR = ASSETS_DIR / "voices"
SETTINGS_PATH = ASSETS_DIR / "settings.json"
WEB_DIR = PLUGIN_ROOT / "web"
WEB_DIST_DIR = WEB_DIR / "dist"
BIN_DIR = PLUGIN_ROOT / "bin" / "pocket-tts"
MAX_VRM_BYTES = 150 * 1024 * 1024  # 150 MB cap
MAX_VRMA_BYTES = 50 * 1024 * 1024  # 50 MB cap
MAX_VOICE_BYTES = 50 * 1024 * 1024  # 50 MB cap

MODEL_CATALOG: list[dict[str, str]] = [
    {
        "id": "annie",
        "name": "Annie.vrm",
        "label": "Annie (Animama VRoid)",
        "license": "VRoid Preset / Redistribution OK",
        "url": "https://media.githubusercontent.com/media/raymond-van/animama/main/content/included/avatars/Annie.vrm",
    },
    {
        "id": "andrew",
        "name": "Andrew.vrm",
        "label": "Andrew (Animama VRoid)",
        "license": "VRoid Preset / Redistribution OK",
        "url": "https://media.githubusercontent.com/media/raymond-van/animama/main/content/included/avatars/Andrew.vrm",
    },
    {
        "id": "seed-san",
        "name": "Seed-san.vrm",
        "label": "Seed-san (VRM Official Sample)",
        "license": "CC0 1.0",
        "url": "https://raw.githubusercontent.com/vrm-c/vrm-specification/master/samples/Seed-san/vrm/Seed-san.vrm",
    },
    {
        "id": "vrm1-sample",
        "name": "VRM1_Constraint_Twist_Sample.vrm",
        "label": "VRM 1.0 Sample (VRM Consortium)",
        "license": "CC0 1.0",
        "url": "https://raw.githubusercontent.com/pixiv/three-vrm/dev/packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm",
    },
]

POCKET_TTS_HOST = "127.0.0.1"
POCKET_TTS_PORT = 8766
POCKET_TTS_URL = f"http://{POCKET_TTS_HOST}:{POCKET_TTS_PORT}"
POCKET_TTS_LANGUAGE = "english_2026-04"
# Animama female Pocket TTS voice states (CC-BY-4.0, CSTR VCTK via Kyutai/Animama, english_2026-04)
ANIMAMA_FEMALE_VOICES: dict[str, str] = {
    "clara": "https://downloads.animama.ai/models/pocket-tts-voices/a36e524390d6a21e7407ab18029a03afd9289b3b406868da01c8c76294cd6173/clara.safetensors",
    "imogen": "https://downloads.animama.ai/models/pocket-tts-voices/4c9e1b09ecce22f62e435a948528b9cf28c4cef3bc63dce38a3b08131f13de10/imogen.safetensors",
    "lucy": "https://downloads.animama.ai/models/pocket-tts-voices/42eb95ebbc8bcdee780b533f24d7b80846afa529332eb7b82025a54366400fbe1/lucy.safetensors",
    "olivia": "https://downloads.animama.ai/models/pocket-tts-voices/5384d691e7f2133c3451fbbb1770c154546bb755908d2d59b7abdad50cf1cd8f/olivia.safetensors",
    "thandi": "https://downloads.animama.ai/models/pocket-tts-voices/ed185fd0c78eebc6e691167c62d4ece39347699d6185330a5d93ad36af55bea9/thandi.safetensors",
    "aoife": "https://downloads.animama.ai/models/pocket-tts-voices/b34e164350e588856f1f8a8dbe9b3dc409fe3128d957b9077477c2e8a4c05a4f/aoife.safetensors",
    "beatrice": "https://downloads.animama.ai/models/pocket-tts-voices/1c949b29f0c5c17f2f0bbde876679ab051f4ee6e05ef59ef405fa223e74b9d04/beatrice.safetensors",
    "brooke": "https://downloads.animama.ai/models/pocket-tts-voices/e31bf978caf66618a567221499d8a312b1f5df848cdb840bd49ee7385fe49364/brooke.safetensors",
    "chloe": "https://downloads.animama.ai/models/pocket-tts-voices/52961169e494bdf03f9124ab1b393398ee3448f445608373a87e211ffdfa9ff0/chloe.safetensors",
    "emily": "https://downloads.animama.ai/models/pocket-tts-voices/9d3efc5c0156f77c59a57867c1a33460404ea2ad3499abcfe52ccc7dd9491409/emily.safetensors",
    "florence": "https://downloads.animama.ai/models/pocket-tts-voices/3ce4b176fd3edb984fd29fde8675aed38ff85b3fa341d1fffdc2361fe66309f5/florence.safetensors",
    "grace": "https://downloads.animama.ai/models/pocket-tts-voices/1cd6607e55ed506321c23be1c1a4fad10a8cfa931eab8989727a08f690cbdc90/grace.safetensors",
    "harriet": "https://downloads.animama.ai/models/pocket-tts-voices/0b158269b1011fa778897b68e52277d9eb144bd37629b288b58563045a32b796/harriet.safetensors",
    "leah": "https://downloads.animama.ai/models/pocket-tts-voices/907f96ce9313d403cc81fbc32db09615eead3beedd2374363eb28882b2b99f6b/leah.safetensors",
    "madison": "https://downloads.animama.ai/models/pocket-tts-voices/3b54e4f44dd2d6ab17e0a3c91cc81f6f7342c75644ab837ce581f58c7f7225bc/madison.safetensors",
    "niamh": "https://downloads.animama.ai/models/pocket-tts-voices/25727e57f344b38ac5af414686bcee7aaa9ba0d75dde0bf678df12e94303c492/niamh.safetensors",
    "orla": "https://downloads.animama.ai/models/pocket-tts-voices/ad0d7aabb9ae1a5a07b1cc8aae7367a75a87b4aa487f6fbed5543e92da459c76/orla.safetensors",
    "siobhan": "https://downloads.animama.ai/models/pocket-tts-voices/f25466ac5591049147913c5146a97a29d76055e9cfb238a0993df535540d8254/siobhan.safetensors",
    "sophie": "https://downloads.animama.ai/models/pocket-tts-voices/0ff96b6617a1cdb13c9563c1641c660c46bb271b89a85dd79603ae8a3e6289a2/sophie.safetensors",
}
EDGE_TTS_VOICES: dict[str, str] = {
    "edge:tr-Emel": "tr-TR-EmelNeural",
    "edge:tr-Ahmet": "tr-TR-AhmetNeural",
    "edge:AvaMultilingual": "en-US-AvaMultilingualNeural",
    "edge:EmmaMultilingual": "en-US-EmmaMultilingualNeural",
    "edge:AndrewMultilingual": "en-US-AndrewMultilingualNeural",
    "edge:BrianMultilingual": "en-US-BrianMultilingualNeural",
}
POCKET_TTS_VOICES = [
    "azelma", "fantine", "eve", "anna", "jane", "mary", "vera", "eponine",
    "alba", "cosette", "caro_davy",
    *ANIMAMA_FEMALE_VOICES.keys(),
    "marius", "george", "charles", "jean", "javert", "michael", "paul",
]
# Kyutai ships no Turkish model, so Turkish runs in a second worker on a community one
# (alperiox/pocket-tts-turkish, MIT). Its voices are cloned from the recording the worker boots with.
POCKET_TTS_TR_PORT = 8767
POCKET_TTS_TR_URL = f"http://{POCKET_TTS_HOST}:{POCKET_TTS_TR_PORT}"
POCKET_TTS_TR_CONFIG = "hf://alperiox/pocket-tts-turkish/turkish_6l.yaml@13d9b4ad051ce9d5ef5bfb8af9724be01ad2fd31"
POCKET_TTS_TR_VOICES: dict[str, str] = {
    "azelma-tr": "hf://kyutai/tts-voices/vctk/p303_023_enhanced.wav",
}
_tts_proc: subprocess.Popen | None = None
_tts_tr_proc: subprocess.Popen | None = None
_tts_lock = threading.Lock()

DEFAULT_SETTINGS: dict[str, Any] = {
    "default_model": "",
    "background": "studio",        # studio | midnight | transparent | solid
    "background_color": "#111318",
    "exposure": 1.05,
    "ascii": False,                # terminal look: drawn out of characters
    "ascii_detail": 34.0,          # how many lines of them
    "camera_distance": 1.25,
    "camera_y_offset": 0.0,
    "idle_breathing": True,
    "idle_blink": True,
    "idle_sway": True,
    "idle_sleep_enabled": True,
    "idle_sleep_delay_s": 30.0,
    "idle_sleep_snore": True,
    "idle_bored_face": True,
    "vfx_enabled": True,
    "look_at_cursor": True,
    "click_interactions": True,
    "relaxed_arms": True,
    "default_expression": "neutral",
    "tts_enabled": True,
    "tts_voice": "azelma",
    "tts_auto_language": True,
    "tts_voice_en": "edge:EmmaMultilingual",
    "tts_voice_tr": "edge:tr-Emel",
    "tts_volume": 0.9,
    "tts_speed": 1.0,
    "tts_pitch": 0.0,
    "tts_lip_scale": 0.85,
    "tts_lip_gate": 0.095,
    "tts_lip_smoothing": 0.45,
    "tts_lip_attack": 18.0,
    "tts_lip_release": 9.5,
    "tts_lip_max_stack": 0.55,
    "tts_speech_mode": "smart",
    "tts_auto_speak": True,
    "tts_strip_code": True,
    "emotion_enabled": True,
    "emotion_model": "qwen3.5:4b",
    "emotion_intensity": 0.85,
    "emotion_duration_s": 5.5,
    "display_mode": "pane",
    "last_visible_mode": "pane",
    "overlay_x": 16.0,
    "overlay_bottom": 28.0,
    "overlay_width": 260.0,
    "overlay_height": 340.0,
    "appearance_overrides": {},
}

router = APIRouter()


def _list_vrm_files() -> list[Path]:
    if not MODELS_DIR.is_dir():
        return []
    return sorted(
        [p for p in MODELS_DIR.iterdir() if p.is_file() and p.suffix.lower() == ".vrm"],
        key=lambda p: p.name.lower(),
    )


def _safe_child(base: Path, filename: str) -> Path:
    if not filename or "/" in filename or "\\" in filename or filename in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid filename")
    candidate = (base / filename).resolve()
    try:
        candidate.relative_to(base.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid path") from exc
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail=f"Not found: {filename}")
    return candidate


def _sanitize_vrm_filename(raw_name: str) -> str:
    leaf = Path(raw_name or "").name.strip()
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(leaf).stem).strip("._") or "avatar"
    return f"{stem}.vrm"


def _load_settings() -> dict[str, Any]:
    merged = dict(DEFAULT_SETTINGS)
    if SETTINGS_PATH.is_file():
        try:
            saved = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                for key in DEFAULT_SETTINGS:
                    if key in saved:
                        merged[key] = saved[key]
        except (OSError, json.JSONDecodeError):
            pass
    return merged


def _hermes_config_path() -> Path | None:
    try:
        from hermes_constants import get_hermes_home

        return Path(get_hermes_home()) / "config.yaml"
    except Exception:
        return None


def _sync_hermes_tts_voice(voice: str, config_path: Path | None = None) -> bool:
    """Keep Hermes Talk-to-Hermes Edge TTS voice aligned with Avatar's selected Edge voice."""
    if not voice.startswith("edge:"):
        return False
    edge_voice = EDGE_TTS_VOICES.get(voice)
    if not edge_voice:
        short = voice[len("edge:"):]
        if short in EDGE_TTS_VOICES.values():
            edge_voice = short
        else:
            return False
    cfg_path = config_path if config_path is not None else _hermes_config_path()
    if cfg_path is None or not cfg_path.is_file():
        return False
    try:
        import yaml

        raw = yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
        if not isinstance(raw, dict):
            return False
        tts_cfg = raw.get("tts")
        if isinstance(tts_cfg, dict):
            provider = str(tts_cfg.get("provider") or "edge").strip().lower()
            if provider and provider != "edge":
                # Respect explicit non-Edge provider (e.g. ElevenLabs / OpenAI)
                return False
        else:
            tts_cfg = {}
            raw["tts"] = tts_cfg
        tts_cfg["provider"] = "edge"
        edge_cfg = tts_cfg.get("edge")
        if not isinstance(edge_cfg, dict):
            edge_cfg = {}
            tts_cfg["edge"] = edge_cfg
        if edge_cfg.get("voice") == edge_voice:
            return False
        edge_cfg["voice"] = edge_voice
        cfg_path.write_text(
            yaml.safe_dump(raw, sort_keys=False, allow_unicode=True),
            encoding="utf-8",
        )
        return True
    except Exception:
        return False


def _save_settings(patch_data: dict[str, Any]) -> dict[str, Any]:
    current = _load_settings()
    for key, default_val in DEFAULT_SETTINGS.items():
        if key not in patch_data:
            continue
        val = patch_data[key]
        if isinstance(default_val, bool):
            current[key] = bool(val)
        elif isinstance(default_val, float):
            try:
                current[key] = float(val)
            except (TypeError, ValueError):
                continue
        elif isinstance(default_val, str):
            current[key] = str(val)
        elif isinstance(default_val, dict):
            if isinstance(val, dict):
                current[key] = val
    current["exposure"] = max(0.3, min(2.5, current["exposure"]))
    current["ascii_detail"] = max(16.0, min(80.0, current["ascii_detail"]))
    current["camera_distance"] = max(0.5, min(3.5, current["camera_distance"]))
    current["camera_y_offset"] = max(-0.4, min(0.4, current["camera_y_offset"]))
    if current["display_mode"] not in {"pane", "floating", "hidden"}:
        current["display_mode"] = "pane"
    if current["last_visible_mode"] not in {"pane", "floating"}:
        current["last_visible_mode"] = "pane"
    current["overlay_width"] = max(140.0, min(720.0, current["overlay_width"]))
    current["overlay_height"] = max(160.0, min(880.0, current["overlay_height"]))
    current["idle_sleep_delay_s"] = max(5.0, min(600.0, current["idle_sleep_delay_s"]))
    current["tts_speed"] = max(0.6, min(1.8, current["tts_speed"]))
    current["tts_pitch"] = max(-6.0, min(6.0, current["tts_pitch"]))
    SETTINGS_PATH.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS_PATH.write_text(json.dumps(current, indent=2) + "\n", encoding="utf-8")
    if "tts_voice" in patch_data:
        _sync_hermes_tts_voice(current["tts_voice"])
    return current


@router.get("/health")
def health() -> dict:
    models = _list_vrm_files()
    return {
        "ok": True,
        "plugin": "hermes-avatar",
        "version": "0.1.0",
        "models_count": len(models),
        "bundle_ready": (WEB_DIST_DIR / "viewer.bundle.js").is_file(),
    }


@router.get("/settings")
def get_settings() -> dict:
    return {"settings": _load_settings(), "defaults": DEFAULT_SETTINGS}


@router.post("/settings")
def update_settings(payload: dict[str, Any]) -> dict:
    if payload.get("reset") is True:
        updated = _save_settings(DEFAULT_SETTINGS)
    else:
        updated = _save_settings(payload)
    return {"ok": True, "settings": updated}


@router.get("/models")
def list_models() -> dict:
    models = [
        {
            "name": p.name,
            "size_bytes": p.stat().st_size,
            "url": f"./models/{p.name}",
        }
        for p in _list_vrm_files()
    ]
    return {"models": models}


async def _read_upload_bounded(file: UploadFile, max_bytes: int, limit_label: str) -> bytes:
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(256 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{limit_label} exceeds {max_bytes // (1024 * 1024)} MB limit",
            )
        chunks.append(chunk)
    data = b"".join(chunks)
    if not data:
        raise HTTPException(status_code=400, detail="Empty file")
    return data


@router.post("/models/upload")
async def upload_model(file: UploadFile = File(...)) -> dict:
    if not file.filename or not file.filename.lower().endswith(".vrm"):
        raise HTTPException(status_code=400, detail="Only .vrm files are supported")
    safe_name = _sanitize_vrm_filename(file.filename)
    data = await _read_upload_bounded(file, MAX_VRM_BYTES, "VRM file")
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dest = (MODELS_DIR / safe_name).resolve()
    dest.write_bytes(data)
    _save_settings({"default_model": safe_name})
    return {
        "ok": True,
        "model": {
            "name": safe_name,
            "size_bytes": len(data),
            "url": f"./models/{safe_name}",
        },
    }


@router.get("/models/catalog")
def list_model_catalog() -> dict:
    installed = {p.name for p in _list_vrm_files()}
    items = []
    for entry in MODEL_CATALOG:
        items.append({**entry, "installed": entry["name"] in installed})
    return {"catalog": items}


def _is_public_ip(ip_str: str) -> bool:
    if "%" in ip_str:
        return False
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(
        ip.is_global
        and not (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        )
    )


def _validate_and_resolve_public_url(url: str) -> list[str]:
    if not url or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise HTTPException(status_code=400, detail="Valid http(s) URL required")
    parsed = urllib.parse.urlsplit(url)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(status_code=400, detail="Valid http(s) URL required")
    if parsed.username is not None or parsed.password is not None:
        raise HTTPException(status_code=400, detail="URL credentials are not allowed")
    try:
        port = parsed.port or (443 if scheme == "https" else 80)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid URL port") from exc

    try:
        infos = socket.getaddrinfo(parsed.hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise HTTPException(status_code=502, detail=f"Download failed: {exc}") from exc

    resolved_ips: list[str] = []
    for info in infos:
        ip_str = info[4][0]
        if not _is_public_ip(ip_str):
            raise HTTPException(status_code=400, detail="URL resolves to a disallowed non-public address")
        if ip_str not in resolved_ips:
            resolved_ips.append(ip_str)
    if not resolved_ips:
        raise HTTPException(status_code=400, detail="URL host did not resolve")
    return resolved_ips


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _fetch_public_url(url: str, max_bytes: int, timeout: float = 90.0, max_redirects: int = 5) -> bytes:
    current_url = url
    for _ in range(max_redirects + 1):
        pinned_ip = _validate_and_resolve_public_url(current_url)[0]

        class _PinnedHTTPConnection(http.client.HTTPConnection):
            def _create_connection(self, address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
                return socket.create_connection((pinned_ip, address[1]), timeout, source_address)

        class _PinnedHTTPSConnection(http.client.HTTPSConnection):
            def _create_connection(self, address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
                return socket.create_connection((pinned_ip, address[1]), timeout, source_address)

        class _PinnedHTTPHandler(urllib.request.HTTPHandler):
            def http_open(self, req):
                return self.do_open(_PinnedHTTPConnection, req)

        class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
            def https_open(self, req):
                return self.do_open(_PinnedHTTPSConnection, req, context=self._context)

        opener = urllib.request.build_opener(_PinnedHTTPHandler, _PinnedHTTPSHandler, _NoRedirectHandler)
        req = urllib.request.Request(current_url, headers={"User-Agent": "HermesAvatar/0.1"})
        try:
            with opener.open(req, timeout=timeout) as resp:
                chunks: list[bytes] = []
                total = 0
                while True:
                    chunk = resp.read(256 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise HTTPException(status_code=413, detail="VRM file exceeds 150 MB limit")
                    chunks.append(chunk)
                return b"".join(chunks)
        except HTTPException:
            raise
        except urllib.error.HTTPError as exc:
            location = exc.headers.get("Location") if exc.headers else None
            code = exc.code
            exc.close()
            if code in {301, 302, 303, 307, 308} and location:
                current_url = urllib.parse.urljoin(current_url, location)
                continue
            raise HTTPException(status_code=502, detail=f"Download failed: HTTP {code}") from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=f"Download failed: {exc}") from exc

    raise HTTPException(status_code=502, detail="Download failed: too many redirects")


@router.post("/models/download")
def download_model(payload: dict[str, Any]) -> dict:
    catalog_id = str(payload.get("id") or "").strip()
    url = str(payload.get("url") or "").strip()
    raw_name = str(payload.get("filename") or "").strip()

    if catalog_id:
        match = next((c for c in MODEL_CATALOG if c["id"] == catalog_id), None)
        if not match:
            raise HTTPException(status_code=404, detail=f"Unknown catalog id: {catalog_id}")
        url = match["url"]
        raw_name = match["name"]

    if not raw_name:
        leaf = url.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
        raw_name = leaf or "downloaded.vrm"
    safe_name = _sanitize_vrm_filename(raw_name)

    data = _fetch_public_url(url, max_bytes=MAX_VRM_BYTES, timeout=90.0)

    if len(data) < 12 or data[:4] != b"glTF":
        raise HTTPException(status_code=400, detail="Downloaded file is not a valid glTF/VRM binary")

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    dest = (MODELS_DIR / safe_name).resolve()
    dest.write_bytes(data)
    _save_settings({"default_model": safe_name})
    return {
        "ok": True,
        "model": {
            "name": safe_name,
            "size_bytes": len(data),
            "url": f"./models/{safe_name}",
        },
    }


def _sanitize_ext_filename(raw_name: str, allowed_exts: tuple[str, ...], fallback_stem: str) -> str:
    leaf = Path(raw_name or "").name.strip()
    ext = Path(leaf).suffix.lower()
    if ext not in allowed_exts:
        ext = allowed_exts[0]
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(leaf).stem).strip("._") or fallback_stem
    return f"{stem}{ext}"


def _list_vrma_files() -> list[Path]:
    if not ANIMATIONS_DIR.is_dir():
        return []
    return sorted(
        [p for p in ANIMATIONS_DIR.iterdir() if p.is_file() and p.suffix.lower() == ".vrma"],
        key=lambda p: p.name.lower(),
    )


def _list_custom_voice_files() -> list[Path]:
    if not VOICES_DIR.is_dir():
        return []
    return sorted(
        [p for p in VOICES_DIR.iterdir() if p.is_file() and p.suffix.lower() in {".safetensors", ".wav"}],
        key=lambda p: p.name.lower(),
    )


@router.get("/animations")
def list_animations() -> dict:
    anims = [
        {"name": p.name, "size_bytes": p.stat().st_size}
        for p in _list_vrma_files()
    ]
    return {"animations": anims}


@router.post("/animations/upload")
async def upload_animation(file: UploadFile = File(...)) -> dict:
    if not file.filename or not file.filename.lower().endswith(".vrma"):
        raise HTTPException(status_code=400, detail="Only .vrma files are supported")
    safe_name = _sanitize_ext_filename(file.filename, (".vrma",), "anim")
    data = await _read_upload_bounded(file, MAX_VRMA_BYTES, "VRMA file")
    ANIMATIONS_DIR.mkdir(parents=True, exist_ok=True)
    dest = (ANIMATIONS_DIR / safe_name).resolve()
    dest.write_bytes(data)
    return {"ok": True, "animation": {"name": safe_name, "size_bytes": len(data)}}


@router.get("/animations/{filename}/b64")
def get_animation_b64(filename: str) -> dict:
    path = _safe_child(ANIMATIONS_DIR, filename)
    if path.suffix.lower() != ".vrma":
        raise HTTPException(status_code=400, detail="Only .vrma files are served")
    raw = path.read_bytes()
    return {
        "name": path.name,
        "size_bytes": len(raw),
        "data_b64": base64.b64encode(raw).decode("ascii"),
    }


@router.delete("/animations/{filename}")
def delete_animation(filename: str) -> dict:
    path = _safe_child(ANIMATIONS_DIR, filename)
    path.unlink(missing_ok=True)
    return {"ok": True, "deleted": path.name}


@router.get("/voices/custom")
def list_custom_voices() -> dict:
    items = [
        {
            "id": f"custom:{p.name}",
            "name": p.name,
            "kind": p.suffix.lower().lstrip("."),
            "size_bytes": p.stat().st_size,
        }
        for p in _list_custom_voice_files()
    ]
    return {"voices": items}


def _trim_wav_bytes(data: bytes, max_s: float = 10.0, max_bytes: int = 1_800_000) -> bytes:
    # pocket-tts rejects multipart voice_wav bodies over ~2 MiB with 400 Request payload is too large
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            frame_bytes = max(1, w.getnchannels() * w.getsampwidth())
            max_frames = min(int(w.getframerate() * max_s), max_bytes // frame_bytes)
            if max_frames <= 0 or w.getnframes() <= max_frames:
                return data
            params = w.getparams()
            frames = w.readframes(max_frames)
    except Exception:
        return data
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setparams(params)
        w.writeframes(frames)
    return out.getvalue()


@router.post("/voices/upload")
async def upload_custom_voice(file: UploadFile = File(...)) -> dict:
    fname = file.filename or ""
    ext = Path(fname).suffix.lower()
    if ext not in {".safetensors", ".wav"}:
        raise HTTPException(status_code=400, detail="Only .safetensors or .wav voice files are supported")
    safe_name = _sanitize_ext_filename(fname, (".safetensors", ".wav"), "voice")
    data = await _read_upload_bounded(file, MAX_VOICE_BYTES, "Voice file")
    if ext == ".wav":
        data = _trim_wav_bytes(data)
    VOICES_DIR.mkdir(parents=True, exist_ok=True)
    dest = (VOICES_DIR / safe_name).resolve()
    dest.write_bytes(data)
    voice_id = f"custom:{safe_name}"
    return {
        "ok": True,
        "voice": {"id": voice_id, "name": safe_name, "kind": ext.lstrip("."), "size_bytes": len(data)},
    }


@router.get("/voices/file/{filename}")
def get_custom_voice_file(filename: str) -> FileResponse:
    path = _safe_child(VOICES_DIR, filename)
    if path.suffix.lower() not in {".safetensors", ".wav"}:
        raise HTTPException(status_code=400, detail="Unsupported voice file")
    media = "audio/wav" if path.suffix.lower() == ".wav" else "application/octet-stream"
    return FileResponse(path, media_type=media, filename=path.name)


@router.delete("/voices/{filename}")
def delete_custom_voice(filename: str) -> dict:
    path = _safe_child(VOICES_DIR, filename)
    path.unlink(missing_ok=True)
    return {"ok": True, "deleted": path.name}


@router.get("/models/{filename}/b64")
def get_model_b64(filename: str) -> dict:
    path = _safe_child(MODELS_DIR, filename)
    if path.suffix.lower() != ".vrm":
        raise HTTPException(status_code=400, detail="Only .vrm files are served")
    raw = path.read_bytes()
    return {
        "name": path.name,
        "size_bytes": len(raw),
        "data_b64": base64.b64encode(raw).decode("ascii"),
    }


@router.get("/models/{filename}")
def get_model(filename: str) -> FileResponse:
    path = _safe_child(MODELS_DIR, filename)
    if path.suffix.lower() != ".vrm":
        raise HTTPException(status_code=400, detail="Only .vrm files are served")
    return FileResponse(path, media_type="model/gltf-binary", filename=path.name)


@router.get("/viewer", response_class=HTMLResponse)
def get_viewer() -> HTMLResponse:
    index_path = WEB_DIR / "index.html"
    if not index_path.is_file():
        raise HTTPException(status_code=404, detail="web/index.html missing")
    return HTMLResponse(index_path.read_text(encoding="utf-8"))


@router.get("/assets/{filename}")
def get_asset(filename: str) -> FileResponse:
    path = _safe_child(WEB_DIST_DIR, filename)
    media_type, _ = mimetypes.guess_type(path.name)
    if path.suffix == ".js":
        media_type = "application/javascript"
    elif path.suffix == ".map":
        media_type = "application/json"
    return FileResponse(path, media_type=media_type or "application/octet-stream")


# --- Pocket TTS local worker + proxy ---

def _find_pocket_tts_bin() -> Path | None:
    if BIN_DIR.is_dir():
        for candidate in BIN_DIR.rglob("pocket-tts*"):
            if candidate.is_file() and candidate.name.lower() in {"pocket-tts.exe", "pocket-tts"}:
                return candidate
    found = shutil.which("pocket-tts")
    return Path(found) if found else None


def _pocket_tts_healthy(timeout: float = 1.0, base_url: str = POCKET_TTS_URL) -> bool:
    try:
        with urllib.request.urlopen(f"{base_url}/health", timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def _spawn_pocket_tts(bin_path: Path, port: int, model_args: list[str], voice: str) -> subprocess.Popen:
    cmd = [
        str(bin_path),
        "serve",
        "--host", POCKET_TTS_HOST,
        "--port", str(port),
        *model_args,
        "--default-voice", voice,
    ]
    kwargs: dict[str, Any] = {
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return subprocess.Popen(cmd, **kwargs)


def _wait_pocket_tts(wait_s: float, base_url: str = POCKET_TTS_URL) -> bool:
    deadline = time.monotonic() + wait_s
    while time.monotonic() < deadline:
        if _pocket_tts_healthy(0.8, base_url):
            return True
        time.sleep(0.25)
    return _pocket_tts_healthy(0.5, base_url)


def _ensure_pocket_tts(wait_s: float = 0.0) -> bool:
    global _tts_proc
    if _pocket_tts_healthy(0.8):
        return True
    with _tts_lock:
        if _pocket_tts_healthy(0.8):
            return True
        bin_path = _find_pocket_tts_bin()
        if not bin_path:
            return False
        if _tts_proc is None or _tts_proc.poll() is not None:
            settings = _load_settings()
            voice = str(settings.get("tts_voice") or "azelma")
            # --default-voice only accepts built-in catalog names, never Animama URLs or custom:*
            boot_voice = voice if (voice in POCKET_TTS_VOICES and voice not in ANIMAMA_FEMALE_VOICES) else "azelma"
            _tts_proc = _spawn_pocket_tts(
                bin_path, POCKET_TTS_PORT, ["--language", POCKET_TTS_LANGUAGE], boot_voice
            )
    return _wait_pocket_tts(wait_s)


def _ensure_pocket_tts_tr(wait_s: float = 0.0) -> bool:
    global _tts_tr_proc
    if _pocket_tts_healthy(0.8, POCKET_TTS_TR_URL):
        return True
    with _tts_lock:
        if _tts_tr_proc is None or _tts_tr_proc.poll() is not None:
            bin_path = _find_pocket_tts_bin()
            if not bin_path:
                return False
            _tts_tr_proc = _spawn_pocket_tts(
                bin_path, POCKET_TTS_TR_PORT, ["--config", POCKET_TTS_TR_CONFIG], POCKET_TTS_TR_VOICES["azelma-tr"]
            )
    return _wait_pocket_tts(wait_s, POCKET_TTS_TR_URL)


def _lower_tr(text: str) -> str:
    """Lowercase for the Turkish model, which never saw "I" or "İ" in training.

    "I" becomes "ı" only in words with another Turkish letter, so API and Instagram keep their i.
    """
    def word(m: re.Match[str]) -> str:
        w = m.group().replace("İ", "i")
        if any(c in "ğĞşŞıçÇöÖüÜ" for c in w):
            w = w.replace("I", "ı")
        return w.lower()

    return re.sub(r"\w+", word, text)


def _clean_tts_text(raw: str) -> str:
    text = re.sub(r"```[\s\S]*?```", " ", raw or "")
    text = re.sub(r"^MEDIA:.*$", " ", text, flags=re.MULTILINE)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", " ", text)
    text = re.sub(r"[`*_~#>|]", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def _encode_multipart(
    fields: dict[str, str],
    files: dict[str, tuple[str, bytes, str]] | None = None,
) -> tuple[bytes, str]:
    boundary = f"----HermesAvatar{uuid.uuid4().hex}"
    parts: list[bytes] = []
    for key, val in fields.items():
        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{key}"\r\n\r\n'
            f"{val}\r\n".encode("utf-8")
        )
    for key, (filename, data, mime) in (files or {}).items():
        header = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{key}"; filename="{filename}"\r\n'
            f"Content-Type: {mime}\r\n\r\n"
        ).encode("utf-8")
        parts.append(header + data + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def _edge_tts_available() -> bool:
    try:
        import edge_tts  # noqa: F401

        return True
    except ImportError:
        return False


def _resolve_edge_voice(voice: str) -> str:
    if voice in EDGE_TTS_VOICES:
        return EDGE_TTS_VOICES[voice]
    short = voice[len("edge:"):]
    if short in EDGE_TTS_VOICES.values():
        return short
    raise HTTPException(status_code=400, detail=f"Unknown Edge voice: {voice}")


def _synthesize_edge_tts(text: str, edge_voice: str) -> bytes:
    try:
        import edge_tts
    except ImportError as exc:
        raise HTTPException(
            status_code=503,
            detail="edge-tts package is not installed in the Hermes Python environment",
        ) from exc

    async def _collect() -> bytes:
        comm = edge_tts.Communicate(text=text, voice=edge_voice)
        buf = bytearray()
        async for chunk in comm.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                buf.extend(chunk["data"])
        return bytes(buf)

    try:
        audio_bytes = asyncio.run(_collect())
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Edge TTS failed: {exc}") from exc
    if not audio_bytes:
        raise HTTPException(status_code=502, detail="Edge TTS returned empty audio")
    return audio_bytes


@router.get("/tts/status")
def tts_status() -> dict:
    bin_path = _find_pocket_tts_bin()
    pocket_ready = _pocket_tts_healthy(0.8)
    edge_ready = _edge_tts_available()
    custom_files = _list_custom_voice_files()
    custom_ids = [f"custom:{p.name}" for p in custom_files]
    edge_ids = list(EDGE_TTS_VOICES.keys()) if edge_ready else []
    return {
        "ready": pocket_ready or edge_ready,
        "pocket_ready": pocket_ready,
        "edge_ready": edge_ready,
        "binary_found": bin_path is not None,
        "language": POCKET_TTS_LANGUAGE,
        "url": POCKET_TTS_URL,
        "voices": [*edge_ids, *custom_ids, *POCKET_TTS_TR_VOICES, *POCKET_TTS_VOICES],
        "edge_voices": edge_ids,
        "custom_voices": [
            {"id": f"custom:{p.name}", "name": p.name, "kind": p.suffix.lower().lstrip("."), "size_bytes": p.stat().st_size}
            for p in custom_files
        ],
    }


@router.post("/tts/start")
def tts_start() -> dict:
    ready = _ensure_pocket_tts(wait_s=6.0)
    return {
        "ok": ready,
        "ready": ready,
        "binary_found": _find_pocket_tts_bin() is not None,
    }


# --- Per-sentence language routing (TR <-> EN) -------------------------------
_TR_STRONG_CHARS = frozenset("ğĞşŞıİ")
_TR_SOFT_CHARS = frozenset("çÇöÖüÜ")
_TR_WORDS = frozenset(
    "ve bir bu şu o da de ki mi mı mu mü ne için ile gibi çok daha en ama fakat "
    "veya ya yani şimdi sonra önce var yok değil evet hayır ben sen biz siz onlar "
    "bana sana beni seni bunu şunu onu burada orada nasıl neden niye hangi kadar "
    "olarak olan oldu olur bile hem hep her hiç tamam iyi kötü güzel suan simdi "
    "lan la olm amk bi nese iste işte yaptım yaptin tamamdır merhaba selam".split()
)
_EN_WORDS = frozenset(
    "the a an and or but of to in on at for with from by is are was were be been "
    "being am it its this that these those you your we our they their he she his "
    "her i my me not no yes do does did have has had will would can could should "
    "what which who how why when where there here just so if then than all some "
    "any about into out up down now very really okay hello hi thanks".split()
)
_TR_SUFFIX_RE = re.compile(r"(?:iyor|ıyor|uyor|üyor|yorum|yoruz|miş|mış|muş|müş|ları|leri)$")
_TR_APOSTROPHE_RE = re.compile(
    r"\w['\u2019](?:[ıiuüae]|[dt][ae]n?|y[ae]|n[ıiuü]n|[ıiuü]n|l[ae]r\w*)\b", re.IGNORECASE
)
_WORD_RE = re.compile(r"[a-zA-ZçğıöşüÇĞİÖŞÜ]+")


def _detect_text_language(text: str) -> str | None:
    """Cheap TR/EN guess for one sentence; None when there is no signal."""
    if any(c in _TR_STRONG_CHARS for c in text):
        return "tr"
    tr = 2 * len(_TR_APOSTROPHE_RE.findall(text))
    en = 0
    for w in _WORD_RE.findall(text):
        lw = w.lower()
        if lw in _TR_WORDS or _TR_SUFFIX_RE.search(lw):
            tr += 1
        elif lw in _EN_WORDS:
            en += 1
    if any(c in _TR_SOFT_CHARS for c in text):
        tr += 1
    if tr > en:
        return "tr"
    if en > tr:
        return "en"
    return None


def _voice_language(voice: str) -> str:
    return "tr" if voice.startswith("edge:tr-") or voice in POCKET_TTS_TR_VOICES else "en"


def _voice_is_usable(voice: str) -> bool:
    if voice.startswith("edge:"):
        short = voice[len("edge:"):]
        return voice in EDGE_TTS_VOICES or short in EDGE_TTS_VOICES.values()
    if voice.startswith("custom:"):
        try:
            return _safe_child(VOICES_DIR, voice[len("custom:"):]).is_file()
        except HTTPException:
            return False
    return voice in POCKET_TTS_VOICES or voice in POCKET_TTS_TR_VOICES


def _route_voice_for_text(text: str, voice: str, settings: dict[str, Any]) -> tuple[str, str | None]:
    """Swap to the configured TR/EN voice when the sentence's language differs from the voice's."""
    if not settings.get("tts_auto_language", True):
        return voice, None
    lang = _detect_text_language(text)
    if lang is None or lang == _voice_language(voice):
        return voice, lang
    alt = str(settings.get(f"tts_voice_{lang}") or "").strip()
    if alt and _voice_is_usable(alt) and _voice_language(alt) == lang:
        return alt, lang
    return voice, lang


@router.post("/tts/speak")
def tts_speak(payload: dict[str, Any], request: Request) -> dict:
    text = _clean_tts_text(str(payload.get("text") or ""))
    if not text:
        raise HTTPException(status_code=400, detail="Empty text")
    if len(text) > 1200:
        text = text[:1200]
    settings = _load_settings()
    voice = str(payload.get("voice") or settings.get("tts_voice") or "azelma").strip()
    if payload.get("auto_language") is False:
        settings = {**settings, "tts_auto_language": False}
    voice, lang = _route_voice_for_text(text, voice, settings)
    if voice.startswith("edge:"):
        edge_voice = _resolve_edge_voice(voice)
        mp3_bytes = _synthesize_edge_tts(text, edge_voice)
        return {
            "ok": True,
            "voice": voice,
            "language": lang,
            "mime": "audio/mpeg",
            "size_bytes": len(mp3_bytes),
            "audio_b64": base64.b64encode(mp3_bytes).decode("ascii"),
        }
    turkish = voice in POCKET_TTS_TR_VOICES
    fields: dict[str, str] = {"text": _lower_tr(text) if turkish else text}
    files: dict[str, tuple[str, bytes, str]] = {}
    if voice.startswith("custom:"):
        fname = voice[len("custom:"):]
        path = _safe_child(VOICES_DIR, fname)
        if path.suffix.lower() == ".wav":
            files["voice_wav"] = (path.name, _trim_wav_bytes(path.read_bytes()), "audio/wav")
        else:
            port = request.url.port
            loopback_base = f"http://127.0.0.1:{port}" if port else "http://127.0.0.1"
            fields["voice_url"] = f"{loopback_base}/api/plugins/hermes-avatar/voices/file/{path.name}"
    elif voice and not turkish:  # the Turkish worker already boots with its voice
        if voice not in POCKET_TTS_VOICES:
            raise HTTPException(status_code=400, detail=f"Unknown voice: {voice}")
        fields["voice_url"] = ANIMAMA_FEMALE_VOICES.get(voice, voice)
    ready = _ensure_pocket_tts_tr(wait_s=30.0) if turkish else _ensure_pocket_tts(wait_s=10.0)
    if not ready:
        raise HTTPException(status_code=503, detail="Pocket TTS server is starting or unavailable")
    body, content_type = _encode_multipart(fields, files or None)
    req = urllib.request.Request(
        f"{POCKET_TTS_TR_URL if turkish else POCKET_TTS_URL}/tts",
        data=body,
        headers={"Content-Type": content_type},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60.0) as resp:
            wav_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        if voice.startswith("custom:") and voice.lower().endswith(".wav"):
            detail = f"{detail} (Note: .wav voice cloning requires HuggingFace auth for Kyutai gated weights; .safetensors states work without auth.)"
        raise HTTPException(status_code=502, detail=f"Pocket TTS error {exc.code}: {detail}") from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Pocket TTS request failed: {exc}") from exc
    return {
        "ok": True,
        "voice": voice,
        "language": lang,
        "mime": "audio/wav",
        "size_bytes": len(wav_bytes),
        "audio_b64": base64.b64encode(wav_bytes).decode("ascii"),
    }


@router.post("/react")
def trigger_reaction(payload: dict[str, Any]) -> dict:
    expr = str(payload.get("expression") or "neutral").strip()
    intensity = max(0.1, min(1.0, float(payload.get("intensity", 0.9))))
    duration_ms = max(500, min(30000, int(payload.get("duration_ms", 6000))))
    data: dict[str, Any] = {
        "expression": expr,
        "intensity": intensity,
        "duration_ms": duration_ms,
        "ts": int(time.time() * 1000),
    }
    action = str(payload.get("action") or "").strip().lower()
    if action:
        data["action"] = action
    animation = str(payload.get("animation") or "").strip()
    if animation:
        data["animation"] = animation
        data["loop"] = bool(payload.get("loop", False))
    WEB_DIST_DIR.mkdir(parents=True, exist_ok=True)
    (WEB_DIST_DIR / "reaction.json").write_text(json.dumps(data), encoding="utf-8")
    return {"ok": True, "reaction": data}


_OLLAMA_URL = "http://127.0.0.1:11434/api/chat"
_VALID_EMOTIONS = {"neutral", "happy", "relaxed", "surprised", "sad", "angry"}
_EMOTION_ALIASES = {
    "calm": "relaxed", "warm": "relaxed", "grateful": "relaxed", "caring": "relaxed",
    "joy": "happy", "excited": "happy", "amused": "happy", "proud": "happy", "love": "happy",
    "amazed": "surprised", "curious": "surprised", "confused": "surprised", "shocked": "surprised",
    "sorry": "sad", "apologetic": "sad", "disappointed": "sad", "worried": "sad", "grief": "sad",
    "annoyed": "angry", "frustrated": "angry", "disapproval": "angry", "warning": "angry",
}
_EMOTION_SYS = (
    "Classify the emotional tone of this AI assistant reply for a 3D avatar face. "
    "Respond with JSON only: {\"emotion\": \"neutral|happy|relaxed|surprised|sad|angry\", \"intensity\": 0.3..1.0}. "
    "Default to neutral for normal, matter-of-fact, polite, status, or sign-off replies. "
    "Only use happy for genuinely celebratory/excited news, relaxed for explicit calm comfort, "
    "surprised for genuine unexpected findings, sad for apologies/failures/bad news, angry for stern warnings."
)


@router.post("/emotion/classify")
def classify_emotion_endpoint(payload: dict[str, Any]) -> dict:
    text = str(payload.get("text") or "").strip()
    if not text:
        return {"ok": True, "emotion": "neutral", "intensity": 0.5, "latency_ms": 0}
    model = str(payload.get("model") or _load_settings().get("emotion_model") or "qwen3.5:4b").strip()
    t0 = time.monotonic()
    req_body = json.dumps({
        "model": model,
        "stream": False,
        "think": False,
        "format": "json",
        "options": {"temperature": 0.1, "num_predict": 48},
        "messages": [
            {"role": "system", "content": _EMOTION_SYS},
            {"role": "user", "content": text[:700]},
        ],
    }).encode("utf-8")
    req = urllib.request.Request(
        _OLLAMA_URL,
        data=req_body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        parsed = json.loads(raw.get("message", {}).get("content") or "{}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Ollama emotion classify failed: {exc}") from exc
    raw_em = str(parsed.get("emotion") or "neutral").strip().lower()
    emotion = raw_em if raw_em in _VALID_EMOTIONS else _EMOTION_ALIASES.get(raw_em, "neutral")
    try:
        intensity = max(0.25, min(1.0, float(parsed.get("intensity", 0.75))))
    except (TypeError, ValueError):
        intensity = 0.75
    return {
        "ok": True,
        "emotion": emotion,
        "intensity": intensity,
        "model": model,
        "latency_ms": int((time.monotonic() - t0) * 1000),
    }


_SUMMARIZE_SYS = (
    "You convert an AI assistant reply into natural speech for a 3D avatar and classify its tone. "
    "Respond with JSON only: {\"speech\": \"...\", \"emotion\": \"neutral|happy|relaxed|surprised|sad|angry\", \"intensity\": 0.3..1.0}. "
    "Rules for speech: 1 to 2 short, natural conversational sentences in first person as the assistant. "
    "Always write speech in the exact same language as the input reply (Turkish stays Turkish, English stays English). "
    "Summarize the main answer or outcome clearly. NEVER read file paths, code, flags, URLs, markdown, arrows, or long bullet lists. "
    "Keep it under 35 words."
)


@router.post("/emotion/summarize")
def summarize_speech_endpoint(payload: dict[str, Any]) -> dict:
    text = str(payload.get("text") or "").strip()
    if not text:
        return {"ok": True, "speech": "", "emotion": "neutral", "intensity": 0.5, "latency_ms": 0}
    model = str(payload.get("model") or _load_settings().get("emotion_model") or "qwen3.5:4b").strip()
    t0 = time.monotonic()
    req_body = json.dumps({
        "model": model,
        "stream": False,
        "think": False,
        "format": "json",
        "options": {"temperature": 0.2, "num_predict": 120},
        "messages": [
            {"role": "system", "content": _SUMMARIZE_SYS},
            {"role": "user", "content": text[:1800]},
        ],
    }).encode("utf-8")
    req = urllib.request.Request(
        _OLLAMA_URL,
        data=req_body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20.0) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        parsed = json.loads(raw.get("message", {}).get("content") or "{}")
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Ollama speech summarize failed: {exc}") from exc
    speech = str(parsed.get("speech") or "").strip()
    raw_em = str(parsed.get("emotion") or "neutral").strip().lower()
    emotion = raw_em if raw_em in _VALID_EMOTIONS else _EMOTION_ALIASES.get(raw_em, "neutral")
    try:
        intensity = max(0.25, min(1.0, float(parsed.get("intensity", 0.75))))
    except (TypeError, ValueError):
        intensity = 0.75
    return {
        "ok": True,
        "speech": speech,
        "emotion": emotion,
        "intensity": intensity,
        "model": model,
        "latency_ms": int((time.monotonic() - t0) * 1000),
    }


if __name__ == "__main__":
    import uvicorn
    from fastapi import FastAPI

    app = FastAPI(title="Hermes Avatar Dev Server")
    app.include_router(router, prefix="/api/plugins/hermes-avatar")
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
