"""The avatar inside the Hermes terminal, drawn out of characters.

The agent, and with it this plugin's hooks and `/companion`, usually runs in the Hermes gateway while the
terminal is only a view of it. So the hooks write what is going on to a small file (`Companion`), and
whoever draws her reads it: `Stage` right above the prompt of the classic CLI, `companion.mjs` in the
TUI (`hermes --tui`). Off until `/companion on`.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from .girl import GESTURES, PER_SECOND, Player, feeling_of, load_frames

logger = logging.getLogger(__name__)

HERE = Path(__file__).resolve().parent
SAVED_PATH = HERE.parent / "assets" / "terminal.json"  # {"on": bool}
STATE_PATH = HERE.parent / "assets" / "terminal-state.json"  # what goes on, for the TUI
FEELINGS = ("happy", "sad", "surprised", "angry", "relaxed")
TERMINALS = ("cli", "tui", "local")
SLEEP_AFTER_S = 180
LEAST_ROWS = 14  # rows of the terminal she leaves to the chat and the prompt
# While one of these asks the user something, she steps aside.
QUESTIONS = ("_approval_state", "_clarify_state", "_sudo_state", "_secret_state", "_connection_state", "_slash_confirm_state",
             "_model_picker_state", "_command_palette_state")
_READING = ("read", "search", "list", "view", "web", "get", "fetch", "find", "recall")
USAGE = f"usage: /companion [on | off | {' | '.join(GESTURES)}]"

# Imported by the Hermes TUI. It does nothing once the plugin is gone.
_STUB = """// Written by the hermes-avatar plugin when /companion was turned on. Safe to delete.
let load = null
try { load = (await import(%s)).default } catch { /* the plugin was removed */ }
export default sdk => load?.(sdk)
"""


def pose_of(state: dict[str, Any], now: float) -> str:
    """What she should be doing, `now` in seconds."""
    if state["felt"] in FEELINGS and now < state["feltUntil"]:
        return state["felt"]
    mood = state["mood"]
    if mood == "speaking" and now >= state["until"]:
        mood = "idle"
    if mood != "idle":
        return mood
    if state["asleep"] or now - max(state["since"], state["until"]) > SLEEP_AFTER_S:
        return "sleep"
    return "tired" if time.localtime(now).tm_hour < 6 else "idle"


def resting() -> dict[str, Any]:
    now = time.time()
    return {"mood": "idle", "since": now, "until": now, "felt": "", "feltUntil": 0.0, "asleep": False, "play": "", "playAt": 0.0}


def is_on() -> bool:
    try:
        return json.loads(SAVED_PATH.read_text(encoding="utf-8")).get("on") is True
    except (OSError, ValueError, AttributeError):
        return False


class Companion:
    """What goes on, told by the agent's hooks and `/companion`."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sessions: set[str] = set()  # terminal sessions; the gateway's other chats are not hers to act out
        self.state = resting()

    # What is going on ---------------------------------------------------------------------------

    def tell(self, **news: Any) -> None:
        with self._lock:
            self.state.update(news)
            if not is_on():
                return
            try:
                STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
                fresh = STATE_PATH.with_suffix(f".{os.getpid()}.tmp")
                fresh.write_text(json.dumps(self.state), encoding="utf-8")
                os.replace(fresh, STATE_PATH)
            except OSError:  # the TUI is reading it right now; the next change gets through
                logger.debug("could not write the companion state", exc_info=True)

    def _mood(self, mood: str) -> None:
        now = time.time()
        self.tell(mood=mood, since=now, until=now, asleep=False)

    def on_turn(self, session_id: str = "", platform: str = "", parent_session_id: str = "", **_: Any) -> None:
        if platform in TERMINALS and not parent_session_id:
            self._sessions.add(session_id)
            self._mood("thinking")

    def on_tool(self, tool_name: str = "", session_id: str = "", **_: Any) -> None:
        if session_id in self._sessions:
            self._mood("thinking" if any(word in tool_name for word in _READING) else "working")

    def on_tool_done(self, session_id: str = "", status: str = "", **_: Any) -> None:
        if session_id not in self._sessions:
            return
        self._mood("thinking")
        if status == "error":
            self.tell(felt="sad", feltUntil=time.time() + 2.5)

    def on_reply(self, session_id: str = "", assistant_response: Any = "", **_: Any) -> None:
        if session_id not in self._sessions or not isinstance(assistant_response, str) or not assistant_response.strip():
            return
        now = time.time()
        speaking = min(12.0, 3.5 + len(assistant_response) / 100)
        self.tell(mood="speaking", since=now, until=now + speaking, felt=feeling_of(assistant_response), feltUntil=now + min(speaking, 6), asleep=False)

    def on_turn_end(self, session_id: str = "", **_: Any) -> None:
        if session_id in self._sessions and self.state["mood"] != "speaking":
            self._mood("idle")

    def react(self, reaction: dict[str, Any]) -> None:
        """What the avatar_react tool asked for."""
        now = time.time()
        news: dict[str, Any] = {"felt": reaction["expression"], "feltUntil": now + reaction["duration_ms"] / 1000}
        action = reaction.get("action")
        if action in ("sleep", "wake"):
            news.update(asleep=action == "sleep", mood="idle", since=now, until=now)
        move = "headpat" if action == "headpat" else reaction.get("animation")
        if move in GESTURES:
            news.update(play=move, playAt=now)
        self.tell(**news)

    # /companion ---------------------------------------------------------------------------------

    def command(self, raw_args: str) -> str:
        word = raw_args.strip().lower()
        if word in GESTURES:
            if not is_on():
                return "She is not here yet: /companion on"
            now = time.time()
            self.tell(play=word, playAt=now, since=now, asleep=False)
            return f"companion: {word}"
        if word not in ("", "on", "off"):
            return USAGE
        on = word == "on" if word else not is_on()
        SAVED_PATH.parent.mkdir(parents=True, exist_ok=True)
        SAVED_PATH.write_text(json.dumps({"on": on}), encoding="utf-8")
        if not on:
            return "The companion is off. /companion on brings her back."
        self._install_widget()
        self.tell(**{**resting(), "play": "wave", "playAt": time.time()})
        return f"She is in the terminal. /companion off sends her away. She can also {', '.join(GESTURES)}."

    @staticmethod
    def _install_widget() -> None:
        """Lets the TUI find her: it only loads widgets from its own folder."""
        try:
            from hermes_constants import get_hermes_home

            stub = Path(get_hermes_home()) / "tui-widgets" / "hermes-avatar.mjs"
            text = _STUB % json.dumps((HERE / "companion.mjs").as_uri())
            if not stub.is_file() or stub.read_text(encoding="utf-8") != text:
                stub.parent.mkdir(parents=True, exist_ok=True)
                stub.write_text(text, encoding="utf-8")
        except Exception:
            logger.warning("could not add the companion to the TUI", exc_info=True)


class Stage:
    """Her place in the classic CLI, right above the prompt. It takes no rows while she is off."""

    def __init__(self, cli: Any, app: Any) -> None:
        self._cli = cli
        self._app = app
        self._player: Player | None = None
        self._picture: list = []
        self._state = resting()
        self._opened = time.time()
        self._changed = 0.0
        self._played = self._opened

    def window(self) -> Any:
        from prompt_toolkit.layout import Window, WindowAlign
        from prompt_toolkit.layout.controls import FormattedTextControl

        return Window(content=FormattedTextControl(self._fragments), height=self._height, align=WindowAlign.RIGHT, dont_extend_height=True)

    def _height(self) -> int:
        return 0 if any(getattr(self._cli, name, None) for name in QUESTIONS) else len(self._picture)

    def _fragments(self) -> list[tuple[str, str]]:
        fragments: list[tuple[str, str]] = []
        for line in self._picture:
            if fragments:
                fragments.append(("", "\n"))
            fragments.extend((f"fg:{color}" if color else "", text) for color, text in line)
        return fragments

    def run(self) -> None:
        on, checked = False, 0.0
        while not getattr(self._cli, "_should_exit", False) and not getattr(self._cli, "_terminal_io_broken", False):
            if time.time() - checked > 1:
                on, checked = is_on(), time.time()
            picture = self._next() if on else []
            if picture != self._picture:
                self._picture = picture
                self._app.invalidate()
            time.sleep(1 / PER_SECOND if on else 1)

    def _next(self) -> list:
        if self._player is None:
            self._player = Player(load_frames())
        self._hear()
        self._player.step(pose_of(self._state, time.time()))
        size = self._app.output.get_size()
        return self.fit(size.columns, size.rows)

    def _hear(self) -> None:
        try:
            changed = STATE_PATH.stat().st_mtime
            # What was written before this terminal opened is from an earlier session.
            if changed == self._changed or changed < self._opened:
                return
            self._state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return  # nothing yet, or it is being replaced right now
        self._changed = changed
        if self._state["playAt"] > self._played:
            self._played = self._state["playAt"]
            self._player.play(self._state["play"])

    def fit(self, columns: int, rows: int) -> list:
        room = rows - LEAST_ROWS
        if columns < 32 or room < 8:
            return []  # no room for even her face
        return self._player.picture("large" if room >= 40 and columns >= 80 else "small", room)


def _find_stage() -> None:
    """Waits for the prompt of the classic CLI and puts her above it.

    Plugins load after the prompt is laid out, too late for `_get_extra_tui_widgets`, Hermes' place for
    extra widgets. That place is right before the pet's window, which also knows the CLI it belongs to.
    """
    from prompt_toolkit.application import get_app_or_none

    for _ in range(300):
        time.sleep(0.2)
        app = get_app_or_none()
        if app is None or not app.is_running or app.loop is None:
            continue
        rows = getattr(app.layout.container, "children", [])
        for at, row in enumerate(rows):
            pet = getattr(getattr(row, "content", None), "text", None)
            if getattr(pet, "__name__", "") == "_pet_fragments":
                stage = Stage(pet.__self__, app)
                app.loop.call_soon_threadsafe(rows.insert, at, stage.window())
                stage.run()
                return
        return


def install(ctx: Any) -> Companion:
    """Registers her command and hooks, and in a terminal looks for her place."""
    companion = Companion()
    ctx.register_command(
        "companion", companion.command, description="The avatar in the terminal, drawn out of characters",
        args_hint=f"[on|off|{'|'.join(GESTURES)}]", busy_policy="dispatch",
    )
    for hook, callback in {
        "pre_llm_call": companion.on_turn, "pre_tool_call": companion.on_tool, "post_tool_call": companion.on_tool_done,
        "post_llm_call": companion.on_reply, "on_session_end": companion.on_turn_end,
    }.items():
        ctx.register_hook(hook, callback)
    if "cli" in sys.modules and sys.stdout is not None and sys.stdout.isatty() and not any(t.name == "avatar-stage" for t in threading.enumerate()):
        threading.Thread(target=_find_stage, name="avatar-stage", daemon=True).start()
    return companion
