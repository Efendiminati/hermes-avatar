"""The terminal companion: its player, the moods it reads from replies, and what the hooks make it do."""

import importlib.util
import json
import shutil
import subprocess
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("avatar_terminal", ROOT / "terminal" / "__init__.py", submodule_search_locations=[str(ROOT / "terminal")])
sys.modules["avatar_terminal"] = importlib.util.module_from_spec(_spec)
from avatar_terminal import companion as companion_module, girl  # noqa: E402

FRAMES = girl.load_frames()
SCRIPT = ["idle"] * 200 + ["thinking"] * 20 + ["working"] * 30 + ["sad"] * 12 + ["speaking"] * 30 + ["sleep"] * 60 + ["tired"] * 5 + ["idle"] * 9
SAME_PLAY = """
import { readFileSync } from 'node:fs'
const { createPlayer } = await import(process.argv[1])
const { frames, script } = JSON.parse(readFileSync(0, 'utf8'))
const her = createPlayer(JSON.parse(readFileSync(frames, 'utf8')))
console.log(JSON.stringify(script.map(pose => { her.step(pose); return her.picture(40, 12) })))
"""


class PlayerTest(unittest.TestCase):
    def test_every_picture_is_whole(self):
        self.assertEqual(set(FRAMES["poses"]), {"idle", "thinking", "working", "speaking", "happy", "sad", "sleep"})
        her = girl.Player(FRAMES)
        for pose, frames in FRAMES["poses"].items():
            for _ in range(len(frames) * 2):
                her.step(pose)
                for columns, rows in ((46, 26), (31, 9)):
                    picture = her.picture(columns, rows)
                    self.assertEqual(len(picture), rows)
                    self.assertEqual({sum(len(text) for _, text in line) for line in picture}, {columns})

    def test_loops_forward_and_back(self):
        her, count, seen = girl.Player(FRAMES), len(FRAMES["poses"]["happy"]), []
        for _ in range(count * 2 - 2):
            her.step("happy")
            seen.append(json.dumps(her.picture(46, 26)))
        self.assertEqual(seen[:count - 2], seen[count - 1:-1][::-1])
        her.step("surprised")
        self.assertEqual(her._pose, "idle")

    @unittest.skipUnless(shutil.which("node"), "needs node")
    def test_the_tui_plays_the_same(self):
        ran = subprocess.run(
            [shutil.which("node"), "--input-type=module", "-e", SAME_PLAY, (ROOT / "terminal" / "companion.mjs").as_uri()],
            input=json.dumps({"frames": str(girl.FRAMES_PATH), "script": SCRIPT}), capture_output=True, text=True, encoding="utf-8", timeout=30, check=True)
        her, mine = girl.Player(FRAMES), []
        for pose in SCRIPT:
            her.step(pose)
            mine.append(her.picture(40, 12))
        self.assertEqual(json.loads(ran.stdout), json.loads(json.dumps(mine)))


class FeelingTest(unittest.TestCase):
    def test_reads_replies(self):
        for reply, feeling in {
            "Harika, testler geçti!": "happy", "All 12 tests pass.": "happy", "Maalesef derleme patladı.": "sad", "Sorry, that failed.": "sad",
            "İlginç, dosya zaten vardı.": "surprised", "Dikkat: bu geri alınamaz.": "angry", "Rica ederim!": "relaxed",
            "The file has 12 lines.": "neutral", "No warnings.": "neutral", "Tehlikeli değil.": "neutral", "Run `sorry failed`.": "neutral",
        }.items():
            self.assertEqual(girl.feeling_of(reply), feeling, reply)


class CompanionTest(unittest.TestCase):
    def setUp(self):
        import tempfile

        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for name in ("SAVED_PATH", "STATE_PATH"):
            patch = mock.patch.object(companion_module, name, Path(folder.name) / f"{name}.json")
            patch.start()
            self.addCleanup(patch.stop)
        patch = mock.patch.object(companion_module.Companion, "_install_widget")
        patch.start()
        self.addCleanup(patch.stop)
        self.her = companion_module.Companion()

    def pose(self, later=0.0):
        return companion_module.pose_of(self.her.state, time.time() + later)

    def test_off_until_asked_and_remembered(self):
        self.assertFalse(companion_module.is_on())
        self.assertFalse(companion_module.STATE_PATH.exists())
        self.her.command("on")
        self.assertTrue(companion_module.is_on())
        self.her.command("")
        self.assertFalse(companion_module.is_on())
        self.assertEqual(self.her.command("wave"), companion_module.USAGE)

    def test_follows_a_turn(self):
        self.her.command("on")
        self.her.on_turn(session_id="s", platform="cli")
        self.assertEqual(self.pose(), "thinking")
        self.her.on_tool(tool_name="read_file", session_id="s")
        self.assertEqual(self.pose(), "thinking")
        self.her.on_tool(tool_name="terminal", session_id="s")
        self.assertEqual(self.pose(), "working")
        self.her.on_tool_done(session_id="s", status="error")
        self.assertEqual((self.pose(), self.pose(3)), ("sad", "thinking"))
        self.her.on_reply(session_id="s", assistant_response="All tests pass.")
        self.her.on_turn_end(session_id="s")
        self.assertEqual((self.pose(), self.pose(30), self.pose(400)), ("happy", "idle", "sleep"))
        self.assertEqual(json.loads(companion_module.STATE_PATH.read_text(encoding="utf-8")), self.her.state)

    def test_other_chats_are_not_hers(self):
        self.her.command("on")
        self.her.on_turn(session_id="d", platform="discord")
        self.her.on_tool(tool_name="terminal", session_id="d")
        self.her.on_turn(session_id="sub", platform="cli", parent_session_id="s")
        self.assertEqual(self.pose(), "idle")

    def test_does_what_avatar_react_asks(self):
        self.her.command("on")
        self.her.react({"expression": "happy", "duration_ms": 1000, "animation": "bow"})
        self.assertEqual((self.pose(), self.pose(2)), ("happy", "idle"))
        self.her.react({"expression": "surprised", "duration_ms": 1000})
        self.assertEqual(self.pose(), "idle")
        self.her.react({"expression": "neutral", "duration_ms": 1000, "action": "sleep"})
        self.assertEqual(self.pose(), "sleep")

    def test_the_classic_cli_hears_and_draws(self):
        cli, app = mock.Mock(spec=[]), mock.Mock()
        app.output.get_size.return_value = mock.Mock(columns=120, rows=40)
        stage = companion_module.Stage(cli, app)
        stage._opened -= 1
        self.her.command("on")
        self.her.on_turn(session_id="s", platform="cli")
        stage._picture = stage._next()
        self.assertEqual((stage._state, stage._height()), (self.her.state, 26))
        self.assertIn("█", "".join(text for _, text in stage._fragments()))
        cli = mock.Mock(spec=["_clarify_state"])
        stage._cli = cli
        self.assertEqual(stage._height(), 0)

    def test_leaves_room_for_the_chat(self):
        stage = companion_module.Stage(None, None)
        stage._player = girl.Player(FRAMES)
        self.assertEqual([len(stage.fit(120, rows)) for rows in (18, 26, 40, 60)], [0, 12, 26, 26])
        self.assertEqual(stage.fit(30, 60), [])


if __name__ == "__main__":
    unittest.main()
