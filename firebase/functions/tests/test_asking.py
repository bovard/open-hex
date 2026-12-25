"""Bots that ask for their game over and over: the limit on it, and what they
and their pages are told (services/asking.py, js/bot.js).

Needs Flask (firebase/functions/requirements.txt); skipped without it. Run
from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import contextlib
import json
import random
import re
import subprocess
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from tests.test_bots_api import _DocRef, _FakeDb, flask, nobody_counted
from tests.test_site_scripts import NODE, PUBLIC
from tests.test_stream import StreamCase

GAME = {"mode": "1v1", "status": "active", "turnNumber": 3}


@unittest.skipIf(flask is None, "Flask is not installed")
class AskingCase(StreamCase):
    """A bot in a game, on a server with a stream, a minute into the limit."""

    def setUp(self):
        super().setUp()
        self.asking, self.db, self.seconds = self.main.asking, _FakeDb(), 0.0
        self.start = self.asking.LIMITED_FROM + timedelta(minutes=1)
        for patcher in (
            mock.patch.object(self.main, "_get_db", return_value=self.db),
            mock.patch.object(self.main, "load_state", lambda *a: ("{}", 7)),
            mock.patch.object(self.main, "event_docs", lambda *a, **k: []),
            mock.patch.multiple(self.main, filter_state_for_player=lambda s, c: s, strip_static_board=lambda s: None,
                                convert_state_field_names=lambda s: None),
            mock.patch.object(self.main, "process_action", lambda *a, **k: {"success": self.accepted, "events": []}),
            mock.patch.object(self.asking, "_now", lambda: self.start + timedelta(seconds=self.seconds)),
            mock.patch.object(self.asking, "time", mock.Mock(monotonic=lambda: self.seconds)),
            mock.patch.object(self.main.sending, "time", mock.Mock(monotonic=lambda: self.seconds)),
            mock.patch.object(self.main, "time", mock.Mock(monotonic=lambda: self.seconds)),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.accepted = True
        self.main._known_keys.clear()
        self.asking._asks.clear()
        nobody_counted(self.main)
        self.requests.post.return_value.json.return_value = {"idToken": "signed.in", "expiresIn": "3600"}
        self.client = self.main.app.test_client()
        self.bots = [self.register("first"), self.register("second")]
        self.db.data["games"] = {"g": {**GAME, "playerBotIds": [b for b, _ in self.bots], "players": [
            {"botId": b, "name": b, "color": c, "seat": i} for i, ((b, _), c) in enumerate(zip(self.bots, ("red", "blue")))]}}

    def register(self, name):
        body = self.client.post("/api/bots", json={"name": name, "mode": "1v1"}).get_json()
        return body["bot"]["id"], body["api_key"]

    def call(self, method, path, bot=0, **kwargs):
        return self.client.open(f"/api{path}", method=method, headers={"Authorization": f"Bearer {self.bots[bot][1]}"},
                                **kwargs)

    def look(self, bot=0, path="/games/g/state"):
        return self.call("GET", path, bot).status_code

    def move(self, bot=0):
        r = self.call("POST", "/games/g/actions", bot, json={"action": {"type": "endTurn"}})
        self.assertEqual(r.status_code, 200)

    def looks_left(self, bot=0):
        return next(n for n in range(100) if self.look(bot) == 429)


class TheLimit(AskingCase):
    def test_so_many_looks_are_saved_up_and_then_the_answer_says_when_to_come_back(self):
        self.assertEqual(self.looks_left(), 40)
        self.seconds += 2
        r = self.call("GET", "/games/g/state")
        self.assertEqual((r.status_code, r.headers["Retry-After"]), (429, "13"))
        self.assertIn("https://openhex.io/guide#move-from-polling", r.get_json()["detail"])
        self.seconds += 13
        self.assertEqual(self.looks_left(), 3)

    def test_a_bot_that_starts_over_when_refused_still_gets_to_its_move(self):
        self.looks_left()
        for _ in range(16):   # seconds, of the 60 it has
            self.seconds += 1
            if all(self.look(path=f"/games/g/{what}") == 200 for what in ("state", "events", "state")):
                return
        self.fail("never three answers in a row")

    def test_every_request_that_only_asks_counts(self):
        for path in ["/games/g/state", "/games/g/events", "/games/g", "/bots/me", "/queue/status"] * 8:
            self.assertEqual(self.look(path=path), 200)
        self.assertEqual(self.look(path="/games/g/events"), 429)

    def test_a_move_gives_three_more_and_a_refused_one_none(self):
        self.looks_left()
        self.move()
        self.assertEqual(self.looks_left(), 3)
        self.accepted = False
        self.move()
        self.assertEqual(self.looks_left(), 0)

    def test_no_more_are_saved_than_the_most(self):
        self.look()
        self.seconds += 3600
        self.assertEqual(self.looks_left(), 40)
        self.seconds += 3600
        self.move()
        self.assertEqual(self.looks_left(), 40)

    def test_a_bot_that_looks_twice_a_move_never_meets_it(self):
        for _ in range(300):   # with no time between its moves
            self.assertEqual((self.look(), self.look(path="/games/g/events")), (200, 200))
            self.move()

    def test_nor_when_its_moves_and_looks_reach_different_servers(self):
        chance = random.Random(1)
        for game in range(20):
            servers = [{} for _ in range(2 + game % 3)]
            for _ in range(400):
                for what in ("look", "look", "move"):
                    with mock.patch.object(self.asking, "_asks", chance.choice(servers)):
                        if what == "move":
                            self.asking.moved("b")
                        else:
                            self.assertEqual(self.asking.ask("b"), 0)
                self.seconds += .2

    def test_the_example_clients_asking_in_the_streams_place_never_meets_it(self):
        import stream
        self.looks_left()
        self.seconds += 3 * stream.ASK_SECONDS
        for _ in range(200):
            self.seconds += stream.ASK_SECONDS
            self.assertEqual(self.look(), 200)

    def test_what_is_not_asking_is_never_refused(self):
        self.looks_left()
        self.move()
        self.looks_left()
        self.assertEqual(self.call("POST", "/stream").status_code, 200)
        self.assertEqual(self.call("POST", "/queue/leave", json={"mode": "1v1"}).status_code, 200)
        self.assertEqual(self.client.get(f"/api/bots/{self.bots[0][0]}").status_code, 200)   # no key: not a bot asking

    def test_each_bot_has_its_own(self):
        self.looks_left(0)
        self.assertEqual(self.looks_left(1), 40)

    def test_nothing_is_limited_before_the_day(self):
        self.start = self.asking.LIMITED_FROM - timedelta(minutes=1)
        for _ in range(100):
            self.assertEqual(self.look(), 200)
        self.seconds += 60   # and all of them are saved up when it comes
        self.assertEqual(self.looks_left(), 40)

    def test_nor_on_a_server_without_a_stream(self):
        with mock.patch.object(self.stream, "_database_url", lambda: None):
            for _ in range(100):
                self.assertEqual(self.look(), 200)


class TheNotice(AskingCase):
    def notices(self):
        """What the three answers that carry it say."""
        self.db.data["queue"] = {}
        self.db.data["games"]["g"]["status"] = "completed"   # so that the bot may queue
        return [r.get_json().get("notice") for r in (self.call("GET", "/games/g/state"), self.call("GET", "/games/g/events"),
                                                     self.call("POST", "/queue/join", json={"mode": "1v1"}))]

    def test_a_bot_that_only_asks_is_told_when_and_where_to_read_how(self):
        self.start = self.asking.LIMITED_FROM - timedelta(days=1)
        for notice in self.notices():
            self.assertIn("will be limited from 2026-12-27 06:00 UTC", notice)
            self.assertIn("https://openhex.io/guide#move-from-polling", notice)
        self.start += timedelta(days=1)
        self.assertIn("are limited: 3 requests for each move", self.notices()[0])

    def test_a_bot_that_listens_is_not(self):
        self.call("POST", "/stream")
        self.assertEqual(self.notices(), [None] * 3)
        self.seconds += 3 * 3600   # it stopped listening
        self.assertNotIn(None, self.notices())

    def test_nor_any_bot_of_a_server_without_a_stream(self):
        with mock.patch.object(self.stream, "_database_url", lambda: None):
            self.assertEqual(self.notices(), [None] * 3)

    def test_listening_is_noted_with_the_key_and_on_the_bot(self):
        bot_id, key = self.bots[0]
        noted = lambda: (self.db.data["bots"][bot_id].get("listenedAt"), self.db.data["apiKeys"][key].get("listenedAt"))  # noqa: E731
        self.assertEqual(noted(), (None, None))
        self.call("POST", "/stream")
        first = self.start.isoformat()
        self.assertEqual(noted(), (first, first))
        self.seconds += 60   # a connection that breaks is opened again: not worth a write each time
        self.call("POST", "/stream")
        self.assertEqual(noted(), (first, first))
        self.seconds += 3600
        self.call("POST", "/stream")
        self.assertGreater(noted()[0], first)

    def test_a_note_that_cannot_be_written_does_not_keep_a_bot_from_its_stream(self):
        with mock.patch.object(_DocRef, "update", side_effect=RuntimeError("busy")), contextlib.redirect_stdout(None):
            self.assertEqual(self.call("POST", "/stream").status_code, 200)
        self.call("POST", "/stream")   # and the next sign-in is noted
        self.assertIn("listenedAt", self.db.data["bots"][self.bots[0][0]])


@unittest.skipIf(NODE is None, "Node.js is not installed")
class TheBotsPage(unittest.TestCase):
    def test_it_says_which_bots_poll(self):
        source = "\n".join(re.findall(r"^const (?:LISTENERS_NOTED|polls) = .*$", (PUBLIC / "js/bot.js").read_text(), re.M))
        now = datetime(2027, 1, 20, tzinfo=timezone.utc)
        ago = lambda **t: (now - timedelta(**t)).isoformat()  # noqa: E731
        bots = {"asks": {"last": ago(hours=1)}, "listens": {"last": ago(hours=1), "listened": ago(minutes=90)},
                "went back": {"last": ago(hours=1), "listened": ago(hours=30)},
                "listened, then stopped": {"last": ago(hours=50), "listened": ago(hours=50, minutes=40)},
                "gone": {"last": ago(days=8)}, "new": {}}
        self.assertEqual(self.polls(source, bots, now), ["asks", "went back"])
        # Who listened before that was noted can't be told: nobody is named for a game from then
        now = datetime(2026, 12, 25, 8, tzinfo=timezone.utc)
        self.assertEqual(self.polls(source, {"before": {"last": "2026-12-25T05:59:00+00:00"},
                                             "since": {"last": "2026-12-25T06:01:00+00:00"}}, now), ["since"])

    def polls(self, source, bots, now):
        script = ("const when = (ts) => new Date(ts); Date.now = () => Date.parse(process.argv[2]);" + source +
                  "\nconst b = JSON.parse(process.argv[1]);"
                  "console.log(JSON.stringify(Object.keys(b).filter((k) => polls(b[k]))));")
        out = subprocess.run([NODE, "-e", script, json.dumps(bots), now.isoformat()],
                             capture_output=True, text=True, timeout=30)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)


if __name__ == "__main__":
    unittest.main()
