"""The event stream: each bot's own copy of its game, as it happens, in the
Realtime Database, so that a bot listens instead of asking.

`bot-streams/{botId}/{gameId}/{key}` holds one update of the bot's game: the
events of one move as its seat may see them, and whether the game now waits on
it (`_update`). Only that bot can read them (database.rules.json), signed in as
itself (`sign_in`). A bot's new game takes the place of its last one, so all
there is under a bot is its latest game.

- An update is JSON *text*: the database drops empty lists, empty objects and
  nulls, which events have, and turns some objects into lists.
- Firestore stays the record. An update is sent once its move has committed, so
  one can be lost, or overtaken by the next, when a server fails or is slow:
  the events are numbered, and `GET /events?after=N` fills a gap.
- The stream is off in a project without a Realtime Database, where the deploy
  leaves `databaseURL` out of FIREBASE_CONFIG. A game from before the stream
  has no `coordinateFormats` in its private document, and isn't sent.
"""

from __future__ import annotations

import functools
import json
import os
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import firebase_admin
import requests
from firebase_admin import auth

import config as cfg
from services.hidden_info import event_for_bot

ROOT = "bot-streams"


def _database_url() -> str | None:
    return firebase_admin.get_app().options.get("databaseURL")


def enabled() -> bool:
    return bool(_database_url())


def _address(path: str, **params: str) -> str:
    """A place in the database, for its REST API."""
    url = urlsplit(_database_url())
    query = urlencode([*parse_qsl(url.query), *params.items()])
    return urlunsplit(url._replace(path=f"/{path}.json", query=query))


@functools.cache
def _session() -> requests.Session:
    """Signed in to the database as the server."""
    if os.environ.get("FIREBASE_DATABASE_EMULATOR_HOST"):
        session = requests.Session()
        session.headers["Authorization"] = "Bearer owner"
        return session
    from google.auth.transport.requests import AuthorizedSession
    return AuthorizedSession(firebase_admin.get_app().credential.get_credential())


def _write(updates: dict) -> None:
    """All the updates at once. Not through `firebase_admin.db`, which tries
    again for up to 7 seconds when the database is down: a move waits for this."""
    for again in (True, False):
        try:
            _session().patch(_address(ROOT, print="silent"), json=updates,
                             timeout=cfg.STREAM_TIMEOUT_SECONDS).raise_for_status()
            return
        except requests.ConnectionError as e:
            # The database may have closed a connection left idle: that shows at once
            if not again or isinstance(e, requests.Timeout):
                raise


def _update(game_id: str, game: dict, player: dict, fmt: str, events: list[dict],
            to_act: list[str]) -> dict:
    """What one seat is sent: `game` is the game's document after the move,
    `events` its event documents (`seq` and the full `eventJson`)."""
    seq = game.get("nextEventSeq", 0) - 1
    status = game["status"]
    if status == "active" and player["botId"] in (game.get("leftBotIds") or []):
        status = "left"   # the game goes on without it, and this is its last update
    update = {
        "game_id": game_id,
        "status": status,
        "your_color": player["color"],
        "your_move": status == "active" and player["color"] in to_act,
        "seq": seq,
        "events": [{"seq": e["seq"], "event": event_for_bot(json.loads(e["eventJson"]), player["color"], fmt)}
                   for e in events],
        "current_player_color": game.get("currentPlayerColor"),
        "turn_number": game.get("turnNumber", 0),
        "action_deadline": game.get("actionDeadline"),
        "winner": next((p for p in game["players"] if p["botId"] == game.get("winnerBotId")), None),
    }
    if seq < 0:
        update.update(mode=game["mode"], players=game["players"])
    return update


def send(game_id: str, game: dict, formats: dict | None, events: list[dict], to_act: list[str],
         just_left: str | None = None) -> None:
    """Send every seat still in the game what a move did. `formats` is each
    bot's coordinate format, from the game's private document; `to_act` the
    colors the game waits on; `just_left` the bot this move took out of the
    game, which is told so. It never fails the move: that has committed."""
    if not formats or not enabled():
        return
    left = set(game.get("leftBotIds") or []) - {just_left}
    seats = [p for p in game["players"] if p["botId"] not in left]
    first = not events and game["status"] == "active"
    try:
        updates = {}
        for p in seats:
            text = json.dumps(_update(game_id, game, p, formats[p["botId"]], events, to_act),
                              separators=(",", ":"))
            if first:
                updates[p["botId"]] = {game_id: {"start": text}}   # in place of the last game
            else:
                key = f"{events[-1]['seq']:05d}" if events else "end"
                updates[f"{p['botId']}/{game_id}/{key}"] = text
        _write(updates)
    except Exception as e:
        print(f"Failed to send game {game_id}'s stream update: {e!r}")


def sign_in(bot_id: str) -> dict:
    """The address of the bot's stream, signed in as the bot for an hour."""
    token = auth.create_custom_token(bot_id).decode()
    emulator = os.environ.get("FIREBASE_AUTH_EMULATOR_HOST")
    host = f"http://{emulator}/" if emulator else "https://"
    r = requests.post(f"{host}identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken",
                      params={"key": cfg.WEB_API_KEY}, json={"token": token, "returnSecureToken": True},
                      timeout=10)
    r.raise_for_status()
    body = r.json()
    return {"url": _address(f"{ROOT}/{bot_id}", auth=body["idToken"]), "expires_in": int(body["expiresIn"])}
