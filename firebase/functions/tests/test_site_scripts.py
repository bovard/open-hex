"""The website's scripts, checked with Node.js; skipped without it.

`game.js` works out from a game's events what the engine already knows. Here
the engine plays whole games and `game.js` follows them, in the full view a
replay has and in a spectator's, and the two must agree after every move.
Run from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import json
import random
import re
import shutil
import subprocess
import unittest
from pathlib import Path

from openhex import (
    Action, DiceMode, GameConfig, GameState, OpenHexEngine, PlayerColor, RobberMode,
    generate_standard_board, to_json,
)
from openhex.types import DevCard, Resource
from services.hidden_info import public_event
from tests.test_three_player import Builder
from tests.test_trading import main_phase

PUBLIC = Path(__file__).resolve().parents[2] / "public"
NODE = shutil.which("node")
COLORS = [PlayerColor.RED, PlayerColor.BLUE, PlayerColor.WHITE, PlayerColor.ORANGE]

# Reads games from stdin and folds each into states, one per move
FOLLOW = """
const g = require(process.argv[1]);
const games = JSON.parse(require("fs").readFileSync(0, "utf8"));
const pt = (h) => h && [h.x, h.y, h.z];
console.log(JSON.stringify(games.map(({ order, board, moves }) => {
  const s = g.newState(order, board);
  return moves.map((events) => {
    for (const e of events) g.applyEvent(s, e);
    return { turn: s.turn, current: s.current, winner: s.winner, robber: pt(s.robber), stock: g.devStock(s), players: Object.fromEntries(order.map((c) => {
      const p = s.players[c];
      return [c, { points: p.vp + p.hiddenVp, shown: p.vp, cards: g.handSize(p), hand: { ...p.hand }, unknown: p.unknown, dev: g.devSize(p), knights: p.knights, road: g.roadLength(s, c), longestRoad: p.longestRoad, largestArmy: p.largestArmy, left: p.left }];
    })) };
  });
})));
"""


class DevPlayer(Builder):
    """A Builder that also plays its development cards."""

    def move(self, s, player):
        if s.pending_action is None and s.dice is not None:
            res = list(s.bank)
            tries = [Action(type="playKnight", player=player, location=t.location) for t in s.board.tiles]
            tries += [Action(type="playMonopoly", player=player, resource=res[0]),
                      Action(type="playYearOfPlenty", player=player, resources=[res[3], res[4]]),
                      Action(type="playRoadBuilding", player=player)]
            for action in tries:
                try:
                    if self.legal(s, action):
                        return action
                except (AttributeError, TypeError):
                    continue
        return super().move(s, player)


def truth(s: GameState) -> dict:
    r = s.board.robber
    return {
        "turn": s.turn_number, "current": s.current_player.value, "robber": [r.x, r.y, r.z],
        "winner": s.winner.value if s.winner else None,
        "deck": sum(s.dev_card_deck.values()), "kinds": {k.value: n for k, n in s.dev_card_deck.items() if n},
        "players": {p.color.value: {
            "points": s.compute_vp(p.color), "shown": s.compute_public_vp(p.color),
            "cards": p.hand_size, "hand": {k.value: n for k, n in p.hand.items() if n},
            "dev": p.dev_card_count, "vp_cards": p.dev_cards.get(DevCard.VICTORY_POINT, 0),
            "knights": p.knights_played, "road": p.longest_road_length,
            "longestRoad": s.longest_road_player == p.color,
            "largestArmy": s.largest_army_player == p.color,
            "left": p.color in s.left_players,
        } for p in s.players},
    }


def play(seats: int, seed: int, leaver: PlayerColor | None = None, turn: int = 0):
    """A game to its end: (order, board, events of each move, state after each move)."""
    two = seats == 2
    config = GameConfig(victory_points=15 if two else 10, discard_limit=9 if two else 7, num_players=seats,
                        robber_mode=RobberMode.FRIENDLY if two else RobberMode.NORMAL,
                        dice_mode=DiceMode.BALANCED if two else DiceMode.RANDOM)
    engine, board, order = OpenHexEngine(rng=random.Random(seed)), generate_standard_board(seed), COLORS[:seats]
    s, builder = GameState.new_game(config, board, order), DevPlayer(OpenHexEngine(), board)
    shown, moves, states = to_json(board), [], []
    while s.winner is None and len(moves) < 6000:
        if leaver and s.turn_number >= turn and s.current_player == leaver and leaver not in s.left_players:
            action = Action(type="leaveGame", player=leaver)
        else:
            action = builder.move(s, s.players_to_act()[0])
        result = engine.execute_action(s, action)
        assert result.success, f"{action.type}: {result.error}"
        s = result.state
        moves.append([to_json(e) for e in result.events])
        states.append(truth(s))
    return [c.value for c in order], shown, moves, states


@unittest.skipIf(NODE is None, "Node.js is not installed")
class SameGameTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.games = [play(2, 1), play(2, 2), play(3, 3), play(4, 4), play(4, 5, leaver=PlayerColor.BLUE, turn=30),
                     play(4, 6, leaver=PlayerColor.WHITE)]

    def follow(self, view) -> list:
        games = [{"order": o, "board": b, "moves": [[view(e, len(o)) for e in m] for m in ms]}
                 for o, b, ms, _ in self.games]
        out = subprocess.run([NODE, "-e", FOLLOW, str(PUBLIC / "js/game.js")], input=json.dumps(games),
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def check(self, view, full: bool):
        for n, ((_, _, moves, states), seen) in enumerate(zip(self.games, self.follow(view))):
            rolled = False
            for i, (want, got) in enumerate(zip(states, seen)):
                at = f"game {n}, move {i}: {[e['type'] for e in moves[i]]}"
                over = want["winner"] is not None
                for key in ("current", "robber", "winner") if not over else ("robber", "winner"):
                    self.assertEqual(got[key], want[key], f"{key}, {at}")
                # The site calls it setup until the first roll; the engine is on turn 1 by then
                rolled = rolled or any(e["type"] == "diceRolled" for e in moves[i])
                self.assertEqual(got["turn"], want["turn"] if rolled else 0, f"turn, {at}")
                for c, p in want["players"].items():
                    q = got["players"][c]
                    for key in ("cards", "dev", "knights", "road", "longestRoad", "largestArmy", "left"):
                        self.assertEqual(q[key], p[key], f"{c} {key}, {at}")
                    known = {r: k for r, k in q["hand"].items() if k}
                    if full or len(want["players"]) == 2:   # in 1v1 every hand can be counted
                        self.assertEqual((known, q["unknown"]), (p["hand"], 0), f"{c} hand, {at}")
                    else:   # what a spectator believes is held, is
                        for r, k in known.items():
                            self.assertLessEqual(k, p["hand"].get(r, 0), f"{c} {r}, {at}")
                    points = p["points"] if full or c == want["winner"] else p["shown"]
                    self.assertEqual(q["points"], points, f"{c} points, {at}")

    def test_a_replay_agrees_with_the_engine(self):
        self.check(lambda e, seats: e, full=True)

    def test_a_spectator_agrees_with_the_engine(self):
        self.check(public_event, full=False)

    def test_the_offers_each_bot_has_left(self):
        games = []
        for seats, leaver in ((3, None), (4, None), (4, PlayerColor.WHITE)):
            rnd, engine, board = random.Random(seats), OpenHexEngine(rng=random.Random(9)), generate_standard_board(9)
            s = GameState.new_game(GameConfig(num_players=seats, offer_bank=3, offer_increment=1), board, COLORS[:seats])
            builder, events, left = Builder(OpenHexEngine(), board), [], []
            while s.winner is None and len(events) < 900:
                player = s.players_to_act()[0]
                action = builder.move(s, player)
                if s.trades and rnd.random() < .5:
                    action = Action(type="rejectTrade", player=rnd.choice([c for c in s.seats_in_play() if c != s.current_player]),
                                    trade_id=s.trades[0].trade_id)
                    if rnd.random() < .6:
                        action = Action(type="proposeTrade", player=action.player, counter_to=action.trade_id,
                                        offering={Resource.ORE: 1}, requesting={Resource.WOOD: 1})
                elif s.dice and not s.pending_action:
                    hand = [r for r, n in s.get_player(player).hand.items() if n]
                    if hand and rnd.random() < .7:
                        action = Action(type="proposeTrade", player=player, offering={hand[0]: 1}, requesting_any=True)
                if leaver and s.turn_number == 12 and leaver not in s.left_players:
                    action = Action(type="leaveGame", player=leaver)
                result = engine.execute_action(s, action)
                if not result.success:
                    result = engine.execute_action(s, builder.move(s, player))
                self.assertTrue(result.success, result.error)
                s = result.state
                events.append([to_json(e) for e in result.events])
                left.append({p.color.value: p.offers_left for p in s.players})
            games.append(([c.value for c in COLORS[:seats]], to_json(board), events, left))
        script = """const g = require(process.argv[1]), rule = g.offerRule({ offerBank: 3, offerIncrement: 1 });
        console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(0, "utf8")).map(([order, board, moves]) => {
          const s = g.newState(order, board, rule);
          return moves.map((m) => { for (const e of m) g.applyEvent(s, e); return Object.fromEntries(order.map((c) => [c, s.players[c].offers])); });
        })))"""
        out = subprocess.run([NODE, "-e", script, str(PUBLIC / "js/game.js")], input=json.dumps([g[:3] for g in games]),
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        for n, ((_, _, events, want), got) in enumerate(zip(games, json.loads(out.stdout))):
            self.assertTrue(any(0 in x.values() for x in want), "someone runs out")
            for i, (x, y) in enumerate(zip(want, got)):
                self.assertEqual(y, x, f"game {n}, move {i}: {[e['type'] for e in events[i]]}")

    def test_what_is_left_of_the_development_cards(self):
        for view, full in ((lambda e, seats: e, True), (public_event, False)):
            for (_, _, _, states), seen in zip(self.games, self.follow(view)):
                for want, got in zip(states, seen):
                    left = got["stock"]
                    self.assertEqual(left["deck"], want["deck"])
                    self.assertEqual(sum(left["by"].values()), left["deck"] + left["hidden"])
                    if full:
                        self.assertEqual((left["hidden"], {k: n for k, n in left["by"].items() if n}), (0, want["kinds"]))

    def test_the_games_cover_the_events(self):
        seen = {e["type"] for _, _, moves, _ in self.games for m in moves for e in m}
        self.assertLessEqual({
            "roadBuilt", "settlementBuilt", "cityBuilt", "devCardBought", "knightPlayed", "monopolyPlayed",
            "yearOfPlentyPlayed", "roadBuildingPlayed", "resourceStolen", "resourcesDiscarded",
            "bankTradeExecuted", "longestRoadAwarded", "largestArmyAwarded", "playerLeft", "gameWon"}, seen)
        for _, _, _, states in self.games:
            self.assertIsNotNone(states[-1]["winner"])


# The pages' scripts share one scope; here each needs what the one before it declares
DECIDE = """
Object.assign(globalThis, require(process.argv[1]));
RES = ["wood", "brick", "sheep", "wheat", "ore"];
TERRAIN = { forest: "wood", hills: "brick", pasture: "sheep", fields: "wheat", mountains: "ore" };
vkey = (v) => `${v.x},${v.y},${v.z}`;
const d = require(process.argv[2]), { games, talk } = JSON.parse(require("fs").readFileSync(0, "utf8"));
console.log(JSON.stringify({
  games: games.map(({ order, board, events }) => {
    const s = newState(order, board);
    for (const e of events) applyEvent(s, e);
    return { steps: d.stepsOf({ order, board }, events).map((x) => [x.kind, x.player, x.from]), hit: [...new Set(d.robberSpots(s, d.mapOf(board), board, order[0], false).flatMap((q) => Object.keys(q.hit)))] };
  }),
  talk: talk.map((_, i) => offersOf(talk, 0, i).map((o) => [o.said, o.last])), runs: talk.map((_, i) => talkFrom(talk, i)),
}));
"""


@unittest.skipIf(NODE is None, "Node.js is not installed")
class DecisionsTest(unittest.TestCase):
    def ask(self, games=(), talk=()):
        out = subprocess.run([NODE, "-e", DECIDE, str(PUBLIC / "js/game.js"), str(PUBLIC / "js/decide.js")],
                             input=json.dumps({"games": games, "talk": talk}), capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_a_bot_that_leaves_did_not_end_its_turn(self):
        games = []
        for seed, leaver, turn in ((5, PlayerColor.BLUE, 30), (6, PlayerColor.WHITE, 0)):
            order, board, moves, _ = play(4, seed, leaver=leaver, turn=turn)
            games.append({"order": order, "board": board, "events": [e for m in moves for e in m]})
        for game, got in zip(games, self.ask(games)["games"]):
            at = next(i for i, e in enumerate(game["events"]) if e["type"] == "playerLeft")
            gone = game["events"][at]["player"]
            self.assertEqual([x for x in got["steps"] if x[0] == "left"], [["left", gone, at]])
            self.assertFalse([x for x in got["steps"] if x[1] == gone and x[2] > at])
            self.assertEqual(sorted(got["hit"]), sorted(c for c in game["order"] if c != gone))

    def test_an_answer_taken_back_is_no_answer(self):
        engine, s, talk = OpenHexEngine(rng=random.Random(1)), main_phase(), []
        red, blue, white = COLORS[:3]
        for player, type_, fields in (
                (red, "proposeTrade", {"offering": {Resource.WOOD: 1}, "requesting": {Resource.ORE: 1}}),
                (blue, "acceptTrade", {"trade_id": 1}), (white, "rejectTrade", {"trade_id": 1}),
                (blue, "withdrawTradeAnswer", {"trade_id": 1})):
            result = engine.execute_action(s, Action(type=type_, player=player, **fields))
            self.assertTrue(result.success, result.error)
            s, talk = result.state, talk + [to_json(e) for e in result.events]
        got = self.ask(talk=talk)
        self.assertEqual(got["talk"][2], [[{"blue": True, "white": False}, 2]])
        self.assertEqual(got["talk"][3], [[{"white": False}, 3]])
        self.assertEqual(got["runs"], [0, 0, 0, 0])   # one haggle, not cut in two


@unittest.skipIf(NODE is None, "Node.js is not installed")
class BotPageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        script = """
        const run = (file) => require("vm").runInThisContext(require("fs").readFileSync(file, "utf8"));
        const noop = () => {}, elements = { theme: {}, page: { style: { setProperty: noop },
          insertAdjacentHTML(_, html) { this.innerHTML += html; } } };
        globalThis.window = globalThis;
        location = { pathname: "/bots/old", search: "" };
        document = { documentElement: { dataset: {}, addEventListener: noop }, body: { append: noop },
          createElement: () => ({ setAttribute: noop }), getElementById: (id) => elements[id],
          querySelectorAll: () => [], addEventListener: noop };
        matchMedia = () => ({}); addEventListener = setInterval = noop;
        localStorage = { getItem: () => "closed" };
        run(process.argv[1]); run(process.argv[2]);
        Date.now = () => Date.parse("2027-01-02T12:00:00Z");
        const retiredAt = "2027-01-01T12:00:00Z";
        let fields;
        setPage = noop;
        query = async (from, { select, where }) => {
          if (from === "head-to-head" && where[0][0] === "bot1Id") return [{ bot2Id: "met", totalGames: 1 }];
          if (from !== "bots") return [];
          fields = select;
          return [{ id: "old", retiredAt, rank1v1: 1 }, { id: "met", retiredAt }, { id: "unseen", retiredAt },
                  { id: "playing", rank1v1: 2 }, { id: "new", games1v1: 0 }]
            .map((b) => ({ name: b.id, games1v1: 5, sitsOutUntil: "2027-01-02T12:30:00Z", lastGameAt: retiredAt, ...b }));
        };
        (async () => {
          await run(process.argv[3]);
          const all = await Bots.all(), ids = (bots) => bots.map((b) => b.id);
          const card = await hints.find((h) => h.sel.includes("[data-bot]")).fn({ dataset: { bot: "old" }, closest: noop });
          console.log(JSON.stringify({ fields, old: all.get("old"), playing: all.get("playing"),
            top: ids((await Bots.top("1v1")).bots), full: ids((await ladderOf("1v1")).full),
            page: page.innerHTML, active: head(all.get("playing")), card }));
        })();
        """
        out = subprocess.run([NODE, "-e", script, *(str(PUBLIC / "js" / f) for f in ("ui.js", "ladder.js", "bot.js"))],
                             capture_output=True, text=True, timeout=60)
        if out.returncode:
            raise AssertionError(out.stderr)
        cls.bots = json.loads(out.stdout)

    def test_retired_bots_are_known_but_off_the_ladder(self):
        self.assertIn("retiredAt", self.bots["fields"])
        self.assertEqual(self.bots["old"]["retired"], "2027-01-01T12:00:00Z")
        self.assertIsNone(self.bots["playing"]["retired"])
        self.assertEqual(self.bots["top"], ["playing"])
        self.assertEqual(self.bots["full"], ["playing", "new"])

    def test_retirement_on_the_page_and_hover_card(self):
        self.assertIn("1v1, retired yesterday", self.bots["page"])
        self.assertNotIn("polls for its games", self.bots["page"])
        self.assertIn("polls for its games", self.bots["active"])
        for notice in ("Sitting out,", "kept making offers"):
            self.assertNotIn(notice, self.bots["page"])
            self.assertIn(notice, self.bots["active"])
        self.assertIn("Retired, 1v1", self.bots["card"])

    def test_only_retired_opponents_already_played_are_offered(self):
        self.assertIn('<optgroup label="Has played"><option value="met">met</option></optgroup>', self.bots["page"])
        self.assertIn('<optgroup label="Same ladder"><option value="playing">playing</option></optgroup>', self.bots["page"])


@unittest.skipIf(NODE is None, "Node.js is not installed")
class PageScriptsTest(unittest.TestCase):
    def test_no_page_declares_a_name_twice(self):
        """A page's scripts share one scope, where a second function of the same
        name silently replaces the first. In a strict block it is an error."""
        pages = {}
        for page in [PUBLIC / "index.html", PUBLIC / "404.html", *sorted((PUBLIC / "pages").glob("*.html"))]:
            files = re.findall(r'<script src="/(js/[^"]+)"', page.read_text())
            self.assertTrue(files, page.name)
            pages[page.name] = '"use strict";{\n' + "\n".join((PUBLIC / f).read_text() for f in files) + "\n}"
        script = ('const vm = require("vm"), bad = [];'
                  'for (const [n, s] of Object.entries(JSON.parse(require("fs").readFileSync(0, "utf8"))))'
                  '{ try { new vm.Script(s); } catch (e) { bad.push(`${n}: ${e.message}`); } }'
                  'console.log(bad.join("\\n"));')
        out = subprocess.run([NODE, "-e", script], input=json.dumps(pages), capture_output=True, text=True, timeout=60)
        self.assertEqual((out.returncode, out.stdout.strip()), (0, ""), out.stderr)


if __name__ == "__main__":
    unittest.main()
