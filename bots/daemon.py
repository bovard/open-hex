#!/usr/bin/env python3
"""OpenHex bot daemon: follows the event stream and plays its games through the OpenHex API.

Usage:
    python daemon.py --api-key <key> --name my_bot

The daemon plays with the random bot from local_runner.py. To run your own bot,
pass any object with `pick_action(state, my_color) -> dict` to BotClient.

Requires the openhex engine on PYTHONPATH (from the firebase/functions dir).
"""

from __future__ import annotations

import argparse
import random
import signal
import sys
import time

import requests

# Add firebase/functions to path for openhex imports
sys.path.insert(0, "../firebase/functions")

from openhex import GameState, PlayerColor, from_json
from openhex.types import HexPoint, Terrain

from local_runner import Bot, RandomBot
from stream import updates


def _h(h: HexPoint) -> dict:
    return {"x": h.x, "y": h.y, "z": h.z}


# ---------------------------------------------------------------------------
# API client
# ---------------------------------------------------------------------------

API_BASE = "https://openhex.io"

RETRY_DELAYS = [1, 2, 5, 10, 30]  # seconds between retries


def _request_with_retry(method: str, url: str, retries: int = 5, **kwargs) -> requests.Response:
    """HTTP request with exponential backoff when asked to wait (429) and on transient errors (502/503/504, timeouts)."""
    kwargs.setdefault("timeout", 30)
    last_exc = None
    for attempt in range(retries + 1):
        try:
            r = requests.request(method, url, **kwargs)
            if r.status_code in (429, 502, 503, 504) and attempt < retries:
                delay = RETRY_DELAYS[min(attempt, len(RETRY_DELAYS) - 1)]
                print(f"  HTTP {r.status_code} from {url.split('/')[-1]}, retry in {delay}s...", flush=True)
                time.sleep(delay)
                continue
            return r
        except (requests.ConnectionError, requests.Timeout) as e:
            last_exc = e
            if attempt < retries:
                delay = RETRY_DELAYS[min(attempt, len(RETRY_DELAYS) - 1)]
                print(f"  Connection error: {e}, retry in {delay}s...", flush=True)
                time.sleep(delay)
            else:
                raise
    raise last_exc  # unreachable but satisfies type checker


def _api_to_internal_names(state_json: dict) -> dict:
    """Convert API field names back to internal names for from_json compatibility.

    API uses: hex (tiles), edge (ports/roads), robberHex
    Internal uses: location (tiles), vertices (ports/roads), robber
    """
    board = state_json.get("board")
    if board:
        for tile in board.get("tiles", []):
            if "hex" in tile and "location" not in tile:
                tile["location"] = tile.pop("hex")
        for port in board.get("ports", []):
            if "edge" in port and "vertices" not in port:
                port["vertices"] = port.pop("edge")
        for r in board.get("roads", []):
            if "edge" in r and "vertices" not in r:
                r["vertices"] = r.pop("edge")
        if "robberHex" in board and "robber" not in board:
            board["robber"] = board.pop("robberHex")
    pa = state_json.get("pendingAction")
    if pa:
        if "hex" in pa and "location" not in pa:
            pa["location"] = pa.pop("hex")
    return state_json


# Board cache: tiles and ports are only sent during setup phase
_cached_boards: dict[str, dict] = {}  # game_id -> {"tiles": [...], "ports": [...]}


def _restore_board(game_id: str, state_json: dict, headers: dict) -> dict:
    """Cache tiles/ports from setup, restore them after setup when stripped.

    On cache miss (daemon restarted mid-game), fetches from /board endpoint.
    """
    board = state_json.get("board", {})
    if board.get("tiles"):
        # Setup phase — cache the static board
        _cached_boards[game_id] = {
            "tiles": board["tiles"],
            "ports": board.get("ports", []),
        }
    elif game_id in _cached_boards:
        # Post-setup — restore cached tiles/ports
        board["tiles"] = _cached_boards[game_id]["tiles"]
        board["ports"] = _cached_boards[game_id]["ports"]
    else:
        # No cache (daemon restarted mid-game) — fetch from board endpoint
        try:
            r = _request_with_retry("GET", f"{API_BASE}/api/games/{game_id}/board", headers=headers)
            r.raise_for_status()
            board_data = r.json().get("board", {})
            # Convert API names back to internal
            for tile in board_data.get("tiles", []):
                if "hex" in tile and "location" not in tile:
                    tile["location"] = tile.pop("hex")
            for port in board_data.get("ports", []):
                if "edge" in port and "vertices" not in port:
                    port["vertices"] = port.pop("edge")
            _cached_boards[game_id] = {
                "tiles": board_data.get("tiles", []),
                "ports": board_data.get("ports", []),
            }
            board["tiles"] = _cached_boards[game_id]["tiles"]
            board["ports"] = _cached_boards[game_id]["ports"]
            print(f"  Fetched board from /board endpoint (cache miss)", flush=True)
        except Exception as e:
            print(f"  Failed to fetch board: {e}", flush=True)
            if "tiles" not in board:
                board["tiles"] = []
            if "ports" not in board:
                board["ports"] = []
    return state_json


def _fix_filtered_state(state_json: dict) -> dict:
    deck = state_json.get("devCardDeck", {})
    if "remaining" in deck:
        remaining = deck["remaining"]
        state_json["devCardDeck"] = {"knight": remaining} if remaining > 0 else {}
    return state_json


class BotClient:
    def __init__(self, api_key: str, bot: Bot):
        self.api_key = api_key
        self.bot = bot
        self.headers = {"Authorization": f"Bearer {api_key}"}

    def join_queue(self):
        r = requests.post(f"{API_BASE}/api/queue/join",
                          json={"mode": "1v1"}, headers=self.headers, timeout=30)
        if r.status_code not in (200, 409):   # 409: it is in the queue already
            print(f"  Queue: HTTP {r.status_code} {r.text[:200]}", flush=True)

    def leave_queue(self):
        requests.post(f"{API_BASE}/api/queue/leave", json={"mode": "1v1"}, headers=self.headers, timeout=10)

    def get_state(self, game_id: str) -> dict:
        r = _request_with_retry("GET", f"{API_BASE}/api/games/{game_id}/state",
                                headers=self.headers)
        r.raise_for_status()
        return r.json()

    def submit_action(self, game_id: str, action: dict, duration_ms: int | None = None) -> dict:
        body: dict = {"action": action}
        if duration_ms is not None:
            body["duration_ms"] = duration_ms
        r = _request_with_retry("POST", f"{API_BASE}/api/games/{game_id}/actions",
                                json=body, headers=self.headers)
        r.raise_for_status()
        return r.json()


# ---------------------------------------------------------------------------
# Daemon loop
# ---------------------------------------------------------------------------

REST_SECONDS = 20 * 60   # between games
MAX_FAILURES = 20   # in a row, on one move: after that, wait for the server to make it


def take_turn(client: BotClient, game_id: str) -> None:
    """Make the move the game waits on, if it waits on this bot."""
    for _ in range(MAX_FAILURES):
        try:
            if _try_turn(client, game_id):
                return
        except requests.RequestException as e:
            print(f"    Network error: {e}", flush=True)
            time.sleep(2)


def _try_turn(client: BotClient, game_id: str) -> bool:
    """One try at the move: whether it is made, or nothing is asked of the bot."""
    gs = client.get_state(game_id)
    if gs["game"]["status"] != "active":
        return True
    my_color = PlayerColor(gs["your_color"])
    state_json = _restore_board(game_id, _api_to_internal_names(gs["state"]), client.headers)
    state = from_json(_fix_filtered_state(state_json), GameState)
    if my_color not in state.players_to_act():
        return True

    t0 = time.monotonic()
    try:
        action = _discard(state, my_color) or client.bot.pick_action(state, my_color)
    except Exception as e:
        print(f"    Bot error: {e}", flush=True)
        action = {"type": "endTurn"}
    duration_ms = int((time.monotonic() - t0) * 1000)

    result = client.submit_action(game_id, action, duration_ms=duration_ms)
    if not result["success"] and action["type"] in ("moveRobber", "playKnight"):
        action, result = _try_every_hex(client, game_id, state, action, result)
    if result["success"]:
        print(f"    {action['type']}", flush=True)
        return True
    print(f"    FAILED {action['type']} - {result.get('error', '')}", flush=True)
    if state.dice is not None and state.pending_action is None:
        if client.submit_action(game_id, {"type": "endTurn"})["success"]:
            print("    endTurn (fallback)", flush=True)
            return True
    return False


def _discard(state: GameState, my_color: PlayerColor) -> dict | None:
    """A random discard, if a 7 asks this bot for one."""
    pending = state.pending_action
    if pending is None or pending.type != "discardResources":
        return None
    hand = [r for r, n in state.get_player(my_color).hand.items() for _ in range(n)]
    resources: dict[str, int] = {}
    for r in random.sample(hand, pending.players[my_color]):
        resources[r.value] = resources.get(r.value, 0) + 1
    return {"type": "discardResources", "resources": resources}


def _try_every_hex(client: BotClient, game_id: str, state: GameState, action: dict, result: dict):
    """The robber on the first hex the server takes (a friendly robber refuses
    many): the desert, then hexes without buildings, then the rest."""
    def order(tile):
        if tile.terrain == Terrain.DESERT:
            return 0
        return 2 if any(state.board.building_at(v) is not None for v in tile.location.vertices()) else 1

    for tile in sorted(state.board.tiles, key=order):
        if "robber" not in (result.get("error") or "").lower():
            break
        if tile.location != state.board.robber:
            action = {**action, "location": _h(tile.location)}
            result = client.submit_action(game_id, action)
            if result["success"]:
                break
    return action, result


def daemon_loop(client: BotClient):
    """Main daemon: queue, play the game the bot is matched into, repeat, until it is stopped."""
    print(f"Starting daemon for {client.bot.name}", flush=True)
    try:
        _follow(client)
    finally:   # or it is matched into a game nobody plays
        try:
            client.leave_queue()
        except requests.RequestException as e:
            print(f"  Still in the queue: {e}", flush=True)


def _follow(client: BotClient):
    playing = None
    rest_until = 0.0
    for update in updates(client.api_key, f"{API_BASE}/api"):
        try:
            if update is None:   # in no game: it comes again every 30 s, so a join that fails is made good
                if time.monotonic() >= rest_until:
                    client.join_queue()
            elif update["status"] == "active":
                if update["game_id"] != playing:
                    playing = update["game_id"]
                    print(f"\nGame {playing}: playing {update['your_color']}", flush=True)
                if update["your_move"]:
                    take_turn(client, playing)
            elif update["game_id"] == playing:
                playing = None
                winner = (update["winner"] or {}).get("name", "?")
                print(f"  Game over ({update['status']}). Winner: {winner}", flush=True)
                print(f"Resting {REST_SECONDS // 60} min before next game...", flush=True)
                rest_until = time.monotonic() + REST_SECONDS
        except requests.RequestException as e:
            print(f"  Network error: {e}", flush=True)


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(description="OpenHex bot daemon")
    parser.add_argument("--api-key", required=True, help="Bot API key")
    parser.add_argument("--name", default="bot", help="Bot display name (for logs)")
    args = parser.parse_args()

    bot = RandomBot(args.name)
    client = BotClient(args.api_key, bot)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit())   # stopped as Ctrl-C stops it, by leaving the queue
    daemon_loop(client)


if __name__ == "__main__":
    main()
