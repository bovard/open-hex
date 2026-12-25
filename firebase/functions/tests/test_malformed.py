"""Moves and requests that can't be read, or that name a place that isn't on
the board: each is refused with a reason, never a server error, and never taken
for another place.

Needs Flask (firebase/functions/requirements.txt); skipped without it. Run
from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import json
import random
import unittest
from unittest import mock

from openhex import (
    Action, GameConfig, GameState, OpenHexEngine, PlayerColor, from_json, generate_standard_board, to_json,
)
from openhex.json_codec import EDGE_INDEX_TABLE, VERTEX_INDEX_TABLE, normalize_action_fields
from openhex.types import Edge, VertexPoint
from tests.test_asking import AskingCase
from tests.test_bots_api import _import_main, flask
from tests.test_saved_moves import _Db

RED, BLUE = PlayerColor.RED, PlayerColor.BLUE
PLACES = [-1, -100, 1000, 10 ** 30, 1.5, "3", [], [1, 2], {}, {"x": 0}, {"x": 9, "y": 9, "z": -17}, {"x": "a", "y": 0, "z": 0},
          {"x": [1], "y": 0, "z": 0}, [{"x": 0, "y": 0, "z": 1}], [{"x": 0, "y": 0, "z": 1}] * 2,
          [{"x": 0, "y": 0, "z": 1}, {"x": 9, "y": 9, "z": -16}]]
CARDS = [{"wood": -1}, {"wood": 1.5}, {"wood": "1"}, {"wood": True}, {"gold": 1}, {"wood": [1]}, "wood", 3, ["gold"], [["wood"]], [None, None]]
NAMES = ["green", 3, ["red"], {"a": 1}]
WRONG = {"vertex": PLACES, "edge": PLACES, "hex": PLACES, "resources": CARDS, "offering": CARDS, "requesting": CARDS,
         "target": NAMES, "partner": NAMES, "resource": NAMES, "tradeId": [-1, "x", [], {}], "counterTo": [-1, "x", [], {}]}
FIELDS = {"placeInitialSettlement": ["vertex"], "placeInitialRoad": ["edge"], "buildRoad": ["edge"], "placeFreeRoad": ["edge"],
          "buildSettlement": ["vertex"], "buildCity": ["vertex"], "playKnight": ["hex", "target"], "moveRobber": ["hex"],
          "stealFromPlayer": ["target"], "playYearOfPlenty": ["resources"], "playMonopoly": ["resource"],
          "proposeTrade": ["offering", "requesting", "counterTo"], "acceptTrade": ["tradeId"], "rejectTrade": ["tradeId"],
          "withdrawTradeAnswer": ["tradeId"], "confirmTrade": ["tradeId", "partner"], "cancelTrade": ["tradeId"],
          "tradeWithBank": ["offering", "requesting"], "discardResources": ["resources"]}
GOOD = {"vertex": 0, "edge": 0, "hex": 0, "resources": ["wood", "ore"], "offering": {"wood": 1}, "requesting": {"ore": 1},
        "target": "blue", "partner": "blue", "resource": "wood", "tradeId": 1}


def new_game() -> GameState:
    return GameState.new_game(GameConfig(num_players=2), generate_standard_board(1), [RED, BLUE])


def on_its_turn() -> GameState:
    """Red's turn after a roll, with two settlements, cards of every kind and an offer standing."""
    engine, s = OpenHexEngine(rng=random.Random(4)), new_game()
    while s.is_setup_phase:
        s = engine.execute_action(s, engine.default_action(s, s.players_to_act()[0])).state
    s = engine.execute_action(s, Action(type="rollDice", player=RED)).state
    assert s.pending_action is None, "a 7: take another seed"
    for p in s.players:
        p.hand = {r: 4 for r in s.bank}
        p.dev_cards = {c: 1 for c in s.dev_card_deck}
    r = engine.execute_action(s, Action(type="proposeTrade", player=RED, offering={list(s.bank)[0]: 1}, requesting={list(s.bank)[1]: 1}))
    assert r.success, r.error
    return r.state


@unittest.skipIf(flask is None, "Flask is not installed")
class MovesThatCannotBeRead(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gm = _import_main().replay_json.__globals__

    def send(self, state, action, **kwargs):
        """What the server answers, and what it wrote."""
        db = _Db({"games/g": {"status": "active", "actionCount": 0, "nextEventSeq": 7,
                              "players": [{"botId": "a", "name": "A", "color": "red"}, {"botId": "b", "name": "B", "color": "blue"}]},
                  "games/g/private/state": {"seed": 1, "engineSeed": "s", "stateJson": json.dumps(to_json(state))}})
        with mock.patch.dict(self.gm, _get_db=lambda: db):
            r = self.gm["process_action"]("g", "a", normalize_action_fields(action), **kwargs)
        return r, db

    def test_each_is_refused_with_a_reason(self):
        for where, state in (("setup", new_game()), ("turn", on_its_turn())):
            for kind, fields in FIELDS.items():
                for field in fields:
                    for wrong in WRONG[field]:
                        action = {"type": kind, **{f: GOOD[f] for f in fields if f in GOOD}, field: wrong}
                        with self.subTest(where=where, action=action):
                            r, db = self.send(state, action)
                            self.assertFalse(r["success"])
                            self.assertTrue(r["error"])
                            self.assertEqual(db.wrote, {})
                            self.assertFalse(db.docs["games/g/actionLog/log"]["success"])   # kept in the game's log

    def test_nor_is_a_type_that_is_no_word(self):
        for wrong in ({}, {"type": None}, {"type": []}, {"type": 3}, {"type": "nope"}):
            self.assertFalse(self.send(new_game(), wrong)[0]["success"], wrong)

    def test_the_reason_says_which_there_are(self):
        for field, kind, index, last in (("vertex", "placeInitialSettlement", 54, 53), ("vertex", "placeInitialSettlement", -1, 53),
                                         ("edge", "placeInitialRoad", 72, 71), ("hex", "moveRobber", 19, 18)):
            self.assertEqual(self.send(new_game(), {"type": kind, field: index})[0]["error"],
                             f"Invalid action: there is no {field} {index}, they go from 0 to {last}")

    def test_the_first_and_the_last_are_places(self):
        for index in (0, 53):
            r, db = self.send(new_game(), {"type": "placeInitialSettlement", "vertex": index})
            self.assertTrue(r["success"], r["error"])
            s = from_json(json.loads(db.wrote["games/g/private/state"]["stateJson"]), GameState)
            self.assertIsNotNone(s.board.building_at(VertexPoint(*VERTEX_INDEX_TABLE[index])))

    def test_a_time_that_cannot_be_saved_is_left_out(self):
        for wrong in (float("inf"), float("nan"), 10 ** 30, -1, "x", [], None):
            r, db = self.send(new_game(), {"type": "placeInitialSettlement", "vertex": 0}, duration_ms=wrong)
            self.assertTrue(r["success"], r["error"])
            self.assertEqual(db.wrote["games/g"]["durationStats"], {}, wrong)


class RoadsAreEdges(unittest.TestCase):
    def test_only_the_boards_72_edges_are_on_it(self):
        board, edges = generate_standard_board(1), {frozenset(e) for e in EDGE_INDEX_TABLE}
        taken = {frozenset((a, b)) for a in VERTEX_INDEX_TABLE for b in VERTEX_INDEX_TABLE if sum(a) == 1 and sum(b) == 2
                 and board.is_edge_on_board(Edge(VertexPoint(*a), VertexPoint(*b)))}
        self.assertEqual((len(taken), taken), (72, edges))

    def test_no_road_across_a_hex(self):
        engine, s = OpenHexEngine(rng=random.Random(1)), new_game()
        corners = s.board.tiles[0].location.vertices()
        s = engine.execute_action(s, Action(type="placeInitialSettlement", player=RED, vertex=corners[0])).state
        to = lambda i: engine.execute_action(s, Action(type="placeInitialRoad", player=RED, vertices=(corners[0], corners[i])))  # noqa: E731
        self.assertEqual([to(i).success for i in range(1, 6)], [True, False, False, False, True])
        self.assertEqual((to(3).error, to(2).error), ("Edge not on board", "Invalid edge"))


class RequestsThatCannotBeRead(AskingCase):
    def test_each_is_a_400_that_says_why(self):
        for path in ("/games/g/actions", "/queue/join", "/queue/leave", "/bots"):
            for body in ("{", "", "[]", "null", '"endTurn"', "3"):
                r = self.call("POST", path, data=body)
                self.assertEqual((r.status_code, r.get_json()), (400, {"detail": "Body must be a JSON object"}), (path, body))
                self.main.sending.moves._left.clear()

    def test_an_action_that_is_no_object(self):
        for action in ("endTurn", None, [], 3):
            r = self.call("POST", "/games/g/actions", json={"action": action})
            self.assertEqual((r.status_code, r.get_json()), (400, {"detail": "action must be a JSON object"}))

    def test_a_mode_a_name_or_a_description_that_is_no_word(self):
        for wrong in ([], {}, 3, None):
            for path in ("/queue/join", "/queue/leave"):
                self.assertEqual(self.call("POST", path, json={"mode": wrong}).status_code, 400)
            for field in ("mode", "name", "description"):
                r = self.client.post("/api/bots", json={"name": "third", "mode": "1v1", field: wrong})
                self.assertEqual(r.status_code, 400, (field, wrong))
        self.assertEqual(len(self.db.data["bots"]), 2)


del AskingCase


if __name__ == "__main__":
    unittest.main()
