"""Limits on what gets a bot nowhere: the same refused move sent over and over,
joining a queue it is in already, opening the stream again and again, making
bot after bot.

A move uses one of the IDLE_SENDS_SAVED its bot has saved up, and gives it back
if the game takes it, so accepted moves never count. One of those used up comes
back every SECONDS_PER_IDLE_SEND seconds. Whatever else a bot sends (any request
with its key but a GET, which services/asking.py counts) is counted the same way
but apart, so it can't keep a bot from its moves. In 571 games of a day
(2026-12-24) no bot met the limit on moves: 29 refused in a minute were the most,
by one that went on playing a game it had been taken out of.

Making a bot needs no key, so that is counted by address: NEW_BOTS_SAVED new bots
at once and one more every SECONDS_PER_NEW_BOT, and the tries that make none as
above. Whoever forges their address gets past it; it is for programs that are
stuck.

Each instance counts for itself, so a bot may get through a few times as many.
"""

from __future__ import annotations

import math
import threading
import time

import config as cfg

GUIDE = "https://openhex.io/guide#sending-limit"
RULE = f"up to {cfg.IDLE_SENDS_SAVED}, and one more every {cfg.SECONDS_PER_IDLE_SEND} seconds"
NEW_BOTS_RULE = f"up to {cfg.NEW_BOTS_SAVED}, and one more every {cfg.SECONDS_PER_NEW_BOT // 60} minutes"
MOST_COUNTED = 10_000   # bots or addresses an instance counts at once


class Allowance:
    """So many saved up, and one more every few seconds, for each bot or address."""

    def __init__(self, saved: int, seconds_per_one: float):
        self.saved, self.seconds_per_one = saved, seconds_per_one
        self._left: dict[str, tuple[float, float]] = {}   # who -> (how many are left, when that was counted)
        self._counting = threading.Lock()

    def _now_left(self, who: str, now: float) -> float:
        left, counted = self._left.get(who, (self.saved, now))
        return min(self.saved, left + (now - counted) / self.seconds_per_one)

    def wait(self, who: str) -> int:
        """The seconds until there is one to use, 0 if there is."""
        return math.ceil(max(0, 1 - self._now_left(who, time.monotonic())) * self.seconds_per_one)

    def take(self, who: str) -> int:
        """Use one: 0 if there was one, else the seconds until there is."""
        with self._counting:
            now = time.monotonic()
            left = self._now_left(who, now)
            if left < 1:
                return math.ceil((1 - left) * self.seconds_per_one)
            if len(self._left) >= MOST_COUNTED:   # everyone starts afresh, rather than fill the memory
                self._left.clear()
            self._left[who] = (left - 1, now)
            return 0

    def give_back(self, who: str) -> None:
        with self._counting:
            now = time.monotonic()
            self._left[who] = (min(self.saved, self._now_left(who, now) + 1), now)


moves = Allowance(cfg.IDLE_SENDS_SAVED, cfg.SECONDS_PER_IDLE_SEND)         # by bot, as the next
other_sends = Allowance(cfg.IDLE_SENDS_SAVED, cfg.SECONDS_PER_IDLE_SEND)
tries = Allowance(cfg.IDLE_SENDS_SAVED, cfg.SECONDS_PER_IDLE_SEND)         # by address, as the next
new_bots = Allowance(cfg.NEW_BOTS_SAVED, cfg.SECONDS_PER_NEW_BOT)
