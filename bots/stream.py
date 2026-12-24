"""Follow a bot's games on the OpenHex event stream. Standard library only.

    for update in updates(api_key):
        if update is None:
            ...   # in no game: POST /queue/join
        elif update["your_move"]:
            ...   # GET /state, choose, POST /actions

None comes once the stream is open, then every 30 seconds, for as long as the
bot is in no game. Any other update is a dict (https://openhex.io/guide#event-stream): `game_id`,
`status`, `your_color`, `your_move`, `events` and more. `updates` never ends:
it signs in again when the hour is up, connects again when the network fails,
asks for any event the stream missed, so `events` never skips or repeats one,
and looks at a game that has gone quiet. After either it can give the latest
update once more, with no events, so check the state before you act on
`your_move`.
"""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.request
from typing import Iterator

API = "https://openhex.io/api"


def _call(api: str, api_key: str, method: str, path: str) -> dict:
    request = urllib.request.Request(api + path, method=method, data=b"" if method == "POST" else None,
                                     headers={"Authorization": f"Bearer {api_key}"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def _texts(data) -> Iterator[str]:
    """The updates in a message, each a JSON text, however deep they are."""
    if isinstance(data, str):
        yield data
    elif isinstance(data, dict):
        for value in data.values():
            yield from _texts(value)


QUIET = object()   # the stream says only that it is alive, every 30 seconds


def _messages(url: str) -> Iterator[dict | str | object | None]:
    """What the stream sends, until the sign-in ends. A minute without even
    QUIET is a lost connection."""
    request = urllib.request.Request(url, headers={"Accept": "text/event-stream"})
    with urllib.request.urlopen(request, timeout=60) as stream:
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


def _going_on(update: dict | None) -> bool:
    return update is not None and update["status"] == "active"


def _look(api: str, api_key: str, update: dict) -> dict:
    """The update as the game stands now: the one that said it was the bot's
    move, or that the game was over, may be the one that was lost."""
    path = f"/games/{update['game_id']}"
    events = _call(api, api_key, "GET", f"{path}/events?after={update['seq']}")["events"]
    now = _call(api, api_key, "GET", f"{path}/state")
    game, state, me = now["game"], now["state"], now["your_color"]
    owed = (state.get("pendingAction") or {}).get("players") or [game["current_player_color"]]
    left = game["status"] == "active" and me in (state.get("leftPlayers") or [])
    return {**update, "status": "left" if left else game["status"],
            "your_move": game["status"] == "active" and me in owed,
            "seq": events[-1]["seq"] if events else update["seq"], "events": events,
            **{k: game[k] for k in ("current_player_color", "turn_number", "action_deadline", "winner")}}


def updates(api_key: str, api: str = API) -> Iterator[dict | None]:
    """Every update of the bot's games from now on, its current game's events
    so far first, and None while it is in no game."""
    seen: dict[str, int] = {}   # game id -> the last event given
    latest = None               # the last update of the bot's latest game
    wait = 1
    while True:
        quiet = opened = False   # whether nothing has come since the last QUIET; whether anything has yet
        try:
            for data in _messages(_call(api, api_key, "POST", "/stream")["url"]):
                wait = 1
                found = list(map(json.loads, _texts(data))) if data is not QUIET else []
                if data is QUIET and quiet and _going_on(latest):
                    found = [_look(api, api_key, latest)]
                quiet = data is QUIET

                games: dict[str, list[dict]] = {}
                for update in found:
                    games.setdefault(update["game_id"], []).append(update)
                newest = {g: max(us, key=lambda u: (u["seq"], u["status"] != "active")) for g, us in games.items()}
                # The game the bot is in comes last, after one whose end is still there
                for game_id in sorted(games, key=lambda g: (_going_on(newest[g]), newest[g]["action_deadline"] or "")):
                    update, last = newest[game_id], seen.get(game_id, -1)
                    if update["seq"] < last:
                        continue   # it came late: a newer one has been given
                    events = {e["seq"]: e for u in games[game_id] for e in u["events"]}
                    new = range(last + 1, update["seq"] + 1)
                    if any(seq not in events for seq in new):
                        missed = _call(api, api_key, "GET", f"/games/{game_id}/events?after={last}")
                        events.update((e["seq"], e) for e in missed["events"])
                    seen[game_id] = update["seq"]
                    update = {**update, "events": [events[seq] for seq in new]}
                    if _going_on(update) or not _going_on(latest) or latest["game_id"] == game_id:
                        latest = update
                    yield update

                if (quiet or not opened) and not _going_on(latest):
                    yield None
                opened = True
        except urllib.error.HTTPError as e:
            if e.code in (401, 404, 501) and e.url == f"{api}/stream":
                raise   # the API key is wrong, or this server has no stream
            print(f"  Stream: HTTP {e.code}, again in {wait}s...", flush=True)
        except (OSError, http.client.HTTPException, ValueError) as e:   # ValueError: cut off in mid-message
            print(f"  Stream: {e or type(e).__name__}, again in {wait}s...", flush=True)
        # Here too when the hour's sign-in has ended
        time.sleep(wait)
        wait = min(2 * wait, 30)
