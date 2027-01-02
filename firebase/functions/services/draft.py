"""Rounds of 3p and 4p games: when one starts, and who sits with whom.

Games used to start as soon as a table's worth of bots waited. With four or
five tables running, those were the bots that had just finished together: a
third of the time a bot sat down with the same three opponents again
(January 1, 2027). Now a round waits for half the bots that are there, and seats
all of them at once:

1. Who plays (`who_plays`): all but the one to three left over, who are first
   in the next round.
2. Who sits with whom (`seat`): the tables that are best together. Each has a
   cost (`table_cost`), for the distance between its ratings and for bots that
   met lately; costs are squared, so four good tables beat a perfect one and
   three poor ones.
"""

from __future__ import annotations

import math
import random
from collections.abc import Callable
from itertools import combinations

LEAST_EXTRA = 1           # bots wanted beyond one table, so it isn't the same table again
MOST_MINUTES = 25.0       # a table's worth of bots waits for others no longer than this
MET_COST = 15.0           # rating points that a meeting just now counts for, for each pair: more gives
                          # more variety and wider tables (at 50, as wide as before rounds)
MET_HALF_LIFE = 240.0     # minutes that halve it
SETTLED_SE = 50.0         # about a settled bot's rating standard error
NEW_SE = 250.0            # about a new bot's
TRIES = 20                # random seatings that the search starts from


def starts(waited: list[float], playing: int, returning: int, seats: int) -> bool:
    """Whether a round starts: `waited` has the minutes each waiting bot has
    waited, `playing` counts the bots in a game and `returning` those whose
    game has just ended and that aren't back yet.

    It takes half the bots there are, and one more than a table. If no more are
    there than a table, they play. And it waits for the returning ones: with
    eight bots, the first one back from the second table would make five, and
    start a round without the other three. The last condition is for whatever
    else happens (a game that never ends, say): games go on."""
    n = len(waited)
    there = n + playing + returning
    if n < seats:
        return False
    if not returning and n >= min(max(math.ceil(there / 2), seats + LEAST_EXTRA), there):
        return True
    return sorted(waited, reverse=True)[seats - 1] >= MOST_MINUTES


def who_plays(bots: list[dict], seats: int) -> tuple[list[dict], list[dict]]:
    """The bots that play this round and the ones left over: first in are those
    left out of the last rounds, then those with the most uncertain ratings,
    then the longest waiting. A bot is {id, rating, se, missed, waited}."""
    first = sorted(bots, key=lambda b: (-b["missed"], -max(b["se"], SETTLED_SE), -b["waited"]))
    n = len(bots) // seats * seats
    return first[:n], first[n:]


def need(se: float) -> float:
    """How much a bot needs a good table: 0 for a settled rating, 1 for a new bot's."""
    return min(max((se - SETTLED_SE) / (NEW_SE - SETTLED_SE), 0.0), 1.0)


def table_cost(table: list[dict], met: dict[frozenset, float]) -> float:
    """What is wrong with a table: its rating spread and, for each pair, how
    much they met lately (`meetings`), squared; a new bot at it counts it up to
    twice, so that new bots get the closest tables."""
    ratings = [b["rating"] for b in table]
    again = sum(met.get(frozenset((a["id"], b["id"])), 0.0) for a, b in combinations(table, 2))
    return ((max(ratings) - min(ratings) + MET_COST * again) / 100) ** 2 * (1 + max(need(b["se"]) for b in table))


def meetings(games: list[tuple[float, list[str]]]) -> dict[frozenset, float]:
    """How much each pair met lately, from games as (minutes ago, bot ids)."""
    met: dict[frozenset, float] = {}
    for ago, ids in games:
        for pair in combinations(ids, 2):
            key = frozenset(pair)
            met[key] = met.get(key, 0.0) + 0.5 ** (ago / MET_HALF_LIFE)
    return met


def seat(bots: list[dict], seats: int, cost: Callable[[list[dict]], float],
         rng: random.Random | None = None) -> list[list[dict]]:
    """Seat the bots (a whole number of tables) at the lowest total cost found:
    from several random seatings, and one by rating, swap two bots between tables
    for as long as that helps, and keep the best. Trying every seating would take
    too long from about 20 bots."""
    rng = rng or random.Random()
    known: dict[frozenset, float] = {}

    def of(table):
        key = frozenset(b["id"] for b in table)
        if key not in known:
            known[key] = cost(table)
        return known[key]

    best = None
    for t in range(TRIES + 1):
        order = sorted(bots, key=lambda b: b["rating"])
        if t:
            rng.shuffle(order)
        tables = [order[i:i + seats] for i in range(0, len(order), seats)]
        better = True
        while better:
            better = False
            for a, b in combinations(tables, 2):
                for i in range(seats):
                    for j in range(seats):
                        before = of(a) + of(b)
                        a[i], b[j] = b[j], a[i]
                        if of(a) + of(b) < before - 1e-9:
                            better = True
                        else:
                            a[i], b[j] = b[j], a[i]
        total = sum(map(of, tables))
        if best is None or total < best[0]:
            best = (total, tables)
    return best[1]
