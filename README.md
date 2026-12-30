# Hermes Avatar

Local **3D VRM avatar**, **Pocket TTS** voice sink, and **emotion/VFX** layer for Hermes Desktop — packaged as a combined **Hermes Desktop UI plugin**, **dashboard backend API**, and **`avatar_react` agent tool**.

Hermes Agent stays the brain and tool runner; the avatar and TTS layer is a downstream display/audio sink only (never an external chat proxy).

## Features

- **Docked Right Pane, Floating Overlay & `/avatar` Settings Page**: right-side workspace pane beside chat, draggable/resizable floating overlay mode, sidebar **Avatar** tab, status-bar chip, and `⌘K` commands.
- **3D VRM 0.x / 1.0 Renderer** (`three` + `@pixiv/three-vrm`): auto-blink, idle breathing & sway, relaxed arms, cursor look-at, idle sleep/snore timer, headpat/poke click interactions, anime canvas VFX (sparkles, vein, `!`, sweatdrop), per-model material tinting & mesh visibility toggles, and `.vrma` animation clips + procedural gesture presets (`wave`, `nod`, `shake`, `bow`, `cheer`).
- **Model Library & 1-Click Catalog**: drag-and-drop or upload `.vrm` models, or download directly from the built-in catalog (`Annie`, `Andrew`, `Seed-san`, `VRM 1.0 Sample`).
- **Local Pocket TTS + Real-Time Lip-Sync**: spawns a local `pocket-tts` worker (`127.0.0.1:8766`) with WebAudio `AnalyserNode` formant-band lip-sync (`aa`/`ih`/`ou`), 30+ voices (Kyutai + 19 Animama female `.safetensors` voice states + custom `.safetensors`/`.wav` upload), smart speech mode, and 6 lip-sync sliders.
- **Auto Emotions & Speech Summarizer**: inline `[mood:*]` tag parser + optional local Ollama classifier/summarizer (`qwen3.5:4b`, `think: false`) driving facial expressions and upper-body posture.
- **Terminal Companion**: `/companion on` draws her out of colored characters in the Hermes terminal, both the classic one and `hermes --tui`.
- **Terminal Look**: the same character drawing for the live avatar in Hermes Desktop, with any model.
- **`avatar_react` Agent Tool**: lets Hermes trigger expressions, anime VFX, sleep/wake, headpat/poke, and gestures/`.vrma` clips directly from tool calls.

## In the terminal

![Her terminal version waiting, reading, typing, looking sad and sleeping](docs/terminal.gif)

| Command | What it does |
|---|---|
| `/companion on` / `/companion off` | brings her or sends her away; off at first, and the choice is remembered |
| `/companion` | switches between the two |

She thinks, types while tools run, talks, looks happy or sad with the mood of a reply, and falls asleep when left alone. `avatar_react` can make her happy, sad or sleep too. Where there is little room, less of her shows. With several terminals open, all of them follow the session that did something last.

Her frames show the avatar bundled with [pane-pal](https://github.com/Efendiminati/pane-pal), the same companion for Claude Code, not the model picked in Hermes Desktop. For your own model in characters, turn on **Terminal look** in the avatar's settings in Hermes Desktop, or `⌘K` → **Avatar: Toggle Terminal Look**:

![The avatar pane in 3D and with the terminal look](docs/terminal-look.png)

## Screenshots

The avatar's settings in Hermes Desktop:

| Model library | Character appearance |
|---|---|
| ![VRM model library with installed and downloadable models, the avatar overlay in the corner](docs/models.png) | ![Per-material tint colors and mesh part toggles](docs/appearance.png) |

**Display, scene, idle and gestures**

![Display mode, camera, idle behavior and VRMA gesture settings](docs/scene.png)

**Voice, lip-sync and auto emotions**

![Voice, lip-sync sliders and Ollama emotion settings](docs/voice.png)

## Install

### As a Hermes Plugin (Desktop UI + Backend API + `avatar_react` Tool)
```bash
hermes plugins install https://github.com/Efendiminati/hermes-avatar
hermes plugins enable hermes-avatar
```
Then in Hermes Desktop: `Ctrl+K` / `⌘K` → **Reload desktop plugins** (and restart the gateway so the backend API, the `avatar_react` tool and `/companion` load).

### Optional Local Backends
- **Pocket TTS**: place `pocket-tts` / `pocket-tts.exe` in `bin/pocket-tts/` or on `PATH` — the backend auto-starts it on `127.0.0.1:8766` when TTS is used. The `azelma-tr` voice starts a second worker on `127.0.0.1:8767` with the community [Turkish model](https://huggingface.co/alperiox/pocket-tts-turkish); its first use downloads about 400 MB, and sentences fail until that finishes.
- **Ollama (Auto Emotions / Smart Speech)**: runs against local `http://127.0.0.1:11434/api/chat` (default model `qwen3.5:4b`).

## Layout

```
├── plugin.yaml                 # Hermes plugin manifest (declares avatar_react)
├── __init__.py                 # Agent-side avatar_react tool registration
├── terminal/                   # The terminal companion: frames, player, /companion, TUI widget
├── desktop/plugin.js           # Bundled Hermes Desktop UI plugin (@hermes/plugin-sdk + three-vrm)
├── dashboard/
│   ├── manifest.json           # Dashboard API manifest
│   └── plugin_api.py           # FastAPI router (/api/plugins/hermes-avatar)
└── web/                        # Vite/esbuild source (Three.js + @pixiv/three-vrm)
```

## Disclosure

- **Filesystem**: Reads and writes `assets/settings.json`, uploaded/downloaded `.vrm` models (`assets/models/`), `.vrma` clips (`assets/animations/`), custom voice files (`assets/voices/`), and the reaction bridge file (`web/dist/reaction.json`) inside the plugin directory. The terminal companion keeps its state in `assets/terminal.json` and `assets/terminal-state.json`, and the first `/companion on` writes a small loader for `hermes --tui` to `$HERMES_HOME/tui-widgets/hermes-avatar.mjs`; delete that file if you remove the plugin.
- **Subprocesses**: When TTS is invoked and a `pocket-tts` binary exists in `bin/pocket-tts/` or on `PATH`, spawns `pocket-tts serve --host 127.0.0.1 --port 8766 --language english_2026-04 --default-voice <voice>`, and for `azelma-tr` a second one on port 8767 with `--config hf://alperiox/pocket-tts-turkish/turkish_6l.yaml`.
- **Network & credentials**: Communicates on localhost with `http://127.0.0.1:8766` and `:8767` (Pocket TTS) and `http://127.0.0.1:11434` (optional local Ollama). Outbound HTTPS requests happen only on explicit user action: downloading a catalog or user-supplied `.vrm` via `POST /models/download`, or Pocket TTS fetching a selected remote `.safetensors` voice state from `downloads.animama.ai`, or the Turkish model and azelma's recording from `huggingface.co` when `azelma-tr` is first used. Collects zero telemetry, requires no API keys or environment variables, and has no self-updater.

## Credits

- **Terminal frames** — a modified VRM sample model, © 2022 pixiv Inc., VRM Public License 1.0.
- **[Animama](https://github.com/raymond-van/animama)** (`raymond-van/animama`) — inspiration, the `Annie.vrm` and `Andrew.vrm` VRoid presets in the built-in model catalog, and the 19 `english_2026-04` female Pocket TTS `.safetensors` voice states hosted at `downloads.animama.ai` (CC-BY-4.0 / CSTR VCTK via Kyutai & Animama).
- **[Kyutai Labs — Pocket TTS](https://github.com/kyutai-labs/pocket-tts)** — local TTS engine.
- **[Pocket TTS Turkish](https://huggingface.co/alperiox/pocket-tts-turkish)** (`alperiox`, MIT) — the model behind `azelma-tr`.
- **[Pixiv — `@pixiv/three-vrm` & `@pixiv/three-vrm-animation`](https://github.com/pixiv/three-vrm)** & **[Three.js](https://threejs.org/)** — VRM/VRMA rendering.
- **VRM Consortium** — `Seed-san` and `VRM1_Constraint_Twist_Sample` (CC0 1.0) catalog models.

## License

MIT
