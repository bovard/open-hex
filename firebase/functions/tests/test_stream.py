"""The event stream: what each seat is sent (services/bot_stream.py), and the
example client that follows it (bots/stream.py), against a small local server.

The server's half needs Flask (firebase/functions/requirements.txt); skipped
without it. Run from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import contextlib
import io
import itertools
import json
import sys
import threading
import types
import unittest
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from openhex import PlayerColor
from tests import test_leaving, test_saved_moves
from tests.test_bots_api import _FakeDb, _import_main, flask, nobody_counted
from tests.test_trading import main_phase

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "bots"))
import stream  # noqa: E402

try:
    import daemon  # noqa: E402
except ImportError:   # it needs `requests`
    daemon = None

RED, BLUE, WHITE = ({"botId": b, "name": b.upper(), "color": c, "seat": i}
                    for i, (b, c) in enumerate((("a", "red"), ("b", "blue"), ("c", "white"))))
FORMATS = {"a": "coordinates", "b": "indices", "c": "coordinates"}


def event(seq, **fields):
    return {"seq": seq, "eventJson": json.dumps(fields), "actionJson": None, "createdAt": "now"}


@unittest.skipIf(flask is None, "Flask is not installed")
class StreamCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.main = _import_main()
        cls.stream = cls.main.bot_stream
        cls.gm = cls.main.replay_json.__globals__

    def setUp(self):
        """The stream on, `self.sent` what the database was given, in order."""
        self.sent = []
        self.database = mock.MagicMock()
        self.database.patch.side_effect = lambda url, json, timeout: self.sent.append(json) or mock.MagicMock()
        self.auth = mock.MagicMock()
        self.auth.create_custom_token.side_effect = lambda bot_id: f"custom-{bot_id}".encode()
        self.requests = mock.MagicMock()
        self.requests.ConnectionError = type("ConnectionError", (OSError,), {})
        self.requests.Timeout = type("Timeout", (self.requests.ConnectionError,), {})
        patcher = mock.patch.multiple(self.stream, _database_url=lambda: "https://streams.example",
                                      _session=lambda: self.database, auth=self.auth, requests=self.requests)
        patcher.start()
        self.addCleanup(patcher.stop)

    def send(self, events=(), to_act=(), just_left=None, **game):
        game = {"mode": "3p", "status": "active", "players": [RED, BLUE, WHITE], "turnNumber": 4,
                "currentPlayerColor": "red", "actionDeadline": "soon",
                "nextEventSeq": events[-1]["seq"] + 1 if events else 0, **game}
        self.stream.send("g", game, FORMATS, list(events), list(to_act), just_left)
        return self.sent[-1] if self.sent else None


class WhatEachSeatIsSent(StreamCase):
    def test_a_new_game_takes_the_place_of_the_last_one(self):
        sent = self.send(to_act=["red"])
        self.assertEqual(set(sent), {"a", "b", "c"})   # everything under each bot
        update = json.loads(sent["a"]["g"]["start"])
        self.assertEqual((update["game_id"], update["seq"], update["events"], update["mode"]),
                         ("g", -1, [], "3p"))
        self.assertEqual(update["players"], [RED, BLUE, WHITE])
        self.assertEqual([json.loads(sent[b]["g"]["start"])["your_move"] for b in "abc"],
                         [True, False, False])

    def test_a_move_adds_one_update_to_each_seat(self):
        sent = self.send([event(8, type="diceRolled", player="red"),
                          event(9, type="resourcesProduced", production={})], to_act=["red"])
        self.assertEqual(set(sent), {"a/g/00009", "b/g/00009", "c/g/00009"})
        update = json.loads(sent["c/g/00009"])
        self.assertEqual(update["events"], [{"seq": 8, "event": {"type": "diceRolled", "player": "red"}},
                                            {"seq": 9, "event": {"type": "resourcesProduced", "production": {}}}])
        self.assertEqual({k: update[k] for k in ("status", "seq", "your_color", "your_move",
                                                 "current_player_color", "turn_number", "action_deadline", "winner")},
                         {"status": "active", "seq": 9, "your_color": "white", "your_move": False,
                          "current_player_color": "red", "turn_number": 4, "action_deadline": "soon", "winner": None})

    def test_hidden_cards_go_to_the_seats_that_may_see_them(self):
        sent = self.send([event(0, type="resourceStolen", player="red", target="blue", resource="ore"),
                          event(1, type="devCardBought", player="red", card="knight")])
        seen = {b: [e["event"] for e in json.loads(sent[f"{b}/g/00001"])["events"]] for b in "abc"}
        self.assertEqual({b: ("resource" in s, "card" in c) for b, (s, c) in seen.items()},
                         {"a": (True, True), "b": (True, False), "c": (False, False)})

    def test_each_bot_gets_its_own_coordinates(self):
        corner = {"x": 0, "y": 0, "z": 1}
        sent = self.send([event(0, type="robberMoved", player="red", location={"x": 0, "y": 0, "z": 0}),
                          event(1, type="cityBuilt", player="red", vertex=corner)])
        moved, built = (e["event"] for e in json.loads(sent["a/g/00001"])["events"])
        self.assertEqual((moved["hex"], built["vertex"]), ({"x": 0, "y": 0, "z": 0}, corner))
        moved, built = (e["event"] for e in json.loads(sent["b/g/00001"])["events"])
        self.assertTrue(isinstance(moved["hex"], int) and isinstance(built["vertex"], int), (moved, built))

    def test_everyone_who_owes_a_discard_is_told(self):
        sent = self.send([event(0, type="diceRolled", player="red")], to_act=["blue", "white"])
        self.assertEqual([json.loads(sent[f"{b}/g/00000"])["your_move"] for b in "abc"], [False, True, True])

    def test_a_seat_that_leaves_is_told_once(self):
        sent = self.send([event(5, type="playerLeft", player="red")], to_act=["blue"],
                         just_left="a", leftBotIds=["a"])
        self.assertEqual([json.loads(sent[f"{b}/g/00005"])["status"] for b in "abc"], ["left", "active", "active"])
        sent = self.send([event(6, type="diceRolled", player="blue")], to_act=["blue"], leftBotIds=["a"])
        self.assertEqual(set(sent), {"b/g/00006", "c/g/00006"})

    def test_a_game_from_before_the_stream_is_not_sent(self):
        self.stream.send("g", {}, None, [], [])
        self.assertEqual(self.sent, [])

    def test_a_database_that_fails_does_not_fail_the_move_nor_hold_it_up(self):
        down, slow = self.requests.ConnectionError("closed"), self.requests.Timeout("no answer")
        refused = mock.MagicMock()
        refused.raise_for_status.side_effect = OSError("503")
        for answers, tries, said in (([slow], 1, "no answer"), ([refused], 1, "503"), ([down, down], 2, "closed"),
                                     ([down, mock.MagicMock()], 2, "")):   # an idle connection it had closed
            with self.subTest(said=said, tries=tries), contextlib.redirect_stdout(io.StringIO()) as out:
                self.database.patch = mock.MagicMock(side_effect=answers)
                self.send([event(0, type="diceRolled", player="red")])
                self.assertEqual(self.database.patch.call_count, tries)
                self.assertIn(said, out.getvalue())
                self.assertEqual(bool(said), bool(out.getvalue()))
        self.assertEqual(self.database.patch.call_args.args, ("https://streams.example/bot-streams.json?print=silent",))


class WhenItIsSent(StreamCase):
    """Game creation, moves and time-outs all send."""
    make = test_saved_moves.SavedMovesTest.first_move

    def test_a_move_is_sent_once_it_has_committed(self):
        committed = []

        class Db(test_saved_moves._Db):
            def set(self, ref, data):
                super().set(ref, data)
                committed.append(ref.path)
            update = set

        self.database.patch.side_effect = \
            lambda url, json, timeout: self.sent.append((json, len(committed))) or mock.MagicMock()
        private = {"seed": 1, "engineSeed": "s", "coordinateFormats": FORMATS}
        real = Db.__init__

        def init(db, docs):
            docs["games/g/private/state"].update(private)
            real(db, docs)
        with mock.patch.object(Db, "__init__", init):
            wrote, r = self.make(db_class=Db, privateEvents=True)
        (sent, before), = self.sent
        self.assertEqual(before, len(committed))
        self.assertEqual(set(sent), {"a/g/00007", "b/g/00007"})
        self.assertEqual([json.loads(sent[f"{b}/g/00007"])["your_move"] for b in "ab"], [True, False])
        self.assertEqual(json.loads(sent["a/g/00007"])["events"][0]["event"], r["events"][0]["event"])
        self.assertEqual(wrote["games/g/private/state"]["coordinateFormats"], FORMATS)   # kept for the next move

    def test_a_refused_move_is_not_sent(self):
        docs = {"games/g": {"status": "completed", "actionCount": 0, "players": [RED, BLUE]},
                "games/g/private/state": {"coordinateFormats": FORMATS}}
        with mock.patch.dict(self.gm, _get_db=lambda: test_saved_moves._Db(docs)):
            self.assertFalse(self.gm["process_action"]("g", "a", {"type": "rollDice"})["success"])
        self.assertEqual(self.sent, [])

    def test_a_created_game_is_sent_to_its_bots(self):
        db = mock.MagicMock()
        db.collection.return_value.document.return_value.get.return_value = mock.Mock(
            exists=True, to_dict=lambda: {"name": "x", "coordinateFormat": "indices"})
        with mock.patch.dict(self.gm, _get_db=lambda: db):
            game_id = self.gm["create_game"]("1v1", ["a", "b"], seed=3)
        sent, = self.sent
        starts = {b: json.loads(sent[b][game_id]["start"]) for b in "ab"}
        self.assertEqual(sorted(u["your_move"] for u in starts.values()), [False, True])
        private = db.batch.return_value.set.call_args_list[1].args[1]
        self.assertEqual(private["coordinateFormats"], {"a": "indices", "b": "indices"})

    def test_a_game_aborted_for_its_time_outs_says_so(self):
        strike = test_leaving.StrikeOut()
        strike.gm = test_leaving._import_game_manager()
        counted = []   # whether the result was counted before the stream was told
        with mock.patch.object(strike.gm.bot_stream, "send",
                               side_effect=lambda *a: counted.append(strike.records.called)) as send:
            strike.check_timeouts(main_phase(colors=(PlayerColor.RED, PlayerColor.BLUE)), {"bot-red": 2})
        self.assertEqual(counted, [True])
        (game_id, game, _, events, to_act), = [c.args for c in send.call_args_list]
        self.assertEqual((game_id, game["status"], game["winnerBotId"], events, to_act),
                         ("g", "aborted", "bot-blue", [], []))
        sent = self.send(status="aborted", winnerBotId="b", nextEventSeq=12)
        update = json.loads(sent["a/g/end"])
        self.assertEqual((update["status"], update["seq"], update["your_move"], update["winner"]),
                         ("aborted", 11, False, BLUE))


class SigningIn(StreamCase):
    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(self.main, "_get_db", return_value=_FakeDb())
        patcher.start()
        self.addCleanup(patcher.stop)
        self.main._known_keys.clear()
        nobody_counted(self.main)
        self.client = self.main.app.test_client()
        body = self.client.post("/api/bots", json={"name": "listener", "mode": "1v1"}).get_json()
        self.bot_id, self.key = body["bot"]["id"], body["api_key"]

    def open(self, key=None):
        return self.client.post("/api/stream", headers={"Authorization": f"Bearer {key or self.key}"})

    def test_a_key_opens_its_own_bots_stream(self):
        self.requests.post.return_value.json.return_value = {"idToken": "signed.in", "expiresIn": "3600"}
        r = self.open()
        self.assertEqual(r.get_json(), {
            "url": f"https://streams.example/bot-streams/{self.bot_id}.json?auth=signed.in", "expires_in": 3600})
        self.assertEqual(self.requests.post.call_args.kwargs["json"]["token"], f"custom-{self.bot_id}")

    def test_an_unknown_key_opens_none(self):
        self.assertEqual(self.open("nope").status_code, 401)
        self.auth.create_custom_token.assert_not_called()

    def test_a_server_without_the_database_says_so(self):
        with mock.patch.object(self.stream, "_database_url", lambda: None):
            self.assertEqual(self.open().status_code, 501)
            self.send([event(0, type="diceRolled", player="red")])
        self.assertEqual(self.sent, [])


# ---------------------------------------------------------------------------
# The example client
# ---------------------------------------------------------------------------

def update(seq, *seqs, game="g", status="active", your_move=False):
    return {"game_id": game, "status": status, "seq": seq, "your_move": your_move,
            "action_deadline": None, "events": [{"seq": n, "event": {"type": f"e{n}"}} for n in seqs]}


def put(path, data):
    return "put", json.dumps({"path": path, "data": data})


def patch(**updates):
    return "patch", json.dumps({"path": "/", "data": {f"g/{k}": json.dumps(u) for k, u in updates.items()}})


class Clock:
    """Time that passes only while the client sleeps."""
    def __init__(self):
        self.now, self.slept = 0.0, []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        if seconds:
            self.slept.append(seconds)
        self.now += seconds
        if len(self.slept) > 500:
            raise AssertionError("the client waits for ever and says nothing")


class FollowingTheStream(unittest.TestCase):
    def follow(self, *connections, record=(), n=1, sign_in=200, seconds=0, api=None):
        """The first n updates the client gives, each connection sending its messages and ending, `seconds` later.
        `record` is the events the API has, `api` the bot's game as it answers for it, None in no game."""
        self.asked, self.clock, left = [], Clock(), iter(connections)
        api = {"id": "g", "me": "red", "current_player_color": "blue", "status": "active", "state": {}, **api} if api is not None else None

        class Handler(BaseHTTPRequestHandler):
            def answer(handler, status, body=b"{}"):
                handler.send_response(status)
                handler.end_headers()
                handler.wfile.write(body)

            def do_POST(handler):
                self.asked.append(handler.path)
                status = sign_in(self.clock.now) if callable(sign_in) else sign_in
                handler.answer(status, json.dumps({"url": f"{base}/listen"}).encode())

            def do_GET(handler):
                if handler.path == "/listen":
                    handler.answer(200, "".join(
                        m if isinstance(m, str) else f"event: {m[0]}\ndata: {m[1]}\n\n" for m in next(left, ())).encode())
                    self.clock.now += seconds
                    return None
                self.asked.append(handler.path)
                now = api and {k: v(self.clock.now) if callable(v) else v for k, v in api.items()}
                known = record(self.clock.now) if callable(record) else record
                game = now and {"id": now["id"], "status": now["status"], "current_player_color": now["current_player_color"],
                                "turn_number": 3, "action_deadline": "soon", "winner": None, "mode": "1v1", "players": []}
                if handler.path == "/games?status=active":
                    body = [game] if game and game["status"] == "active" else []
                elif handler.path.endswith("/state"):
                    body = {"game": game, "state": now["state"], "your_color": now["me"],
                            "seq": now["seq"] if "seq" in now else max(known, default=-1)}
                else:
                    after = int(handler.path.partition("after=")[2])
                    body = {"events": [{"seq": s, "event": {"type": f"e{s}"}} for s in known if s > after]}
                handler.answer(200, json.dumps(body).encode())

            def log_message(handler, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        base = f"http://127.0.0.1:{server.server_port}"
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        real = stream._messages

        def messages(url):
            for m in real(url):
                self.clock.now += 30 * (m is stream.QUIET)   # it says so every 30 seconds
                yield m
        with mock.patch.object(stream, "time", self.clock), mock.patch.object(stream, "_messages", messages), contextlib.redirect_stdout(io.StringIO()):
            return list(itertools.islice(stream.updates("key", base), n))

    def seqs(self, updates):
        return [[e["seq"] for e in u["events"]] for u in updates]

    def test_the_game_so_far_then_each_move(self):
        got = self.follow([
            put("/", {"g": {"start": json.dumps(update(-1)), "00001": json.dumps(update(1, 0, 1, your_move=True)),
                            "00002": json.dumps(update(2, 2))}}),
            ("keep-alive", "null"),
            patch(**{"00003": update(3, 3, your_move=True)}),
            put("/g/00004", json.dumps(update(4, 4)))], n=3, record=[0, 1, 2], api={})
        self.assertEqual(self.seqs(got), [[0, 1, 2], [3], [4]])
        self.assertEqual([u["your_move"] for u in got], [False, True, False])   # the newest word counts
        self.assertEqual(self.asked, ["/stream", "/games/g/state"])   # a look after 30 quiet seconds, with no news

    def test_events_the_stream_missed_are_asked_for(self):
        got = self.follow([put("/", {"g": {"start": json.dumps(update(-1))}}), patch(**{"00000": update(0, 0)}),
                           patch(**{"00003": update(3, 3)})], record=[1, 2, 3, 4], n=3)
        self.assertEqual(self.seqs(got), [[], [0], [1, 2, 3]])
        self.assertEqual(self.asked, ["/stream", "/games/g/events?after=0"])

    def test_an_update_that_comes_late_is_left_out(self):
        got = self.follow([patch(**{"00001": update(1, 1)}), patch(**{"00000": update(0, 0, your_move=True)}),
                           patch(**{"00002": update(2, 2)})], record=[0, 1], n=2)
        self.assertEqual(self.seqs(got), [[0, 1], [2]])

    def test_connecting_again_repeats_no_event(self):
        so_far = {"start": json.dumps(update(-1)), "00000": json.dumps(update(0, 0))}
        for ending in ([("auth_revoked", "credential is no longer valid")], [("cancel", "null")], []):
            with self.subTest(ending=ending):
                got = self.follow([put("/", {"g": so_far}), *ending],
                                  [put("/", {"g": {**so_far, "00001": json.dumps(update(1, 1))}})], n=2, record=[0], api={})
                self.assertEqual(self.seqs(got), [[0], [1]])
                self.assertEqual(self.asked.count("/stream"), 2)

    def test_a_game_gone_quiet_is_looked_at(self):
        alive = ("keep-alive", "null")

        def quiet(n=2, **api):
            return self.follow([put("/", {"g": {"00000": json.dumps(update(0, 0))}}), alive],
                               record=[0, 1], n=n, api=api)[-1]

        # The update that said it was red's move was lost
        got = quiet(current_player_color="red")
        self.assertEqual((got["your_move"], got["seq"], self.seqs([got]), got["turn_number"]), (True, 1, [[1]], 3))
        self.assertEqual(self.asked, ["/stream", "/games/g/state", "/games/g/events?after=0"])
        self.assertFalse(quiet(current_player_color="blue")["your_move"])
        self.assertTrue(quiet(state={"pendingAction": {"type": "discardResources", "players": {"red": 4}}})["your_move"])
        self.assertEqual(quiet(status="completed")["status"], "completed")
        self.assertEqual(quiet(state={"leftPlayers": ["red"]}, current_player_color="red")["status"], "left")

    def test_a_game_is_not_looked_at_while_it_goes_on_nor_once_it_is_over(self):
        alive = ("keep-alive", "null")
        with mock.patch.object(stream, "QUIET_SECONDS", 31):   # each look but the first comes just after some news
            self.follow([put("/", {"g": {"00000": json.dumps(update(0, 0))}}), alive, patch(**{"00001": update(1, 1)}), alive,
                         patch(**{"end": update(1, status="aborted")}), alive, alive], n=5)
        self.assertEqual(self.asked, ["/stream", "/games?status=active", "/games?status=active"])   # is it in another?

    def test_a_games_end_and_the_next_game(self):
        got = self.follow([put("/", {"g": {"00000": json.dumps(update(0, 0)),
                                           "end": json.dumps(update(0, status="aborted"))}}),
                           put("/", None),
                           put("/", {"h": {"start": json.dumps(update(-1, game="h"))}})], n=3)
        self.assertEqual([u and (u["game_id"], u["status"]) for u in got], [("g", "aborted"), None, ("h", "active")])

    def test_a_games_end_is_given_once(self):
        over = put("/", {"g": {"00000": json.dumps(update(0, 0)), "end": json.dumps(update(0, status="aborted"))}})
        got = self.follow([over], [over], [over], n=6)
        self.assertEqual([u and u["status"] for u in got], ["aborted"] + [None] * 5)

    def test_none_while_the_bot_is_in_no_game(self):
        alive = ("keep-alive", "null")
        got = self.follow([put("/", None), alive, patch(**{"00000": update(0, 0)}), alive,
                           patch(**{"end": update(0, status="aborted")}), alive, alive], n=6,
                          record=[0], api={"status": lambda now: "active" if now == 60 else "aborted"})   # it is in the game then
        self.assertEqual([u and u["status"] for u in got], [None, None, "active", "aborted", None, None])

    def test_the_game_going_on_comes_after_one_that_is_over(self):
        # The new game's start, which takes the old one's place, was lost
        both = {"new": {"00000": json.dumps(update(0, 0, game="new"))},
                "old": {"00007": json.dumps(update(7, *range(8), game="old", status="completed"))}}
        alive = ("keep-alive", "null")
        got = self.follow([put("/", both), alive, alive], record=[0], n=3,
                          api={"id": "new", "current_player_color": "red"})
        self.assertEqual([(u["game_id"], u["your_move"]) for u in got], [("old", False), ("new", False), ("new", True)])

    def test_a_message_cut_off_is_read_again(self):
        got = self.follow([put("/", {"g": {"00000": json.dumps(update(0, 0))}}), "event: patch\ndata: {\"path\":\"/"],
                          [put("/", {"g": {"00000": json.dumps(update(0, 0)), "00001": json.dumps(update(1, 1))}})], n=2, record=[0], api={})
        self.assertEqual(self.seqs(got), [[0], [1]])

    def test_a_wrong_key_is_the_callers_to_fix(self):
        with self.assertRaises(urllib.error.HTTPError):
            self.follow([], sign_in=401)

    def turns(self, got):
        """What a bot is told while the events come one every 10 seconds, and it is its move from the third on."""
        return [u and (u["seq"], u["your_move"], len(u["events"])) for u in got]

    GOING = {"record": lambda now: range(int(now // 10) + 1), "api": {"current_player_color": lambda now: "red" if now >= 20 else "blue"}}

    def test_without_a_stream_the_game_is_asked_for(self):
        # The server has none (501), had one before it was put back (404), or can't sign the bot in (500)
        for status in (500, 501, 404):
            with self.subTest(status=status):
                got = self.follow(sign_in=status, n=3, **self.GOING)
                self.assertEqual(self.turns(got), [(0, False, 1), (1, False, 1), (2, True, 1)])
                self.assertLess(self.clock.now, 25)   # a move has 60 seconds
                self.assertLess(self.asked.count("/stream"), 6)

    def test_a_game_the_stream_does_not_know_is_asked_for(self):
        # One from before the stream, as a bot starts and as it waits; its state has no seq
        alive = ("keep-alive", "null")
        for connection in ([put("/", None), *[alive] * 9], [put("/", {"old": {"00007": json.dumps(
                update(7, *range(8), game="old", status="completed"))}}), alive]):
            with self.subTest(connection=connection[0]):
                got = self.follow(*[connection] * 9, n=4, record=self.GOING["record"], api={**self.GOING["api"], "seq": None})
                self.assertEqual([t for t in self.turns(got) if t and t[0] != 7][:3], [(0, False, 1), (1, False, 1), (2, True, 1)])
                self.assertLess(self.clock.now, 35)

    def test_a_server_that_stopped_sending_in_mid_game_is_noticed(self):
        # The database has the game up to event 0 for good; each connection says so
        start = [put("/", {"g": {"00000": json.dumps(update(0, 0))}}), *[("keep-alive", "null")] * 3]
        got = self.follow(start, start, start, n=4, record=lambda now: range(int(now // 10) + 2),
                          api={"current_player_color": lambda now: "red" if now >= 50 else "blue"})
        # Four events are found as the game is looked at after 30 seconds, then each one as it comes
        self.assertEqual(self.turns(got), [(0, False, 1), (4, False, 4), (5, False, 1), (6, True, 1)])
        self.assertLess(self.clock.now, 55)

    def test_a_stream_that_ends_at_once_is_opened_less_and_less_often(self):
        so_far = [put("/", {"g": {"00000": json.dumps(update(0, 0))}})]

        def waits(seconds):
            times = []
            self.follow(*[so_far] * 8, n=8, record=[0], api={}, seconds=seconds, sign_in=lambda now: times.append(now) or 200)
            return [b - a - seconds for a, b in zip(times, times[1:])]
        self.assertEqual(waits(0), [1, 2, 4, 8, 16, 30, 30])
        self.assertEqual(waits(3600), [1] * 7)   # the hour's sign-in ended


@unittest.skipIf(daemon is None, "requests is not installed")
class TheDaemon(unittest.TestCase):
    def run_on(self, *updates, clock=itertools.repeat(0), **client):
        """What the daemon asks of its client on these updates: `J` a join, `T` a turn."""
        did = []
        bot = mock.MagicMock(**client)
        bot.join_queue.side_effect = lambda: did.append("J")
        with mock.patch.object(daemon, "updates", lambda *a: iter(updates)), \
                mock.patch.object(daemon, "take_turn", lambda client, game_id: did.append("T")), \
                mock.patch.object(daemon.time, "monotonic", side_effect=clock), \
                contextlib.redirect_stdout(io.StringIO()):
            daemon.daemon_loop(bot)
        return "".join(did)

    def test_it_queues_whenever_it_is_in_no_game(self):
        over = {**update(9, status="aborted"), "your_color": "red", "winner": None}
        # As it starts, again until a game comes, and after one that ended while it was away
        self.assertEqual(self.run_on(None, None, over, None), "JJJ")

    def test_it_plays_then_rests_before_it_queues_again(self):
        mine = {**update(0, your_move=True), "your_color": "red"}
        over = {**update(9, status="completed"), "your_color": "red", "winner": None}
        rest = daemon.REST_SECONDS
        self.assertEqual(self.run_on(None, mine, {**mine, "your_move": False}, over, None, None,
                                     clock=iter([0, 100, 130, 100 + rest])), "JTJ")

    def test_a_join_that_fails_is_tried_again(self):
        bot = mock.MagicMock()
        bot.join_queue.side_effect = [daemon.requests.ConnectionError("down"), None]
        with mock.patch.object(daemon, "updates", lambda *a: iter([None, None])), \
                contextlib.redirect_stdout(io.StringIO()):
            daemon.daemon_loop(bot)
        self.assertEqual(bot.join_queue.call_count, 2)

    def test_it_leaves_the_queue_as_it_is_stopped(self):
        def stopped(*a):
            yield None
            raise KeyboardInterrupt
        for answer in (None, daemon.requests.ConnectionError("down")):   # stopped all the same
            bot = mock.MagicMock()
            bot.leave_queue.side_effect = answer
            with mock.patch.object(daemon, "updates", stopped), contextlib.redirect_stdout(io.StringIO()), \
                    self.assertRaises(KeyboardInterrupt):
                daemon.daemon_loop(bot)
            bot.leave_queue.assert_called_once_with()

    def test_a_move_the_server_failed_is_tried_again(self):
        tries = mock.MagicMock(side_effect=[daemon.requests.HTTPError("500"), False, True])
        with mock.patch.object(daemon, "_try_turn", tries), mock.patch.object(daemon.time, "sleep"), \
                contextlib.redirect_stdout(io.StringIO()):
            daemon.take_turn(mock.MagicMock(), "g")
        self.assertEqual(tries.call_count, 3)


if __name__ == "__main__":
    unittest.main()
