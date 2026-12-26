"""Plays the avatar's character frames.

`girl.json` holds her seven poses, made out of characters from pictures of the 3D avatar. The same frames
and the same player are in https://github.com/Efendiminati/pane-pal, which also has the tool that makes
them (tools/ascii_girl.py). `companion.mjs` is this player for the Hermes TUI.
"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path

FRAMES_PATH = Path(__file__).with_name("girl.json")
PER_SECOND = 8
_INDEX = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/"
_TYPED = "%/6?_{}=+;<>#"
_TYPED_COLOR = "#9be28c"

Run = tuple[str, str]  # color ("" for blanks) and the characters drawn in it


def load_frames() -> dict:
    return json.loads(FRAMES_PATH.read_text(encoding="utf-8"))


def _paint(color: str) -> tuple[str, bool]:
    """Light colors are solid blocks, dark ones keep their character."""
    rgb = [int(color[i:i + 2], 16) for i in (0, 2, 4)]
    if sum(rgb) <= 420:
        return f"#{color}", False
    return "#" + "".join(f"{math.floor(v * 0.86 + 0.5):02x}" for v in rgb), True


class Player:
    """Her, one step at a time, eight a second. Frames play forward and back, so the loop has no jump."""

    def __init__(self, frames: dict) -> None:
        self._columns, self._rows, self._poses = frames["columns"], frames["rows"], frames["poses"]
        self._paints = [_paint(color) for color in frames["palette"]]
        self._pose = "idle"
        self._tick = 0

    def step(self, pose: str) -> None:
        self._tick += 1
        self._pose = pose if pose in self._poses else "idle"

    def picture(self, columns: int, rows: int) -> list[list[Run]]:
        """This step's picture in the room there is: cut from below, and evenly from both sides."""
        frames = self._poses[self._pose]
        step = self._tick % (len(frames) * 2 - 2)
        glyphs, colors = frames[step if step < len(frames) else len(frames) * 2 - 2 - step]
        width = min(columns, self._columns)
        left = (self._columns - width) // 2
        lines = []
        for start in range(left, min(rows, self._rows) * self._columns + left, self._columns):
            runs: list[Run] = []
            for glyph, letter in zip(glyphs[start:start + width], colors[start:start + width]):
                color, solid = ("", False) if glyph == " " else self._paints[_INDEX.index(letter)]
                drawn = "█" if solid else glyph
                if runs and runs[-1][0] == color:
                    runs[-1] = (color, runs[-1][1] + drawn)
                else:
                    runs.append((color, drawn))
            lines.append(runs)
        if self._pose == "working" and lines:
            # What she types runs along the bottom.
            first = self._tick // 2
            typed = (" " if at % 9 == 0 else _TYPED[at * 7 % len(_TYPED)] for at in range(first, first + width))
            lines[-1] = [(_TYPED_COLOR, "".join(typed))]
        return lines


# Word starts, so Turkish endings still match. A match right after a negation does not count.
_CUES = {
    "happy": r"harika|mükemmel|süper|tebrik|başar(?:ılı|dı|dık|ıyla)|hepsi geçti|testler geçti|sorunsuz|bayıldım|awesome|great news|congrat|perfect|excellent|success|all (?:\S+ )?(?:tests )?pass|works now|cleanly|yay|🎉|✅",
    "sad": r"maalesef|ne yazık ki|üzgünüm|özür|başarısız|patladı|bozuldu|çöktü|olmadı|yapamad|hata verdi|unfortunately|sorry|apolog|failed|could(?:n't| not)|broke|crashed|my mistake",
    "surprised": r"ilginç|şaşırt|beklenmedik|beklemiyordum|meğer|tuhaf|garip|surpris|unexpected|turns out|strange|weird|interesting|wow|whoa",
    "angry": r"dikkat|sakın|tehlikeli|geri alınamaz|uyarı|warning|danger|do not|never run|irreversible|cannot be undone",
    "relaxed": r"merak etme|sorun değil|rahat ol|rica ederim|kolay gelsin|no worries|don't worry|no problem|you're welcome|take your time",
}
_CUES = {feeling: re.compile(rf"(?<![^\W\d_])(?:{words})", re.IGNORECASE) for feeling, words in _CUES.items()}
_NEGATED = re.compile(r"(?:^|\s)(?:no|not|nothing|never|without|zero|0|n't|hiç|hiçbir)\s+(?:[^\W\d_]+\s+)?$", re.IGNORECASE)
_NEGATED_AFTER = re.compile(r"[^\W\d_]*\s+(?:değil|yok|olmadı)(?![^\W\d_])", re.IGNORECASE)
_CODE = re.compile(r"```.*?(?:```|$)|`[^`\n]*`|https?://\S+", re.DOTALL)


def feeling_of(reply: str) -> str:
    """What a reply sounds like, from its words alone (Turkish and English)."""
    text = _CODE.sub(" ", reply).replace("’", "'").strip()
    scores: dict[str, int] = {}
    for feeling, cue in _CUES.items():
        for hit in cue.finditer(text):
            if _NEGATED.search(text[max(0, hit.start() - 24):hit.start()]) or _NEGATED_AFTER.match(text[hit.end():hit.end() + 30]):
                continue
            # The outcome comes first in a reply, so early words count for more.
            scores[feeling] = scores.get(feeling, 0) + (2 if hit.start() < 200 else 1)
    ranked = sorted(scores.items(), key=lambda item: -item[1])
    # One late word in a long reply, or a tie, is not a feeling.
    if not ranked or ranked[0][1] < 2 or (len(ranked) > 1 and ranked[0][1] == ranked[1][1]):
        return "neutral"
    return ranked[0][0]
