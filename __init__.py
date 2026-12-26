"""Hermes Avatar agent plugin entry point.

Registers the `avatar_react` tool so Hermes Agent can explicitly drive the 3D VRM
avatar's expressions, anime VFX, sleep/wake state, click interactions, and animations, and brings the
avatar to the terminal (`/companion`, see terminal/).
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from .terminal.companion import Companion, install

PLUGIN_ROOT = Path(__file__).resolve().parent
REACTION_PATH = PLUGIN_ROOT / "web" / "dist" / "reaction.json"

_VALID_EXPRESSIONS = {"neutral", "happy", "relaxed", "surprised", "sad", "angry"}
_VALID_ACTIONS = {"", "none", "sleep", "wake", "headpat", "poke"}

_companion: Companion | None = None

AVATAR_REACT_SCHEMA: dict[str, Any] = {
    "name": "avatar_react",
    "description": (
        "Trigger an explicit expression, anime VFX, sleep/wake action, or gesture/VRMA animation "
        "on the user's Hermes Avatar VRM character."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "expression": {
                "type": "string",
                "enum": ["neutral", "happy", "relaxed", "surprised", "sad", "angry"],
                "description": "Facial expression + matching anime VFX (happy=sparkles, angry=vein, surprised=!, sad=sweatdrop).",
            },
            "intensity": {
                "type": "number",
                "minimum": 0.1,
                "maximum": 1.0,
                "default": 0.9,
                "description": "Expression intensity (0.1 to 1.0).",
            },
            "duration_ms": {
                "type": "integer",
                "minimum": 500,
                "maximum": 30000,
                "default": 6000,
                "description": "How long to hold the reaction in milliseconds.",
            },
            "action": {
                "type": "string",
                "enum": ["none", "sleep", "wake", "headpat", "poke"],
                "description": "Optional behavior action: force sleep, wake up, headpat, or poke.",
            },
            "animation": {
                "type": "string",
                "description": "Optional gesture preset ('wave', 'nod', 'shake', 'bow', 'cheer', 'stop') or uploaded .vrma filename (e.g. 'test.vrma').",
            },
            "loop": {
                "type": "boolean",
                "default": False,
                "description": "Loop a .vrma animation until stopped.",
            },
        },
        "required": [],
    },
}


def _handle_avatar_react(args: dict[str, Any], **_kwargs: Any) -> str:
    expr = str(args.get("expression") or "").strip().lower()
    if expr and expr not in _VALID_EXPRESSIONS:
        expr = "neutral"
    action = str(args.get("action") or "").strip().lower()
    if action == "none" or action not in _VALID_ACTIONS:
        action = ""
    animation = str(args.get("animation") or "").strip()
    loop = bool(args.get("loop", False))
    try:
        intensity = max(0.1, min(1.0, float(args.get("intensity", 0.9))))
    except (TypeError, ValueError):
        intensity = 0.9
    try:
        duration_ms = max(500, min(30000, int(args.get("duration_ms", 6000))))
    except (TypeError, ValueError):
        duration_ms = 6000

    data: dict[str, Any] = {
        "expression": expr or "neutral",
        "intensity": intensity,
        "duration_ms": duration_ms,
        "ts": int(time.time() * 1000),
    }
    if action:
        data["action"] = action
    if animation:
        data["animation"] = animation
        data["loop"] = loop

    REACTION_PATH.parent.mkdir(parents=True, exist_ok=True)
    REACTION_PATH.write_text(json.dumps(data), encoding="utf-8")
    if _companion is not None:
        _companion.react(data)
    return json.dumps({"ok": True, "reaction": data})


def register(ctx) -> None:
    """Register the avatar_react tool and the terminal companion."""
    global _companion
    _companion = install(ctx)
    ctx.register_tool(
        name="avatar_react",
        toolset="hermes-avatar",
        schema=AVATAR_REACT_SCHEMA,
        handler=_handle_avatar_react,
        description="Control the 3D Hermes Avatar expressions, VFX, sleep/wake, and animations.",
        default_platforms=("desktop",),
    )
