"""Server configuration constants."""

# The ladder's modes and the seats in each game. A bot registers for one mode;
# its record in mode m is the bot document's games{m} and wins{m} fields, and
# its rating elo{m}, eloSe{m} and rank{m}, refitted every 15 minutes
# (services/rankings.py). 3p plays 4p's rules with one seat fewer.
MODES = {"1v1": 2, "3p": 3, "4p": 4}
ACTION_TIMEOUT_SECONDS = 60
# A seat past its deadline has the pending move made for it and a strike
# recorded; this many strikes in a row take the seat out: it leaves a 3p or 4p
# game while two other seats play on, otherwise the game is aborted.
TIMEOUT_STRIKES = 3
# How often a move is tried when Firestore aborts it for another on the same game
TRANSACTION_ATTEMPTS = 5
# How long an instance remembers an API key it has looked up
API_KEY_CACHE_SECONDS = 60
# How long a move waits for the Realtime Database to take its update (services/bot_stream.py)
STREAM_TIMEOUT_SECONDS = 3
# The web app's key (js/ui.js has it too, for anyone to see): signing in to the stream needs it
WEB_API_KEY = "AIzaSyA2uNXw2pq-cjv5lKYEO305pQPqVyF8Oto"
# Bots that ask for their game over and over are limited from this moment (services/asking.py):
# so many requests saved up, one more every few seconds, and some for each move
ASKING_LIMITED_FROM = "2026-12-27T06:00:00+00:00"
ASKS_SAVED = 40
SECONDS_PER_ASK = 5
ASKS_PER_MOVE = 3
ASKS_AFTER_REFUSAL = 3   # saved up before a bot that was refused is answered again
# Refused moves, and whatever else a bot sends, and new bots from one address
# (services/sending.py): so many of each saved up, and one more every so many seconds
IDLE_SENDS_SAVED = 20
SECONDS_PER_IDLE_SEND = 3
NEW_BOTS_SAVED = 10
SECONDS_PER_NEW_BOT = 6 * 60
RENAME_COOLDOWN_SECONDS = 24 * 60 * 60   # a bot may change its name once a day
INITIAL_ELO = 1500.0
# Only bots that played within this many days are rated and ranked (js/ui.js
# ACTIVE_DAYS hides the others from the leaderboard)
ACTIVE_DAYS = 30
GCS_REPLAY_BUCKET = "openhex-replays"
