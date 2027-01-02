"""The matchmaker. In 1v1 it picks a seed for each game, the waiting bot with
the highest seed priority, and seats the nearest-rated bot opposite it. In 3p
and 4p games start in rounds (services/draft.py): once half the bots that are
there wait, and more than one table of them, all are seated at the tables that
are best together.
The Firebase and Google Cloud packages are stood in for, so no project or
credentials are needed. Run from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import importlib
import random
import sys
import unittest
from datetime import datetime, timedelta, timezone
from itertools import combinations
from unittest import mock

from services import draft
from tests.test_bots_api import _FakeDb, _stub_modules


def _import_matchmaker():
    names = list(_stub_modules()) + ["services.matchmaker", "services.game_manager",
                                     "services.hidden_info"]
    saved = {n: sys.modules.get(n) for n in names}
    try:
        sys.modules.update(_stub_modules())
        sys.modules.pop("services.matchmaker", None)
        sys.modules.pop("services.game_manager", None)
        return importlib.import_module("services.matchmaker")
    finally:
        for n, m in saved.items():
            if m is None:
                sys.modules.pop(n, None)
            else:
                sys.modules[n] = m


# Ratings from the live ladder
LIVE = {"nn-b": 1684.5, "nn": 1660.1, "l12": 1574.6, "ppo": 1454.4, "l13": 1381.3, "catanrl": 1218.9}


class MatchmakerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mm = _import_matchmaker()

    def setUp(self):
        self.db = _FakeDb()
        self.now = datetime(2026, 11, 24, 12, 0, tzinfo=timezone.utc)
        self.tables = []
        for name, target in (("_get_db", mock.Mock(return_value=self.db)),
                             ("create_game", self.create_game)):
            patcher = mock.patch.object(self.mm, name, target)
            patcher.start()
            self.addCleanup(patcher.stop)

    def create_game(self, mode, bot_ids):
        self.tables.append(list(bot_ids))
        return f"game-{len(self.tables)}"

    def bots(self, mode, ratings, se=None, **extra):
        """Bots with these ratings and a standard error of 50 unless `se`
        gives a bot's (None: no ratings refit has rated it)."""
        for bot_id, rating in ratings.items():
            doc = {"name": bot_id, "mode": mode, f"elo{mode}": rating, **extra.get(bot_id, {})}
            bot_se = (se or {}).get(bot_id, 50.0)
            if bot_se is not None:
                doc[f"eloSe{mode}"] = bot_se
            self.db.collection("bots").document(bot_id).set(doc)

    def bot(self, bot_id):
        return self.db.data["bots"][bot_id]

    def ago(self, minutes):
        return (self.now - timedelta(minutes=minutes)).isoformat()

    def join(self, mode, *bot_ids):
        """Queue the bots now, in this order (the fake returns documents as inserted)."""
        for bot_id in bot_ids:
            self.db.collection("queue").document(f"{bot_id}_{mode}").set(
                {"botId": bot_id, "mode": mode, "joinedAt": self.now.isoformat()})

    def wait(self, seconds):
        self.now += timedelta(seconds=seconds)

    def queued(self):
        return [d["botId"] for d in self.db.data.get("queue", {}).values()]

    def match(self, mode, jitter=True):
        players = {"1v1": 2, "3p": 3, "4p": 4}[mode]
        if jitter:
            return self.mm._match_mode(mode, players, now=self.now)
        with mock.patch.object(self.mm.random, "gauss", return_value=0.0):
            return self.mm._match_mode(mode, players, now=self.now)


class SeedPriority(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.priority = staticmethod(_import_matchmaker().seed_priority)

    def test_points(self):
        # A settled bot at the top, just finished a game, never seeded: 6 + 10
        self.assertEqual(self.priority(50.0, 0.0, None, 0.0), (0, 16.0))
        # Idle 20 minutes: 2 points; seeded 60 minutes ago: 2 points
        self.assertEqual(self.priority(50.0, 20.0, 60.0, 0.0), (0, 14.0))
        # 400 below the top: half the top points
        self.assertEqual(self.priority(50.0, 0.0, 0.0, 400.0), (0, 5.0))
        # A standard error of 100: 8 points; a narrower one counts nothing
        self.assertEqual(self.priority(100.0, 0.0, 0.0, 0.0), (0, 18.0))
        self.assertEqual(self.priority(20.0, 0.0, 0.0, 0.0), (0, 10.0))

    def test_a_new_bot_outscores_any_settled_bot(self):
        new = self.priority(246.0, 0.0, None, 400.0)
        settled = self.priority(50.0, 29.0, 600.0, 0.0)
        self.assertGreater(new, settled)

    def test_time_since_seeding_counts_up_to_three_hours(self):
        self.assertEqual(self.priority(50.0, 0.0, 600.0, 0.0), self.priority(50.0, 0.0, None, 0.0))
        self.assertEqual(self.priority(50.0, 0.0, 180.0, 0.0), self.priority(50.0, 0.0, None, 0.0))

    def test_thirty_minutes_idle_seeds_first(self):
        guarded = self.priority(50.0, 30.0, 0.0, 1000.0)
        self.assertGreater(guarded, self.priority(246.0, 29.0, None, 0.0))
        self.assertGreater(self.priority(50.0, 45.0, 0.0, 1000.0), guarded)


class TheSeed(MatchmakerCase):
    def test_the_top_rated_seeds_when_all_else_is_equal(self):
        self.bots("1v1", LIVE)
        self.join("1v1", *LIVE)
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables[0], ["nn-b", "nn"])

    def test_a_new_bot_seeds_first(self):
        self.bots("1v1", dict(LIVE, new=1350.0), se={"new": None})
        self.join("1v1", *LIVE, "new")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables[0], ["new", "l13"])

    def test_idle_time_counts_from_its_last_game(self):
        self.bots("1v1", {"a": 1500, "b": 1500}, b={"lastGameAt": self.ago(20)})
        self.join("1v1", "a", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["b", "a"]])

    def test_or_from_joining_if_its_last_game_ended_later(self):
        # a left a game and queued again ten minutes ago; the game has just
        # ended. b finished a game five minutes ago.
        self.bots("1v1", {"a": 1500, "b": 1500})
        self.join("1v1", "a")
        self.wait(600)
        self.bot("a")["lastGameAt"] = self.ago(0)
        self.bot("b")["lastGameAt"] = self.ago(5)
        self.join("1v1", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["a", "b"]])

    def test_a_bot_idle_thirty_minutes_seeds_first(self):
        self.bots("1v1", dict(LIVE, new=1350.0), se={"new": None},
                  catanrl={"lastGameAt": self.ago(31)})
        self.join("1v1", *LIVE, "new")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables[0][0], "catanrl")

    def test_the_top_is_the_leaderboards_rank_1_waiting_or_not(self):
        # a: seeded just now, 10 points at the top of those waiting, 5 below a
        # leader rated 2000. b: seeded 30 minutes ago (1 point), 100 below a.
        ratings = {"a": 1600, "b": 1500}
        extra = {"a": {"lastSeededAt": self.ago(0)}, "b": {"lastSeededAt": self.ago(30)}}
        self.bots("1v1", ratings, **extra)
        self.join("1v1", "a", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["a", "b"]])

        self.setUp()
        self.bots("1v1", dict(ratings, leader=2000), leader={"rank1v1": 1}, **extra)
        self.join("1v1", "a", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["b", "a"]])

    def test_the_seed_is_recorded(self):
        self.bots("1v1", {"a": 1600, "b": 1500})
        self.join("1v1", "a", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(self.bot("a")["lastSeededAt"], self.now.isoformat())
        self.assertNotIn("lastSeededAt", self.bot("b"))


class WhenARoundStarts(unittest.TestCase):
    def starts(self, waiting, there, minutes=1.0, seats=4, returning=0):
        return draft.starts([minutes] * waiting, there - waiting - returning, returning, seats)

    def test_at_half_the_bots(self):
        self.assertFalse(self.starts(9, 20))
        self.assertTrue(self.starts(10, 20))
        self.assertFalse(self.starts(10, 21))

    def test_with_eight_the_four_of_one_table_wait_for_the_other(self):
        self.assertFalse(self.starts(4, 8))
        # The first one back does not start it: the other three are on their way
        self.assertFalse(self.starts(5, 8, returning=3))
        self.assertTrue(self.starts(8, 8))

    def test_four_play_if_they_are_all_there_are(self):
        self.assertTrue(self.starts(4, 4))
        self.assertFalse(self.starts(4, 5))
        self.assertFalse(self.starts(3, 3))

    def test_three_seats(self):
        self.assertTrue(self.starts(3, 3, seats=3))
        self.assertFalse(self.starts(3, 6, seats=3))
        self.assertTrue(self.starts(4, 6, seats=3))

    def test_a_table_of_bots_never_waits_longer_than_this(self):
        for there in range(4, 60):
            self.assertTrue(self.starts(4, there, draft.MOST_MINUTES), there)
        # One that was left over has waited longer, which is no reason by itself
        self.assertFalse(draft.starts([40.0, 1.0, 1.0, 1.0], 4, 0, 4))


class WhoSitsWithWhom(unittest.TestCase):
    def bot(self, i, rating=1500.0, se=50.0, missed=0, waited=1.0):
        return {"id": i, "rating": rating, "se": se, "missed": missed, "waited": waited}

    def ids(self, tables):
        return sorted(sorted(b["id"] for b in t) for t in tables)

    def seat(self, bots, met=None, seed=1):
        return draft.seat(bots, 4, lambda t: draft.table_cost(t, met or {}), random.Random(seed))

    def test_left_over_are_first_next_time_then_new_bots(self):
        bots = [self.bot("a", waited=9), self.bot("b"), self.bot("new", se=246.0), self.bot("missed", missed=1),
                self.bot("c", waited=5)]
        play, left = draft.who_plays(bots, 4)
        self.assertEqual([b["id"] for b in play], ["missed", "new", "a", "c"])
        self.assertEqual([b["id"] for b in left], ["b"])

    def test_by_rating_when_nobody_has_met(self):
        bots = [self.bot(f"{i:02}", 900 + 50 * i) for i in range(12)]
        self.assertEqual(self.ids(self.seat(bots)), [[f"{i:02}" for i in range(k, k + 4)] for k in (0, 4, 8)])

    def test_not_the_same_tables_again(self):
        bots = [self.bot(c, 1500) for c in "abcdefgh"]
        met = draft.meetings([(15, list("abcd")), (15, list("efgh"))])
        self.assertEqual({len(set(t) & set("abcd")) for t in self.ids(self.seat(bots, met))}, {2})

    def test_four_good_tables_beat_a_perfect_one_and_three_poor_ones(self):
        cost = lambda spread: draft.table_cost([self.bot(1, 1500), self.bot(2, 1500 + spread)], {})  # noqa: E731
        self.assertLess(4 * cost(200), cost(0) + 3 * cost(250))

    def test_meetings_fade(self):
        met = draft.meetings([(0, ["a", "b"]), (draft.MET_HALF_LIFE, ["a", "b", "c"])])
        self.assertAlmostEqual(met[frozenset("ab")], 1.5)
        self.assertAlmostEqual(met[frozenset("bc")], 0.5)

    def test_a_new_bot_gets_the_closer_table(self):
        table = lambda se: draft.table_cost([self.bot(1, 1500, se), self.bot(2, 1700)], {})  # noqa: E731
        self.assertGreater(table(246.0), 1.9 * table(50.0))

    def test_as_good_as_trying_every_seating(self):
        rng = random.Random(7)

        def least(bots, met):
            if not bots:
                return 0.0
            return min(draft.table_cost([bots[0], *t], met) + least([b for b in bots[1:] if b not in t], met)
                       for t in combinations(bots[1:], 3))
        for _ in range(4):
            bots = [self.bot(i, rng.gauss(1500, 230)) for i in range(12)]
            met = draft.meetings([(rng.random() * 300, rng.sample(range(12), 4)) for _ in range(9)])
            got = sum(draft.table_cost(t, met) for t in self.seat(bots, met))
            self.assertLessEqual(got, least(bots, met) * 1.01 + 1e-9)


class Rounds(MatchmakerCase):
    def play(self, table, minutes_ago=0, game="g", status="active"):
        self.db.collection("games").document(game).set(
            {"mode": "4p", "status": status, "playerBotIds": list(table), "createdAt": self.ago(minutes_ago)})

    def test_everyone_is_seated_but_the_left_over(self):
        self.bots("4p", {f"b{i}": 1500 + 10 * i for i in range(9)})
        self.join("4p", *(f"b{i}" for i in range(9)))
        self.assertEqual(len(self.match("4p")), 2)
        (left,) = self.queued()
        self.assertEqual(sorted(sum(self.tables, [left])), [f"b{i}" for i in range(9)])
        self.assertEqual(self.db.data["queue"][f"{left}_4p"]["missed"], 1)

    def test_the_left_over_is_in_the_next_round(self):
        bots = {c: 1500 for c in "abcde"}
        self.bots("4p", bots)
        self.join("4p", *bots)
        before = None
        for _ in range(6):
            self.match("4p")
            (left,) = self.queued()
            self.assertNotEqual(left, before)
            before = left
            self.wait(900)
            self.join("4p", *(b for b in bots if b != left))

    def test_eight_bots_wait_for_the_second_table_and_mix(self):
        self.bots("4p", {c: 1500 for c in "abcdefgh"})
        self.play("abcd", 15, "g1", "completed")
        self.play("efgh", 15, "g2")
        self.join("4p", *"abcd")
        self.assertEqual(self.match("4p"), [])
        self.play("efgh", 16, "g2", "completed")
        for b in "efgh":
            self.bot(b)["lastGameAt"] = self.ago(0)
        self.join("4p", "e")
        self.assertEqual(self.match("4p"), [])
        self.join("4p", *"fgh")
        self.assertEqual(len(self.match("4p")), 2)
        self.assertEqual({len(set(t) & set("abcd")) for t in self.tables}, {2})

    def test_the_first_back_wait_for_those_that_have_just_finished(self):
        self.bots("4p", {c: 1500 for c in "abcdefgh"}, **{c: {"lastGameAt": self.ago(1)} for c in "efgh"})
        self.join("4p", *"abcd")
        self.assertEqual(self.match("4p"), [])
        self.wait(120)   # they went away
        self.assertEqual(len(self.match("4p")), 1)

    def test_a_game_that_never_ends_does_not_hold_everyone_up(self):
        self.bots("4p", {c: 1500 for c in "abcdefgh"})
        self.play("efgh", 600)
        self.join("4p", *"abcd")
        self.assertEqual(self.match("4p"), [])
        self.wait(60 * draft.MOST_MINUTES)
        self.assertEqual(len(self.match("4p")), 1)

    def test_games_of_other_modes_hold_nothing_up(self):
        self.bots("4p", {c: 1500 for c in "abcd"})
        self.bots("1v1", {"x": 1500, "y": 1500}, x={"lastGameAt": self.ago(0)})
        self.db.collection("games").document("d").set({"mode": "1v1", "status": "active", "playerBotIds": ["x", "y"]})
        self.join("4p", *"abcd")
        self.assertEqual(len(self.match("4p")), 1)

    def test_a_bot_that_sits_out_is_neither_seated_nor_waited_for(self):
        self.bots("4p", {c: 1500 for c in "abcde"})
        until = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        self.bot("e").update(sitsOutUntil=until, lastGameAt=self.ago(0))
        self.join("4p", *"abcde")
        self.match("4p")
        self.assertEqual([sorted(t) for t in self.tables], [list("abcd")])
        self.assertEqual(self.queued(), ["e"])

    def test_too_few_queued(self):
        self.bots("3p", {"a": 1500, "b": 1500})
        self.join("3p", "a", "b")
        self.assertEqual(self.match("3p"), [])
        self.assertEqual(self.queued(), ["a", "b"])


class StaleEntries(MatchmakerCase):
    def game(self, bot_id, left=False):
        self.db.collection("games").document(f"g-{bot_id}").set(
            {"status": "active", "playerBotIds": [bot_id], "leftBotIds": [bot_id] if left else []})

    def test_a_bot_in_an_active_game_is_dropped_from_the_queue(self):
        self.bots("4p", {b: 1500 for b in "abcde"})
        self.join("4p", "a", "b", "c", "d", "e")
        self.game("a")
        self.match("4p")
        self.assertEqual(sorted(self.tables[0]), ["b", "c", "d", "e"])
        self.assertEqual(self.queued(), [])

    def test_a_game_it_left_does_not_hold_it_back(self):
        self.bots("4p", {b: 1500 for b in "abcd"})
        self.join("4p", "a", "b", "c", "d")
        self.game("a", left=True)
        self.match("4p")
        self.assertEqual(sorted(self.tables[0]), ["a", "b", "c", "d"])


class OneVersusOne(MatchmakerCase):
    def test_pairs_the_seed_with_the_nearest_rating(self):
        # b seeds (the top), then f (just above a)
        self.bots("1v1", {"a": 1200, "b": 1700, "c": 1250, "f": 1210})
        self.join("1v1", "a", "b", "c", "f")
        self.assertEqual(self.match("1v1", jitter=False), ["game-1", "game-2"])
        self.assertEqual(self.tables, [["b", "c"], ["f", "a"]])
        self.assertEqual(self.queued(), [])

    def test_a_bot_without_a_rating_counts_as_1500(self):
        self.bots("1v1", {"a": None, "b": 1050, "c": 1900})
        self.join("1v1", "a", "b", "c")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["c", "a"]])

    def test_1v1_skips_the_bot_it_just_played(self):
        self.bots("1v1", {"a": 1500, "b": 1505, "c": 1700},
                  a={"lastOpponentId": "b"},
                  b={"lastOpponentId": "a", "lastSeededAt": self.ago(0)},
                  c={"lastSeededAt": self.ago(0)})
        self.join("1v1", "a", "b", "c")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["a", "c"]])
        self.assertEqual(self.queued(), ["b"])

    def test_1v1_rematch_when_nobody_else_waits(self):
        self.bots("1v1", {"a": 1500, "b": 1505},
                  a={"lastOpponentId": "b"}, b={"lastOpponentId": "a"})
        self.join("1v1", "a", "b")
        self.match("1v1", jitter=False)
        self.assertEqual(sorted(self.tables[0]), ["a", "b"])

    def test_1v1_odd_queue_leaves_out_the_furthest_from_the_seed(self):
        self.bots("1v1", {"top": 1900, "x": 1500, "y": 1450})
        self.join("1v1", "top", "x", "y")
        self.match("1v1", jitter=False)
        self.assertEqual(self.tables, [["top", "x"]])
        self.assertEqual(self.queued(), ["y"])


if __name__ == "__main__":
    unittest.main()
