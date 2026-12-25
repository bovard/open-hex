"""Game lifecycle management — create, process actions, complete (Firestore-backed)."""

from __future__ import annotations

import json
import random
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone

from firebase_admin import firestore
from google.api_core.exceptions import Aborted
from google.cloud.firestore_v1 import FieldFilter

from google.cloud import storage as gcs

from openhex import (
    Action, DiceMode, GameConfig, GameState, OpenHexEngine, PlayerColor,
    RobberMode, generate_standard_board, to_json, from_json,
)
from openhex.engine import is_player_trade
from openhex.json_codec import _action_from_json, _action_to_json, _event_to_json, _config_from_json, _board_from_json, _event_from_json, game_log_to_json, resolve_action_indices

import config as cfg
from services import bot_stream
from services.rankings import lineup_id
from services.hidden_info import filter_event_for_player, public_event


def _get_db():
    return firestore.client()


# ---------------------------------------------------------------------------
# Private documents
# ---------------------------------------------------------------------------
# The Firestore rules let anyone read `games/{id}` and its `events`, which the
# website relies on. Everything a seat must not see therefore lives where the
# rules deny reads: `games/{id}/private/state` holds the seeds and the full
# state (every hand, the dev deck, the dice deck), `games/{id}/privateEvents`
# the events with the card bought and the resource stolen. The public
# `events` carry the spectator view. A game created before this split
# (no `privateEvents` flag) keeps its full events in `events`; its state and
# seed move to the private document on its next action.
#
# The board seed (`seed`) can be found again by trying seeds until one makes
# the public board, so it only lays out the board and the seat order. Dice,
# dev card draws and steals come from `engineSeed`, 128 random bits that never
# leave the private document. A game created before `engineSeed` gets one on
# its next action.

def _private_state_ref(game_ref):
    return game_ref.collection("private").document("state")


def _new_engine_seed() -> str:
    return secrets.token_hex(16)


def _engine_rng(engine_seed: str, action_count: int) -> random.Random:
    # A str seed is hashed with SHA-512, so neighbouring action counts give
    # unrelated streams.
    return random.Random(f"{engine_seed}:{action_count}")


def load_state(game_id: str, game: dict, db=None) -> tuple[str, int | None]:
    """The game's full state as JSON text, from the private document, and the
    `seq` of the last event it has in it (-1: none yet; None until the next
    move of a game from before it was saved)."""
    db = db or _get_db()
    snap = _private_state_ref(db.collection("games").document(game_id)).get()
    private = snap.to_dict() if snap.exists else {}
    return private.get("stateJson") or game["stateJson"], private.get("seq")


def load_state_json(game_id: str, game: dict, db=None) -> str:
    return load_state(game_id, game, db)[0]


def event_docs(game_id: str, game: dict, after: int = -1, db=None) -> list[dict]:
    """Event documents carrying the full event JSON, in sequence order."""
    db = db or _get_db()
    name = "privateEvents" if game.get("privateEvents") else "events"
    query = (
        db.collection("games").document(game_id).collection(name)
        .where(filter=FieldFilter("seq", ">", after))
        .order_by("seq")
    )
    return [doc.to_dict() for doc in query.stream()]


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _deadline_iso(seconds: int = cfg.ACTION_TIMEOUT_SECONDS) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


# ---------------------------------------------------------------------------
# Game creation
# ---------------------------------------------------------------------------

def create_game(mode: str, bot_ids: list[str], seed: int | None = None) -> str:
    """Create a new game, return game_id."""
    db = _get_db()

    if seed is None:
        seed = random.randint(0, 2**31)

    if mode == "1v1":
        game_config = GameConfig(
            victory_points=15, discard_limit=9, num_players=2,
            robber_mode=RobberMode.FRIENDLY, dice_mode=DiceMode.BALANCED,
        )
        colors = [PlayerColor.RED, PlayerColor.BLUE]
    else:
        # 3p and 4p: the standard game; a 3p game seats three of the four colors
        game_config = GameConfig(
            victory_points=10, discard_limit=7, num_players=cfg.MODES[mode],
            robber_mode=RobberMode.NORMAL, dice_mode=DiceMode.RANDOM,
        )
        colors = [PlayerColor.RED, PlayerColor.BLUE, PlayerColor.WHITE, PlayerColor.ORANGE]

    rng = random.Random(seed)
    shuffled_colors = list(colors)
    rng.shuffle(shuffled_colors)
    # Seat 0 places first, so the seats are drawn too: the matchmaker hands its
    # groups over in its own order (the seed first, then by rating), and seating
    # them in that order, when it was by rating, made the lower-rated bot go
    # first in almost every game.
    seated = list(bot_ids)
    rng.shuffle(seated)

    board = generate_standard_board(seed)
    turn_order = shuffled_colors[:len(bot_ids)]
    state = GameState.new_game(game_config, board, turn_order)

    game_id = uuid.uuid4().hex[:16]

    # Look up bot names for denormalization, and how each wants its coordinates
    bot_names = {}
    formats = {}
    for bid in bot_ids:
        doc = db.collection("bots").document(bid).get()
        bot = doc.to_dict() if doc.exists else {}
        bot_names[bid] = bot.get("name", "?")
        formats[bid] = bot.get("coordinateFormat", "coordinates")

    players = []
    for seat, (bot_id, color) in enumerate(zip(seated, shuffled_colors)):
        players.append({
            "botId": bot_id,
            "name": bot_names.get(bot_id, "?"),
            "color": color.value,
            "seat": seat,
        })

    now = _now_iso()
    game_doc = {
        "mode": mode,
        "status": "active",
        "actionCount": 0,
        "actionDeadline": _deadline_iso(),
        "winnerBotId": None,
        "winnerName": None,
        "createdAt": now,
        "completedAt": None,
        "playerBotIds": seated,
        "players": players,
        "configJson": json.dumps(to_json(game_config)),
        "boardJson": json.dumps(to_json(board)),
        "turnOrderJson": json.dumps([c.value for c in turn_order]),
        "currentPlayerColor": state.current_player.value if state.current_player else None,
        "turnNumber": state.turn_number,
        "privateEvents": True,
    }

    game_ref = db.collection("games").document(game_id)
    batch = db.batch()
    batch.set(game_ref, game_doc)
    batch.set(_private_state_ref(game_ref), {
        "seed": seed,
        "engineSeed": _new_engine_seed(),
        "stateJson": json.dumps(to_json(state)),
        "seq": -1,
        "coordinateFormats": formats,
    })
    batch.commit()
    bot_stream.send(game_id, game_doc, formats, [], _to_act(state))
    return game_id


# ---------------------------------------------------------------------------
# Action processing
# ---------------------------------------------------------------------------

def _to_act(state: GameState) -> list[str]:
    """The colors the game waits on, none once it is won."""
    return [] if state.winner is not None else [c.value for c in state.players_to_act()]


def _log_action(db, game_id: str, bot_id: str, bot_name: str,
                action_dict: dict, success: bool, error: str | None = None,
                duration_ms: int | None = None, auto: bool = False):
    entry: dict = {
        "botId": bot_id,
        "botName": bot_name,
        "actionJson": json.dumps(action_dict),
        "success": success,
        "error": error,
        "createdAt": _now_iso(),
    }
    if duration_ms is not None:
        entry["durationMs"] = duration_ms
    if auto:
        entry["auto"] = True   # made by the server for a seat past its deadline
    db.collection("games").document(game_id).collection("actionLog").add(entry)


def _retry_aborted(transact):
    """Run a transaction again when Firestore aborts it because another one
    holds the game (two seats answering an offer at once, or a move beside the
    timeout check). The library runs it again only when the commit is aborted,
    not when a read inside it is, and without waiting, so the rivals often
    meet again until it gives up with a ValueError. An aborted
    transaction wrote nothing, and each run reads the game afresh, so the move
    is checked against the game as the other one left it."""
    for attempt in range(cfg.TRANSACTION_ATTEMPTS):
        try:
            return transact()
        except (Aborted, ValueError) as e:
            aborted = isinstance(e, Aborted) or isinstance(e.__cause__, Aborted)
            if not aborted or attempt == cfg.TRANSACTION_ATTEMPTS - 1:
                raise
            # A random part of 0.1 s, 0.2 s, 0.4 s...: two that met don't meet again
            time.sleep(random.uniform(0.25, 1) * 0.1 * 2 ** attempt)


def process_action(game_id: str, bot_id: str, action_dict: dict,
                    *, duration_ms: int | None = None, auto: bool = False) -> dict:
    """Process a submitted action using a Firestore transaction for concurrency.

    `auto` marks a move the server makes for a seat past its deadline
    (`check_timeouts`); a move of the seat's own clears its timeout strikes.
    The action log names the bot as its seat does, the name the game was
    created with, so a bot renamed mid-game keeps one name in that game."""
    if action_dict.get("type") == "leaveGame" and not auto:
        # Only the server takes a seat out of a game (`check_timeouts`)
        return {"success": False, "events": [], "error": "Unknown action type: leaveGame"}

    # Sanitize duration_ms: must be a non-negative integer, and one that can be saved
    if duration_ms is not None:
        try:
            duration_ms = int(duration_ms)
            if not 0 <= duration_ms < 2 ** 31:
                duration_ms = None
        except (TypeError, ValueError, OverflowError):
            duration_ms = None

    db = _get_db()
    game_ref = db.collection("games").document(game_id)

    @firestore.transactional
    def _transact(transaction):
        game_snap = game_ref.get(transaction=transaction)
        if not game_snap.exists:
            return {"success": False, "events": [], "error": "Game not found"}

        game = game_snap.to_dict()
        private_ref = _private_state_ref(game_ref)
        private_snap = private_ref.get(transaction=transaction)
        private = private_snap.to_dict() if private_snap.exists else {}
        if game["status"] != "active":
            return {"success": False, "events": [], "error": "Game is not active"}

        # Find bot's color
        bot_color = None
        for p in game["players"]:
            if p["botId"] == bot_id:
                bot_color = p["color"]
                seat_name = p.get("name", "?")
                break
        if bot_color is None:
            return {"success": False, "events": [], "error": "You are not in this game"}

        # Inject player color
        action_dict_copy = dict(action_dict)
        action_dict_copy["player"] = bot_color

        # Deserialize state
        state = from_json(json.loads(private.get("stateJson") or game["stateJson"]), GameState)

        # Deserialize action
        try:
            action_dict_copy = resolve_action_indices(action_dict_copy)
            action = _action_from_json(action_dict_copy)
        except Exception as e:
            return {"success": False, "events": [], "error": f"Invalid action: {e}",
                    "_log": ("fail", action_dict_copy, seat_name)}

        # Execute with the secret engine seed, never the board seed
        action_count = game["actionCount"]
        seed = private.get("seed", game.get("seed"))
        engine_seed = private.get("engineSeed") or _new_engine_seed()
        formats = private.get("coordinateFormats")
        engine = OpenHexEngine(rng=_engine_rng(engine_seed, action_count))
        result = engine.execute_action(state, action)

        if not result.success:
            return {"success": False, "events": [], "error": result.error,
                    "_log": ("fail", action_dict_copy, seat_name)}

        new_state = result.state
        new_action_count = action_count + 1

        # Get current max seq from game doc (track in game doc to avoid subcollection query in transaction)
        next_seq = game.get("nextEventSeq", 0)

        # Build event entries
        event_data_list = []
        event_entries = []
        for i, event in enumerate(result.events):
            event_json = _event_to_json(event)
            seq = next_seq + i
            event_data_list.append({
                "seq": seq,
                "eventJson": json.dumps(event_json),
                "actionJson": json.dumps(action_dict_copy) if i == 0 else None,
                "createdAt": _now_iso(),
            })
            filtered = filter_event_for_player(event_json, bot_color)
            event_entries.append({"seq": seq, "event": filtered})

        # Determine game outcome. The trading between two moves counts as one
        # action (`is_player_trade`): it leaves the deadline where the last
        # move set it, so neither the current player's offers nor anyone's
        # answers keep a turn alive.
        trade = is_player_trade(action)
        if new_state.winner is not None:
            deadline = None
        elif trade:
            deadline = game.get("actionDeadline")
        else:
            deadline = _deadline_iso()
        status = "completed" if new_state.winner is not None else "active"
        winner_bot_id = None
        winner_name = None
        completed_at = None

        if new_state.winner is not None:
            completed_at = _now_iso()
            for p in game["players"]:
                if p["color"] == new_state.winner.value:
                    winner_bot_id = p["botId"]
                    winner_name = p["name"]
                    break

        # Update duration stats (running totals on game doc)
        dur_stats = game.get("durationStats") or {}
        if duration_ms is not None:
            bot_stats = dur_stats.get(bot_id) or {"totalMs": 0, "count": 0, "maxMs": 0}
            bot_stats["totalMs"] = bot_stats["totalMs"] + duration_ms
            bot_stats["count"] = bot_stats["count"] + 1
            if duration_ms > bot_stats["maxMs"]:
                bot_stats["maxMs"] = duration_ms
            dur_stats[bot_id] = bot_stats

        # Update game document; the state and seed go to the private document
        update = {
            "actionCount": new_action_count,
            "actionDeadline": deadline,
            "status": status,
            "winnerBotId": winner_bot_id,
            "winnerName": winner_name,
            "completedAt": completed_at,
            "currentPlayerColor": new_state.current_player.value if new_state.current_player else None,
            "turnNumber": new_state.turn_number,
            "nextEventSeq": next_seq + len(result.events),
            "durationStats": dur_stats,
        }
        if action.type == "leaveGame":
            # Its active games no longer hold the bot back from the queue
            update["leftBotIds"] = list(game.get("leftBotIds") or []) + [bot_id]
        for public_field in ("stateJson", "seed"):
            if public_field in game:
                update[public_field] = firestore.DELETE_FIELD
        # A move the seat owed clears its strikes; trading does not, or a bot
        # that only trades (or misses its own turns but answers offers) would
        # never strike out.
        strikes = game.get("timeoutStrikes") or {}
        owed = bot_color in {c.value for c in state.players_to_act()}
        if not auto and not trade and owed and strikes.get(bot_id):
            update["timeoutStrikes"] = {**strikes, bot_id: 0}
        transaction.update(game_ref, update)
        transaction.set(private_ref, {
            "seed": seed,
            "engineSeed": engine_seed,
            "stateJson": json.dumps(to_json(new_state)),
            "seq": update["nextEventSeq"] - 1,
            **({"coordinateFormats": formats} if formats else {}),
        })
        # The events commit with the state they lead to: whoever sees a game
        # finished can read every one of its events.
        for ed in event_data_list:
            seq_str = f"{ed['seq']:08d}"
            if game.get("privateEvents"):
                transaction.set(game_ref.collection("privateEvents").document(seq_str), ed)
                ed = dict(ed, eventJson=json.dumps(public_event(json.loads(ed["eventJson"]))))
            transaction.set(game_ref.collection("events").document(seq_str), ed)

        return {
            "success": True,
            "events": event_entries,
            "error": None,
            "_log": ("ok", action_dict_copy, seat_name),
            "_send": {"game": {**game, **update}, "formats": formats, "events": event_data_list,
                      "to_act": _to_act(new_state),
                      "just_left": bot_id if action.type == "leaveGame" else None},
            "_completed": status == "completed",
            "_game_id": game_id,
            "_winner_bot_id": winner_bot_id,
            "_duration_ms": duration_ms,
        }

    result = _retry_aborted(lambda: _transact(db.transaction()))

    # Tell the seats' bots first: they are waiting for it
    sent = result.pop("_send", None)
    if sent:
        bot_stream.send(game_id, **sent)

    # Write the action log outside the transaction (non-critical)
    log_info = result.pop("_log", None)
    completed = result.pop("_completed", False)
    g_id = result.pop("_game_id", game_id)
    winner_bid = result.pop("_winner_bot_id", None)
    dur_ms = result.pop("_duration_ms", None)

    if log_info:
        outcome, logged_action, seat_name = log_info
        success = outcome == "ok"
        error = result.get("error") if not success else None
        _log_action(db, game_id, bot_id, seat_name, logged_action, success, error,
                    duration_ms=dur_ms if success else None, auto=auto)

    if completed and winner_bid:
        _update_records(game_id)
        _update_head_to_head(game_id)
        _save_replay_to_gcs(game_id)

    return {"success": result["success"], "events": result["events"], "error": result["error"]}


# ---------------------------------------------------------------------------
# Records
# ---------------------------------------------------------------------------

def _update_records(game_id: str) -> None:
    """Count a finished game in its seats' records and, for 3p and 4p, in the
    table's `lineups` document. Ratings are refitted from these and the
    head-to-head records on a schedule (services/rankings.py)."""
    db = _get_db()
    game_doc = db.collection("games").document(game_id).get()
    if not game_doc.exists:
        return
    game = game_doc.to_dict()
    mode = game["mode"]
    winner_bot_id = game["winnerBotId"]
    players = game["players"]

    games_key, wins_key = f"games{mode}", f"wins{mode}"
    # The leaderboard hides bots whose last game is more than 30 days old
    last_game_at = game.get("completedAt") or _now_iso()

    for p in players:
        fields = {
            games_key: firestore.Increment(1),
            wins_key: firestore.Increment(1 if p["botId"] == winner_bot_id else 0),
            "lastGameAt": last_game_at,
        }
        if len(players) == 2:
            fields["lastOpponentId"] = next(q["botId"] for q in players if q is not p)
        db.collection("bots").document(p["botId"]).update(fields)

    if len(players) > 2:
        bot_ids = sorted(p["botId"] for p in players)
        db.collection("lineups").document(lineup_id(mode, bot_ids)).set({
            "mode": mode,
            "botIds": bot_ids,
            "games": firestore.Increment(1),
            "wins": {winner_bot_id: firestore.Increment(1)},
            "lastGameAt": last_game_at,
        }, merge=True)


# ---------------------------------------------------------------------------
# Head-to-head stats
# ---------------------------------------------------------------------------

def _update_head_to_head(game_id: str) -> None:
    """Update head-to-head record after a completed/aborted game."""
    db = _get_db()
    game_doc = db.collection("games").document(game_id).get()
    if not game_doc.exists:
        return
    game = game_doc.to_dict()
    if game["mode"] != "1v1" or len(game["players"]) != 2:
        return

    winner_bot_id = game["winnerBotId"]
    p0, p1 = game["players"][0], game["players"][1]  # seat 0, seat 1

    # Doc ID: alphabetically sorted bot IDs
    ids = sorted([p0["botId"], p1["botId"]])
    doc_id = f"{ids[0]}__{ids[1]}"

    h2h_ref = db.collection("head-to-head").document(doc_id)
    h2h_doc = h2h_ref.get()

    if h2h_doc.exists:
        data = h2h_doc.to_dict()
    else:
        data = {
            "bot1Id": ids[0],
            "bot1Name": "",
            "bot2Id": ids[1],
            "bot2Name": "",
            "bot1FirstWins": 0,   # bot1 placed first (seat 0) and won
            "bot1FirstLosses": 0, # bot1 placed first and lost
            "bot2FirstWins": 0,   # bot2 placed first (seat 0) and won
            "bot2FirstLosses": 0, # bot2 placed first and lost
            "totalGames": 0,
        }

    # Determine who placed first (seat 0)
    first_bot_id = p0["botId"]
    first_bot_name = p0["name"]
    second_bot_id = p1["botId"]
    second_bot_name = p1["name"]

    # Update names (may change)
    if first_bot_id == ids[0]:
        data["bot1Name"] = first_bot_name
        data["bot2Name"] = second_bot_name
    else:
        data["bot1Name"] = second_bot_name
        data["bot2Name"] = first_bot_name

    # Who placed first, who won?
    first_won = (winner_bot_id == first_bot_id)

    if first_bot_id == ids[0]:
        # bot1 placed first
        if first_won:
            data["bot1FirstWins"] += 1
        else:
            data["bot1FirstLosses"] += 1
    else:
        # bot2 placed first
        if first_won:
            data["bot2FirstWins"] += 1
        else:
            data["bot2FirstLosses"] += 1

    data["totalGames"] += 1
    data["lastGameAt"] = _now_iso()

    h2h_ref.set(data)


# ---------------------------------------------------------------------------
# Replay saving to GCS
# ---------------------------------------------------------------------------

def replay_json(game_id: str, game: dict, db=None) -> dict:
    """A finished game's replay: the game log, then who played it, how it
    ended and how long each seat took."""
    config = _config_from_json(json.loads(game["configJson"]))
    board = _board_from_json(json.loads(game["boardJson"]))
    events = [_event_from_json(json.loads(edata["eventJson"]))
              for edata in event_docs(game_id, game, db=db)]
    turn_order = [PlayerColor(c) for c in json.loads(game["turnOrderJson"])]

    replay = game_log_to_json(config, board, turn_order, events)
    replay["gameId"] = game_id
    replay["players"] = game["players"]
    replay["status"] = game["status"]
    replay["winnerBotId"] = game.get("winnerBotId")
    replay["completedAt"] = game.get("completedAt")
    if game.get("durationStats"):
        replay["durationStats"] = game["durationStats"]
    return replay


def _save_replay_to_gcs(game_id: str) -> None:
    """Save the full replay JSON to GCS after a game completes."""
    try:
        db = _get_db()
        game_doc = db.collection("games").document(game_id).get()
        if not game_doc.exists:
            return
        replay = replay_json(game_id, game_doc.to_dict(), db)

        client = gcs.Client()
        bucket = client.bucket(cfg.GCS_REPLAY_BUCKET)
        blob = bucket.blob(f"replays/{game_id}.json")
        blob.upload_from_string(json.dumps(replay), content_type="application/json")
    except Exception as e:
        print(f"Failed to save replay to GCS for {game_id}: {e}")


# ---------------------------------------------------------------------------
# Timeout handling
# ---------------------------------------------------------------------------

def check_timeouts() -> int:
    """Act for the seats past their action deadline, as colonist.io does: the
    move the game waits on is made for the seat (`OpenHexEngine.default_action`)
    and a strike recorded. `cfg.TIMEOUT_STRIKES` strikes in a row, or no
    legal move to make, take the seat out: while two other seats remain it
    leaves the game (`leaveGame`) and play goes on without it; otherwise the
    game is aborted with that seat at fault. A move of the seat's own clears
    its strikes (`process_action`). Returns the count of games aborted."""
    db = _get_db()
    now = _now_iso()

    overdue = (
        db.collection("games")
        .where(filter=FieldFilter("status", "==", "active"))
        .where(filter=FieldFilter("actionDeadline", "<", now))
        .stream()
    )

    count = 0
    for game_snap in overdue:
        game = game_snap.to_dict()
        game_id = game_snap.id
        game_ref = db.collection("games").document(game_id)

        state = from_json(json.loads(load_state_json(game_id, game, db)), GameState)
        # The seats the game is waiting on are at fault: the current player,
        # or during a discard the players still to discard. (The roller of a
        # 7 must not lose the game because the other seat sat on its discard.)
        overdue_colors = [c.value for c in state.players_to_act()]
        if not overdue_colors:
            continue

        seats = {p["color"]: p for p in game["players"]}
        strikes = dict(game.get("timeoutStrikes") or {})
        struck_out: set[str] = set()
        for color in overdue_colors:
            seat = seats[color]
            strikes[seat["botId"]] = strikes.get(seat["botId"], 0) + 1
            if strikes[seat["botId"]] >= cfg.TIMEOUT_STRIKES:
                struck_out.add(color)
                continue
            action = OpenHexEngine().default_action(state, PlayerColor(color))
            if action is None:
                struck_out.add(color)
                continue
            result = process_action(game_id, seat["botId"], _action_to_json(action), auto=True)
            if not result["success"]:
                struck_out.add(color)
                continue
            # The move changed the game (another seat may still owe a discard)
            game = game_ref.get().to_dict()
            state = from_json(json.loads(load_state_json(game_id, game, db)), GameState)

        if game["status"] != "active":
            continue   # the move made for the seat ended the game
        game_ref.update({"timeoutStrikes": strikes})
        if not struck_out:
            continue

        # With two other seats still playing, the seats struck out leave and
        # the game goes on without them
        in_play = [c.value for c in state.seats_in_play()]
        if len([c for c in in_play if c not in struck_out]) >= 2:
            leaving = [c for c in in_play if c in struck_out]
            if all(process_action(game_id, seats[c]["botId"], {"type": "leaveGame"},
                                  auto=True)["success"] for c in leaving):
                continue
            game = game_ref.get().to_dict()
            if game["status"] != "active":
                continue   # a leave ended the game: an award it held made another seat's win
            state = from_json(json.loads(load_state_json(game_id, game, db)), GameState)
            in_play = [c.value for c in state.seats_in_play()]

        # Find winner: the highest VP among the seats in play not at fault
        other_players = [p for p in game["players"]
                         if p["color"] in in_play and p["color"] not in struck_out]
        if not other_players:
            other_players = [p for p in game["players"] if p["color"] in in_play]
        best = max(other_players, key=lambda p: state.compute_vp(PlayerColor(p["color"])))
        winner_bot_id = best["botId"]
        winner_name = best["name"]

        ending = {
            "status": "aborted",
            "winnerBotId": winner_bot_id,
            "winnerName": winner_name,
            "completedAt": _now_iso(),
            "actionDeadline": None,
            "timeoutStrikes": strikes,
        }
        private = _private_state_ref(game_ref).get()
        game_ref.update(ending)
        _update_records(game_id)
        _update_head_to_head(game_id)
        _save_replay_to_gcs(game_id)
        formats = private.to_dict().get("coordinateFormats") if private.exists else None
        bot_stream.send(game_id, {**game, **ending}, formats, [], [])
        count += 1

    return count
