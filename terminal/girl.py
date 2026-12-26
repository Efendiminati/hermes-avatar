"""Plays the avatar's character frames.

`girl.json` holds every move of the avatar, drawn by hand out of characters, in two sizes. The same frames
and the same player are in https://github.com/Efendiminati/pane-pal, which also has the tool that
makes them (tools/draw_girl.py). `companion.mjs` is this player for the Hermes TUI.
"""

from __future__ import annotations

import json
import math
import random
import re
from pathlib import Path
from typing import Callable

FRAMES_PATH = Path(__file__).with_name("girl.json")
PER_SECOND = 8
GESTURES = ("wave", "nod", "shake", "bow", "cheer", "headpat")
FIDGETS = ("glance", "glance2", "tilt", "tilt2", "shift", "shift2", "stretch", "hands", "look_around", "look_around2")
TIRED = ("yawn", "doze")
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
    """Her, one step at a time, eight a second.

    A pose loops until another is wanted; short clips lead from one pose to the next, and when nothing
    goes on she glances around, stretches or checks her nails.
    """

    def __init__(self, frames: dict, rand: Callable[[], float] = random.random) -> None:
        self._sizes = frames["sizes"]
        self._clips = self._sizes["large"]["clips"]
        self._paints = [_paint(color) for color in frames["palette"]]
        self._lines: dict[tuple[str, int], list[Run]] = {}
        self._rand = rand
        self._pose = "idle"
        self._once: list[str] = []  # the clips to play before the pose goes on
        self._at = 0
        self._tick = 0
        self._wait = 0
        self._rest()

    def _rest(self) -> None:
        self._wait = math.floor((7 + self._rand() * 8) * PER_SECOND + 0.5)

    def _begin(self, names: list[str]) -> None:
        self._once = [name for name in names if name in self._clips]
        self._at = 0

    def play(self, name: str) -> None:
        self._begin([name])

    def step(self, wanted: str) -> None:
        self._tick += 1
        pose = wanted if wanted in self._clips else "idle"
        if pose != self._pose:
            straight = f"{self._pose}>{pose}"
            self._begin([straight] if straight in self._clips else [f"{self._pose}>idle", f"idle>{pose}"])
            self._pose = pose
            self._rest()
            return
        self._at += 1
        if self._once:
            if self._at >= len(self._clips[self._once[0]]):
                self._begin(self._once[1:])
            return
        if self._pose not in ("idle", "tired"):
            return
        self._wait -= 1
        if self._wait > 0:
            return
        moves = FIDGETS if self._pose == "idle" else TIRED
        self._begin([moves[int(self._rand() * len(moves))]])
        self._rest()

    def now(self) -> tuple[str, int]:
        """The clip and the frame of this step."""
        if self._once:
            return self._once[0], self._at
        count = len(self._clips[self._pose])  # forward and back, so the loop has no jump
        step = self._at % (count * 2 - 2)
        return self._pose, step if step < count else count * 2 - 2 - step

    def _line(self, size: str, number: int) -> list[Run]:
        """One row as runs of a color, the full width of the picture."""
        if (size, number) not in self._lines:
            glyphs, colors = self._sizes[size]["lines"][number].split("\t")
            runs: list[Run] = []
            for glyph, letter in zip(glyphs, colors):
                color, solid = ("", False) if glyph == " " else self._paints[_INDEX.index(letter)]
                drawn = "█" if solid else glyph
                if runs and runs[-1][0] == color:
                    runs[-1] = (color, runs[-1][1] + drawn)
                else:
                    runs.append((color, drawn))
            self._lines[size, number] = [*runs, ("", " " * (self._sizes[size]["columns"] - len(glyphs)))]
        return self._lines[size, number]

    def picture(self, size: str, rows: int) -> list[list[Run]]:
        """This step's picture, cut from below when there are fewer rows."""
        clip, frame = self.now()
        lines = [self._line(size, number) for number in self._sizes[size]["clips"][clip][frame][:rows]]
        if clip == "working" and lines:
            # What she types runs along the bottom.
            first = self._tick // 2
            typed = (" " if at % 9 == 0 else _TYPED[at * 7 % len(_TYPED)] for at in range(first, first + self._sizes[size]["columns"]))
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
