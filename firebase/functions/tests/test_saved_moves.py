"""A move and its events are saved together, a move Firestore aborts is tried
again, and on-demand matchmaking is only for the emulator.

Needs Flask (firebase/functions/requirements.txt); skipped without it. Run
from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import contextlib
import json
import os
import unittest
from unittest import mock

from openhex import GameConfig, GameState, PlayerColor, generate_standard_board, to_json

from tests.test_bots_api import _import_main, flask


class _Snap:
    def __init__(self, data):
        self.exists, self._data = data is not None, data

    def to_dict(self):
        return dict(self._data)


class _Ref:
    """A document or a collection, by path."""
    def __init__(self, db, path):
        self.db, self.path = db, path

    def collection(self, name):
        return _Ref(self.db, f"{self.path}/{name}".strip("/"))

    document = collection

    def get(self, transaction=None):
        return _Snap(self.db.docs.get(self.path))

    def add(self, data):
        self.db.docs[f"{self.path}/log"] = data


class _Db(_Ref):
    """Writes made in a transaction, kept in order; any other write to a game fails."""
    def __init__(self, docs):
        super().__init__(self, "")
        self.docs, self.wrote = docs, {}

    def transaction(self):
        return self

    def set(self, ref, data):
        self.wrote[ref.path] = data

    update = set


@unittest.skipIf(flask is None, "Flask is not installed")
class SavedMovesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.main = _import_main()
        cls.gm = cls.main.replay_json.__globals__

    def first_move(self, db_class=_Db, **game):
        board = generate_standard_board(1)
        state = GameState.new_game(GameConfig(num_players=2), board, [PlayerColor.RED, PlayerColor.BLUE])
        db = db_class({
            "games/g": {"status": "active", "actionCount": 0, "nextEventSeq": 7,
                        "players": [{"botId": "a", "name": "A", "color": "red"},
                                    {"botId": "b", "name": "B", "color": "blue"}], **game},
            "games/g/private/state": {"seed": 1, "engineSeed": "s", "stateJson": json.dumps(to_json(state))},
        })
        v = board.tiles[0].location.vertices()[0]
        with mock.patch.dict(self.gm, _get_db=lambda: db):
            r = self.gm["process_action"]("g", "a", {"type": "placeInitialSettlement",
                                                     "vertex": {"x": v.x, "y": v.y, "z": v.z}})
        self.assertTrue(r["success"], r["error"])
        return db.wrote, r

    def test_events_commit_with_the_state(self):
        wrote, r = self.first_move(privateEvents=True)
        self.assertEqual(set(wrote), {"games/g", "games/g/private/state",
                                      "games/g/events/00000007", "games/g/privateEvents/00000007"})
        self.assertEqual(wrote["games/g"]["nextEventSeq"], 8)
        self.assertEqual(wrote["games/g/private/state"]["seq"], 7)
        self.assertEqual([e["seq"] for e in r["events"]], [7])
        self.assertEqual(set(r), {"success", "events", "error"})

    def test_the_state_says_the_last_event_in_it(self):
        self.main._known_keys["key"] = (float("inf"), {"botId": "a"})
        self.addCleanup(self.main._known_keys.clear)
        wrote, _ = self.first_move()
        players = [{"botId": "a", "name": "A", "color": "red"}, {"botId": "b", "name": "B", "color": "blue"}]
        docs = {"games/g": {"mode": "1v1", "status": "active", "players": players, "nextEventSeq": 9},
                "games/g/private/state": wrote["games/g/private/state"]}
        def seq():
            with mock.patch.object(self.main, "_get_db", return_value=_Db(docs)):
                return self.main.app.test_client().get(
                    "/api/games/g/state", headers={"Authorization": "Bearer key"}).get_json()["seq"]
        self.assertEqual(seq(), 7)   # its own, whatever the game's document says a moment later
        del docs["games/g/private/state"]["seq"]
        self.assertIsNone(seq())

    def test_the_public_copy_hides_what_the_private_one_holds(self):
        with mock.patch.dict(self.gm, public_event=lambda e: {"type": e["type"]}):
            wrote, _ = self.first_move(privateEvents=True)
        full, shown = (json.loads(wrote[f"games/g/{c}/00000007"]["eventJson"]) for c in ("privateEvents", "events"))
        self.assertIn("vertex", full)
        self.assertEqual(shown, {"type": full["type"]})

    def test_a_game_from_before_the_split_keeps_one_copy(self):
        wrote, _ = self.first_move()
        self.assertNotIn("games/g/privateEvents/00000007", wrote)
        self.assertIn("games/g/events/00000007", wrote)

    def aborted(self, times):
        """The first move, its read of the game aborted `times` times: what it saved, its answer, the waits"""
        aborted = self.gm["Aborted"]
        tries = []

        class Busy(_Db):
            def transaction(self):
                tries.append(1)
                return self

        def get(ref, transaction=None):
            if transaction is not None and ref.path == "games/g" and len(tries) <= times:
                raise aborted("409 Aborted due to cross-transaction contention")
            return _Snap(ref.db.docs.get(ref.path))

        with mock.patch.object(_Ref, "get", get), mock.patch.object(self.gm["time"], "sleep") as sleep:
            try:
                wrote, r = self.first_move(db_class=Busy, privateEvents=True)
            finally:
                self.tries, self.waits = len(tries), [c.args[0] for c in sleep.call_args_list]
        return wrote, r

    def test_a_commit_the_library_gave_up_on_is_tried_again(self):
        gave_up = ValueError("Failed to commit transaction in 5 attempts.")
        gave_up.__cause__ = self.gm["Aborted"]("409")
        for error, tries in ((gave_up, 3), (ValueError("not a number"), 1)):
            transact = mock.Mock(side_effect=[error, error, "made"])
            with self.subTest(error=error), mock.patch.object(self.gm["time"], "sleep"), \
                    contextlib.suppress(ValueError):
                self.assertEqual(self.gm["_retry_aborted"](transact), "made")
            self.assertEqual(transact.call_count, tries)

    def test_an_aborted_move_is_tried_again(self):
        wrote, r = self.aborted(2)
        self.assertEqual(self.tries, 3)
        self.assertEqual([e["seq"] for e in r["events"]], [7])
        self.assertEqual(wrote["games/g"]["actionCount"], 1)
        self.assertEqual(len(self.waits), 2)
        self.assertLess(sum(self.waits), 0.3 + 1e-9)

    def test_a_move_is_not_tried_for_ever(self):
        with self.assertRaises(self.gm["Aborted"]):
            self.aborted(99)
        self.assertEqual(self.tries, 5)
        self.assertLessEqual(sum(self.waits), 1.5)

    def test_a_move_that_goes_through_is_made_once(self):
        self.aborted(0)
        self.assertEqual((self.tries, self.waits), (1, []))

    def test_matchmaking_on_demand_only_in_the_emulator(self):
        with mock.patch.object(self.main, "run_matchmaking", return_value=["g1"]) as run:
            post = lambda: self.main.app.test_client().post("/api/matchmaker/trigger")  # noqa: E731
            with mock.patch.dict(os.environ):
                os.environ.pop("FUNCTIONS_EMULATOR", None)
                self.assertEqual(post().status_code, 404)
                run.assert_not_called()
                os.environ["FUNCTIONS_EMULATOR"] = "true"
                self.assertEqual(post().get_json(), {"games_created": 1, "game_ids": ["g1"]})


if __name__ == "__main__":
    unittest.main()
