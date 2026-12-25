"""Bots that ask for their game over and over instead of listening to it
(services/bot_stream.py): what they are told, and the limit on asking.

A bot may ask (any GET with its key) twice for each move it makes, and once
more every SECONDS_PER_ASK seconds, with up to ASKS_SAVED of those saved up.
One that listens asks about once a move, so it never meets the limit; one that
only asks can still finish its games, slowly. Each instance counts for itself:
with two of them a bot gets up to twice the seconds' share.

Nothing is limited, and nobody told, where the server has no stream.
"""

from __future__ import annotations

import math
import time
from datetime import datetime, timezone

import config as cfg
from services import bot_stream

LIMITED_FROM = datetime.fromisoformat(cfg.ASKING_LIMITED_FROM)
GUIDE = "https://openhex.io/guide#move-from-polling"
RULE = (f"{cfg.ASKS_PER_MOVE} requests for each move you make, and one more every {cfg.SECONDS_PER_ASK} seconds, "
        f"with up to {cfg.ASKS_SAVED} saved up")
LISTENING_SECONDS = 2 * 60 * 60   # a bot that listens signs in to its stream every hour
NOTED_SECONDS = 30 * 60           # its signing in is noted down this often at most

_asks: dict[str, tuple[float, float]] = {}   # bot id -> (asks it has left, when that was counted)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _left(bot_id: str, now: float) -> float:
    left, counted = _asks.get(bot_id, (cfg.ASKS_SAVED, now))
    return min(cfg.ASKS_SAVED, left + (now - counted) / cfg.SECONDS_PER_ASK)


def ask(bot_id: str) -> int:
    """Count a request that only asks: 0 if the bot may, else the seconds until it may again."""
    if _now() < LIMITED_FROM or not bot_stream.enabled():
        return 0
    now = time.monotonic()
    left = _left(bot_id, now)
    if left < 1:
        return math.ceil((1 - left) * cfg.SECONDS_PER_ASK)
    _asks[bot_id] = (left - 1, now)
    return 0


def moved(bot_id: str) -> None:
    """The bot made a move, so it may ask again."""
    now = time.monotonic()
    _asks[bot_id] = (min(cfg.ASKS_SAVED, _left(bot_id, now) + cfg.ASKS_PER_MOVE), now)


def _listened_within(bot: dict, seconds: float) -> bool:
    at = bot.get("listenedAt")
    return bool(at) and (_now() - datetime.fromisoformat(at)).total_seconds() < seconds


def listened(bot: dict) -> str | None:
    """The time to note down for a bot that has just signed in to its stream, or None if one is there."""
    return None if _listened_within(bot, NOTED_SECONDS) else _now().isoformat()


def notice(bot: dict) -> dict:
    """What an answer to this bot says besides: nothing if it listens."""
    if not bot_stream.enabled() or _listened_within(bot, LISTENING_SECONDS):
        return {}
    when = "are limited" if _now() >= LIMITED_FROM else f"will be limited from {LIMITED_FROM:%Y-%m-%d %H:%M} UTC"
    return {"notice": f"Your bot isn't on the event stream. Requests that only ask {when}: {RULE}. "
                      f"Listen to your game instead: {GUIDE}"}
