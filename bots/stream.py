"""Follow a bot's games on the OpenHex event stream. Standard library only.

    for update in updates(api_key):
        if update is None:
            ...   # in no game: POST /queue/join
        elif update["your_move"]:
            ...   # GET /state, choose, POST /actions

None comes as it starts, then every 30 seconds or so, for as long as the bot
is in no game. Any other update is a dict (https://openhex.io/guide#event-stream):
`game_id`, `status`, `your_color`, `your_move`, `events` and more. `updates`
never ends, and `events` never skips or repeats one: it signs in again when
the hour is up, connects again when the network fails, and asks the API for
what the stream missed. When the stream can't say how the bot's game stands
(it is down, the server has none, or the game is older than it), it asks the
API every 5 seconds instead. It can give the latest update once more, with no
events, so check the state before you act on `your_move`.
"""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.request
from typing import Iterator

API = "https://openhex.io/api"
QUIET_SECONDS = 15   # without news, before a game is looked at: with a QUIET every 30, a lost update costs 45 at most
ASK_SECONDS = 5      # between looks at a game the stream can't tell of: as often as the API lets a bot ask
STREAM_SECONDS = 60  # of those, before the stream is tried again; a connection that lasts this long was a good one
FAILURES = (OSError, http.client.HTTPException, ValueError)   # ValueError: cut off in mid-message


def _texts(data) -> Iterator[str]:
    """The updates in a message, each a JSON text, however deep they are."""
    if isinstance(data, str):
        yield data
    elif isinstance(data, dict):
        for value in data.values():
            yield from _texts(value)


QUIET = object()   # the stream says only that it is alive, every 30 seconds


def _messages(url: str) -> Iterator[dict | str | object | None]:
    """What the stream sends, until the sign-in ends. 45 seconds without
    even QUIET are a lost connection."""
    request = urllib.request.Request(url, headers={"Accept": "text/event-stream"})
    with urllib.request.urlopen(request, timeout=45) as stream:
        kind = ""
        for line in stream:
            field, _, text = line.decode().strip().partition(": ")
            if field == "event":
                kind = text
            elif field == "data" and kind in ("put", "patch"):
                yield json.loads(text)["data"]
            elif field == "data" and kind == "keep-alive":
                yield QUIET
            elif field == "data" and kind in ("cancel", "auth_revoked"):
                return


class _Bot:
    """What the bot has been told of its games so far."""

    def __init__(self, api: str, api_key: str):
        self.api, self.api_key = api, api_key
        self.latest = None                 # the last update of its latest game
        self.given: dict[str, int] = {}    # game id -> the last event given
        self.told: dict[str, int] = {}     # game id -> the last event the stream itself has told of
        self.over: set[str] = set()

    @property
    def playing(self) -> bool:
        return self.latest is not None and self.latest["status"] == "active"

    @property
    def stream_is_behind(self) -> bool:
        """Whether the stream knows less of the bot's game than the API does."""
        game_id = self.latest and self.latest["game_id"]
        return self.playing and self.told.get(game_id, -2) < self.given[game_id]

    def call(self, method: str, path: str):
        request = urllib.request.Request(self.api + path, method=method, data=b"" if method == "POST" else None,
                                         headers={"Authorization": f"Bearer {self.api_key}"})
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.load(response)

    def take(self, found: list[dict]) -> Iterator[dict]:
        """What is new in these updates: one for each game, with every event since the last."""
        games: dict[str, list[dict]] = {}
        for update in found:
            games.setdefault(update["game_id"], []).append(update)
        newest = {g: max(us, key=lambda u: (u["seq"], u["status"] != "active")) for g, us in games.items()}
        # The game the bot is in comes last, after one whose end is still there
        for game_id in sorted(games, key=lambda g: (newest[g]["status"] == "active", newest[g]["action_deadline"] or "")):
            update, last = newest[game_id], self.given.get(game_id, -1)
            if update["seq"] < last or game_id in self.over:
                continue   # it came late: a newer one has been given
            events = {e["seq"]: e for u in games[game_id] for e in u["events"]}
            new = range(last + 1, update["seq"] + 1)
            if any(seq not in events for seq in new):
                missed = self.call("GET", f"/games/{game_id}/events?after={last}")
                events.update((e["seq"], e) for e in missed["events"])
            update = {**update, "events": [events[seq] for seq in new]}
            self.given[game_id] = update["seq"]
            if update["status"] != "active":
                self.over.add(game_id)
            if update["status"] == "active" or not self.playing or self.latest["game_id"] == game_id:
                self.latest = update
            yield update

    def ask(self) -> Iterator[dict]:
        """The bot's game as the API has it, if that is news."""
        if self.playing:
            game_id = self.latest["game_id"]
        else:
            games = self.call("GET", "/games?status=active")
            if not games:
                return
            game_id = games[0]["id"]
        now = self.call("GET", f"/games/{game_id}/state")
        game, state, me, seq = now["game"], now["state"], now["your_color"], now.get("seq")
        last, events = self.given.get(game_id, -1), []
        if seq is None:   # a game from before the stream: only its events say how far it is
            events = self.call("GET", f"/games/{game_id}/events?after={last}")["events"]
            seq = events[-1]["seq"] if events else last
        owed = (state.get("pendingAction") or {}).get("players") or [game["current_player_color"]]
        left = game["status"] == "active" and me in (state.get("leftPlayers") or [])
        update = {"game_id": game_id, "status": "left" if left else game["status"], "your_color": me,
                  "your_move": game["status"] == "active" and not left and me in owed, "seq": seq, "events": events,
                  **{k: game[k] for k in ("current_player_color", "turn_number", "action_deadline", "winner")}}
        if game_id not in self.given:
            update.update(mode=game["mode"], players=game["players"])
        elif seq == last and update["status"] == "active" and not update["your_move"]:
            return
        yield from self.take([update])

    def poll(self, seconds: float) -> Iterator[dict | None]:
        """In the stream's place: ask again and again, for this long or until the bot is in no game."""
        end = time.monotonic() + seconds
        while True:
            try:
                yield from self.ask()
                if not self.playing:
                    yield None
                    return
            except FAILURES:
                pass   # asked again below, or by the next poll
            if time.monotonic() + ASK_SECONDS > end:
                return
            time.sleep(ASK_SECONDS)


def updates(api_key: str, api: str = API) -> Iterator[dict | None]:
    """Every update of the bot's games from now on, its current game's events
    so far first, and None while it is in no game."""
    bot, wait, said = _Bot(api, api_key), 1, None
    while True:
        started = heard = time.monotonic()
        first = True
        try:
            for data in _messages(bot.call("POST", "/stream")["url"]):
                if data is not QUIET:
                    heard = time.monotonic()
                    found = list(map(json.loads, _texts(data)))
                    for update in found:
                        bot.told[update["game_id"]] = max(update["seq"], bot.told.get(update["game_id"], -1))
                    yield from bot.take(found)
                if first or data is QUIET:
                    # The update that matters may be the one that was lost, or the stream may not have the game at all
                    if not bot.playing or time.monotonic() - heard >= QUIET_SECONDS:
                        yield from bot.ask()
                    if bot.stream_is_behind:
                        yield from bot.poll(STREAM_SECONDS)
                        break
                    if not bot.playing:
                        yield None
                first, said = False, None
        except FAILURES as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 401 and e.url == f"{api}/stream":
                raise   # the API key is wrong
            if said != str(e):
                said = str(e)
                print(f"  Stream: {said or type(e).__name__}. Asking the API until it is back.", flush=True)
        # Here too when the hour's sign-in has ended
        if time.monotonic() - started >= STREAM_SECONDS:
            wait = 1
        again = time.monotonic() + wait
        yield from bot.poll(wait)
        time.sleep(max(0, again - time.monotonic()))
        wait = min(2 * wait, 30)
