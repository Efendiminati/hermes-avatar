# Hermes Avatar — VRM Render + Local TTS Inside Hermes

## Goal
Hermes owns brain, tools, `delegate_task`, and session state. VRM avatar + TTS layer is a downstream display/audio sink only — never an external chat wrapper.

## Verified Hermes Integration Architecture
Unified plugin package at `~/.hermes/plugins/hermes-avatar/` (linked from `C:\Users\EfendEEz\projects\hermes-avatar`):

```
hermes-avatar/
├── plugin.yaml                 # Agent plugin manifest (hooks + settings)
├── __init__.py                 # ctx.register_hook(...) -> TTS + broadcast_plugin_event
├── dashboard/
│   ├── manifest.json           # {"name": "hermes-avatar", "api": "plugin_api.py", "tab": {"hidden": true}}
│   └── plugin_api.py           # FastAPI APIRouter mounted at /api/plugins/hermes-avatar/
├── desktop/
│   └── plugin.js               # Auto-synced to ~/.hermes/desktop-plugins/hermes-avatar/
└── web/                        # Vite/esbuild source (Three.js + @pixiv/three-vrm)
```

### Verified API Contracts & Constraints
- **Surface**:
  - Phase 1 prototype: `desktop_preview` (`action='open'`, URL/HTML) beside chat — zero plugin reload loop.
  - Phase 2+ permanent UI: desktop plugin `'panes'` (`placement: 'right'`, `dock: { pane: 'workspace', pos: 'right' }`, `width: '360px'`). Never `ROUTES_AREA` for live avatar (replaces chat); `ROUTES_AREA` OK for `/avatar` settings only.
- **Desktop plugin bundling**: `desktop/plugin.js` only resolves `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`. Bundle `three` + `@pixiv/three-vrm` into `desktop/plugin.js` (externalizing those 3) OR host in `<SandboxedFrame>` + `postMessage` (note: `<SandboxedFrame>` strips `allow-same-origin` and mic `allow`). **Chosen: bundle Three.js + three-vrm into `desktop/plugin.js` for direct `<canvas>` + WebAudio + `ctx.onEvent` access** (stays well under 64 MB copy cap).
- **Backend (`dashboard/plugin_api.py`)**:
  - Exports `router = APIRouter()`, mounted at `/api/plugins/hermes-avatar/`.
  - Loaded via `spec_from_file_location` (no package) — use `importlib.util.spec_from_file_location` for sibling `.py` modules, not relative imports.
  - Gated by `plugins.enabled` in `config.yaml` + gateway restart once; desktop half toggled in Capabilities -> Plugins.
  - Serves VRM assets (`GET /models`, `GET /models/{name}`), TTS synthesis (`POST /tts/speak`, `WS /events`), config (`GET/POST /settings`).
- **Event Streams (both verified)**:
  - **Renderer-native (`ctx.onEvent`)**: `message.start`, `message.delta`, `message.complete`, `tool.start`, `tool.progress`, `tool.complete` + `host.state.busy` / `host.state.awaitingResponse`.
  - **Agent-side hooks (`ctx.register_hook`)**: `on_stream_start`, `on_stream_delta`, `on_stream_end`, `post_llm_call`, `pre_tool_call`, `post_tool_call`.
  - **Backend -> Desktop push**: `hermes_cli.plugin_events.broadcast_plugin_event("hermes-avatar", event, payload)` -> arrives as `plugin.hermes-avatar.<event>` in `ctx.onEvent`; `ctx.socket('/events')` for binary/streamed audio or lip-sync frames (local gateway auto-auths via native grant).

## Stack (MIT / Apache-2.0)
- **3D / VRM**: `three`, `@pixiv/three-vrm`, optional `three-liltoon`, `three.quarks`
- **TTS**: `pocket-tts` (`kyutai-labs/pocket-tts`, local CPU/GPU + voice cloning) primary; Hermes built-in `tts` fallback
- **Lip-sync & Motion**: WebAudio `AnalyserNode` RMS/FFT jaw-open + procedural blink/idle breathing + lightweight emotion parser (`[mood:happy]`, etc.)
- **STT / Voice Input (Phase 4)**: Parakeet / SenseVoice + `smart-turn` VAD -> `host.request` / Hermes session

## Phases & Tasks

### Phase 1 — Minimal Backend + VRM Side-Pane (Smoke Test)
- [x] Scaffold `plugin.yaml`, `dashboard/manifest.json`, `dashboard/plugin_api.py` (health + static/model serving).
- [x] Fetch/drop a CC0/MIT sample `.vrm` into `assets/models/` (`VRM1_Constraint_Twist_Sample.vrm`).
- [x] Build minimal `web/` Three.js + `@pixiv/three-vrm` viewer (orbit/bust framing, auto-blink, idle breathing, resize observer, drag-drop `.vrm`, expression test bar).
- [x] Open in `desktop_preview` beside chat -> verified 180 fps WebGL render + VRM 1.0 load.

### Phase 2 — Native Desktop Pane + Event-Driven States
- [x] Bundle `web/` viewer into `desktop/plugin.js` (`esbuild`, externalizing `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`).
- [x] Register `'panes'` (`placement: 'right'`, `dock: { pane: 'workspace', pos: 'right' }`) + statusbar chip + `PALETTE_AREA` commands.
- [x] Wire `ctx.onEvent` (`message.start`/`delta`/`complete`, `tool.start`/`progress`/`complete`) + `host.state.busy` -> idle / thinking / working / speaking expressions.
- [x] Syntax gate (`node --input-type=module --check < desktop/plugin.js`) + link into `~/.hermes/plugins/hermes-avatar` (junction created; enable in Capabilities -> Plugins + restart gateway).

### Phase 3 — Pocket TTS + Real-Time Lip-Sync
- [x] Add `pocket-tts` local worker + `/tts/status`, `/tts/start`, `/tts/speak` proxy in `dashboard/plugin_api.py` (standalone `pocket-tts.exe` v4.0.1 + `english_18m_2026-10` CPU model, auto-launched on `127.0.0.1:8766`).
- [x] Sentence chunking on `message.delta`/`message.complete` + WebAudio playback queue + `AnalyserNode` formant bands -> VRM `aa`/`ih`/`ou` lip-sync + mute/stop/voice controls in pane header & Customize drawer.
- [x] Auto emotion layer: inline `[mood:*]` tag parser + async local Ollama classifier (`qwen3.5:4b` w/ `think: false`) -> VRM facial expressions + matching upper-body/head posture (`happy`/`relaxed`/`surprised`/`sad`/`angry`), customizable in `⚙` drawer.

### Phase 4 — Settings Page + Voice Input (STT)
- [x] `ROUTES_AREA` `/avatar` full settings page + `SIDEBAR_NAV_AREA` (`Avatar`) + `PALETTE_AREA` command, live-synced with right pane (VRM library + upload, scene/camera/idle, Pocket TTS + 6 lip-sync sliders + test phrase, Ollama Auto Emotions + live classifier tester + reaction preview).
- [x] Voice Input (STT): uses Hermes Desktop's built-in composer microphone + local Faster-Whisper (`stt.enabled: true`) — no duplicate STT daemon needed.
