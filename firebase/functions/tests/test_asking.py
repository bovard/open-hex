"""Bots that ask for their game over and over: the limit on it, and what they
and their pages are told (services/asking.py, js/bot.js).

Needs Flask (firebase/functions/requirements.txt); skipped without it. Run
from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import contextlib
import json
import re
import subprocess
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

from tests.test_bots_api import _DocRef, _FakeDb, _import_main, flask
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
            mock.patch.object(self.main, "time", mock.Mock(monotonic=lambda: self.seconds)),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.accepted = True
        self.main._known_keys.clear()
        self.asking._asks.clear()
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
        self.assertEqual(self.looks_left(), 20)
        self.seconds += 2
        r = self.call("GET", "/games/g/state")
        self.assertEqual((r.status_code, r.headers["Retry-After"]), (429, "3"))
        self.assertIn("https://openhex.io/guide#move-from-polling", r.get_json()["detail"])
        self.seconds += 3
        self.assertEqual(self.look(), 200)
        self.assertEqual(self.look(), 429)

    def test_every_request_that_only_asks_counts(self):
        for path in ["/games/g/state", "/games/g/events", "/games/g", "/bots/me", "/queue/status"] * 4:
            self.assertEqual(self.look(path=path), 200)
        self.assertEqual(self.look(path="/games/g/events"), 429)

    def test_a_move_gives_two_more_and_a_refused_one_none(self):
        self.looks_left()
        self.move()
        self.assertEqual(self.looks_left(), 2)
        self.accepted = False
        self.move()
        self.assertEqual(self.looks_left(), 0)

    def test_no_more_are_saved_than_the_most(self):
        self.look()
        self.seconds += 3600
        self.assertEqual(self.looks_left(), 20)
        self.seconds += 3600
        self.move()
        self.assertEqual(self.looks_left(), 20)

    def test_a_bot_that_looks_twice_a_move_never_meets_it(self):
        for _ in range(300):   # with no time between its moves
            self.assertEqual((self.look(), self.look(path="/games/g/events")), (200, 200))
            self.move()

    def test_the_example_clients_asking_in_the_streams_place_never_meets_it(self):
        import stream
        self.looks_left()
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
        self.assertEqual(self.looks_left(1), 20)

    def test_nothing_is_limited_before_the_day(self):
        self.start = self.asking.LIMITED_FROM - timedelta(minutes=1)
        for _ in range(100):
            self.assertEqual(self.look(), 200)
        self.seconds += 60   # and all of them are saved up when it comes
        self.assertEqual(self.looks_left(), 20)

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
        self.assertIn("are limited: 2 requests for each move", self.notices()[0])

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


@unittest.skipIf(NODE is None, "Node.js is not installed")
class TheBotsPage(unittest.TestCase):
    def test_it_says_which_bots_poll(self):
        source = re.search(r"^const polls = .*$", (PUBLIC / "js/bot.js").read_text(), re.M)[0]
        ago = lambda **t: (datetime.now(timezone.utc) - timedelta(**t)).isoformat()  # noqa: E731
        bots = {"asks": {"last": ago(hours=1)}, "listens": {"last": ago(hours=1), "listened": ago(minutes=90)},
                "went back": {"last": ago(hours=1), "listened": ago(hours=30)},
                "listened, then stopped": {"last": ago(hours=50), "listened": ago(hours=50, minutes=40)},
                "gone": {"last": ago(days=8)}, "new": {}}
        script = ("const when = (ts) => new Date(ts); " + source + " const b = JSON.parse(process.argv[1]);"
                  "console.log(JSON.stringify(Object.keys(b).filter((k) => polls(b[k]))));")
        out = subprocess.run([NODE, "-e", script, json.dumps(bots)], capture_output=True, text=True, timeout=30)
        self.assertEqual(json.loads(out.stdout), ["asks", "went back"], out.stderr)


if __name__ == "__main__":
    unittest.main()
