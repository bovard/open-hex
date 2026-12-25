"""Limits on what gets a bot nowhere: the same refused move sent over and over,
joining a queue it is in already, opening the stream again and again, making
bot after bot.

Everything a bot sends (any request with its key but a GET, which
services/asking.py counts) uses one of the IDLE_SENDS_SAVED it has saved up, and
one comes back every SECONDS_PER_IDLE_SEND seconds. A move the game takes gives
its own back, and so does an error of the server's, so however fast a bot plays
it isn't held up. In 571 games of a day (2026-12-24) nobody met this limit: 29
refused moves in a minute were the most, by a bot that went on playing a game it
had been taken out of.

Making a bot needs no key, so it is counted by address: NEW_BOTS_SAVED new bots
at once and one more every SECONDS_PER_NEW_BOT, and tries that make none as
above. Whoever forges their address gets past that; it is for programs that are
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


idle_sends = Allowance(cfg.IDLE_SENDS_SAVED, cfg.SECONDS_PER_IDLE_SEND)
new_bots = Allowance(cfg.NEW_BOTS_SAVED, cfg.SECONDS_PER_NEW_BOT)
