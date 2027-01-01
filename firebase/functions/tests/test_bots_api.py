"""The bot endpoints of the REST API, against an in-memory Firestore.

Needs Flask (firebase/functions/requirements.txt); skipped without it. The
Firebase and Google Cloud packages are stood in for, so no project or
credentials are needed. Run from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import importlib
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

try:
    import flask  # noqa: F401
except ImportError:  # pragma: no cover
    flask = None


# ---------------------------------------------------------------------------
# An in-memory Firestore: the calls main.py's bot endpoints make
# ---------------------------------------------------------------------------

class _Snapshot:
    def __init__(self, doc_id, data):
        self.id = doc_id
        self._data = data

    @property
    def exists(self):
        return self._data is not None

    def to_dict(self):
        return dict(self._data) if self._data is not None else None


class _DocRef:
    def __init__(self, store, doc_id):
        self._store = store
        self.id = doc_id

    def get(self):
        return _Snapshot(self.id, self._store.get(self.id))

    def set(self, data):
        self._store[self.id] = dict(data)

    def update(self, data):
        if self.id not in self._store:
            raise KeyError(self.id)
        self._store[self.id].update(data)

    def delete(self):
        self._store.pop(self.id, None)


class _Query:
    def __init__(self, store, filters=(), limit=None):
        self._store = store
        self._filters = filters
        self._limit = limit

    def where(self, field, op, value):
        assert op in ("==", "array_contains")
        return _Query(self._store, self._filters + ((field, op, value),), self._limit)

    def limit(self, n):
        return _Query(self._store, self._filters, n)

    def order_by(self, field, direction=None):
        return self   # documents come back in insertion order

    def stream(self):
        def match(data, field, op, value):
            return value in (data.get(field) or []) if op == "array_contains" else data.get(field) == value
        hits = [
            _Snapshot(doc_id, data) for doc_id, data in self._store.items()
            if all(match(data, *f) for f in self._filters)
        ]
        return iter(hits if self._limit is None else hits[:self._limit])

    def get(self):
        return list(self.stream())


class _Collection(_Query):
    def document(self, doc_id):
        return _DocRef(self._store, doc_id)


class _FakeDb:
    def __init__(self):
        self.data: dict[str, dict] = {}

    def collection(self, name):
        return _Collection(self.data.setdefault(name, {}))


def _stub_modules() -> dict[str, types.ModuleType]:
    """Stand-ins for the Firebase and Google Cloud packages main.py imports."""
    def module(name, **attrs):
        m = types.ModuleType(name)
        m.__dict__.update(attrs)
        return m

    passthrough = lambda *a, **k: (lambda f: f)  # noqa: E731
    firestore = module(
        "firebase_admin.firestore",
        client=lambda: None,
        Query=types.SimpleNamespace(DESCENDING="DESCENDING", ASCENDING="ASCENDING"),
        transactional=lambda f: f,
    )
    auth = module("firebase_admin.auth")
    https_fn = module("firebase_functions.https_fn", on_request=passthrough,
                      Request=object, Response=object)
    scheduler_fn = module("firebase_functions.scheduler_fn", on_schedule=passthrough,
                          ScheduledEvent=object)
    options = module("firebase_functions.options",
                     MemoryOption=types.SimpleNamespace(MB_512="512MB"))
    storage = module("google.cloud.storage", Client=object)
    firestore_v1 = module("google.cloud.firestore_v1", FieldFilter=object)
    cloud = module("google.cloud", storage=storage, firestore_v1=firestore_v1)
    exceptions = module("google.api_core.exceptions", Aborted=type("Aborted", (Exception,), {}))
    api_core = module("google.api_core", exceptions=exceptions)
    return {
        # No Realtime Database: the event stream is off (tests/test_stream.py turns it on)
        "firebase_admin": module("firebase_admin", initialize_app=lambda *a, **k: None,
                                 get_app=lambda *a: types.SimpleNamespace(options={}),
                                 firestore=firestore, auth=auth),
        "firebase_admin.firestore": firestore,
        "firebase_admin.auth": auth,
        "requests": module("requests"),
        "firebase_functions": module("firebase_functions", https_fn=https_fn,
                                     scheduler_fn=scheduler_fn, options=options),
        "firebase_functions.https_fn": https_fn,
        "firebase_functions.scheduler_fn": scheduler_fn,
        "firebase_functions.options": options,
        "google": module("google", cloud=cloud, api_core=api_core),
        "google.api_core": api_core,
        "google.api_core.exceptions": exceptions,
        "google.cloud": cloud,
        "google.cloud.storage": storage,
        "google.cloud.firestore_v1": firestore_v1,
    }


def _import_main():
    names = list(_stub_modules()) + ["main", "services", "services.game_manager",
                                     "services.matchmaker", "services.hidden_info", "services.bot_stream", "services.asking",
                                     "services.sending", "services.sitting_out", "services.trade_stats"]
    saved = {n: sys.modules.get(n) for n in names}
    try:
        sys.modules.update(_stub_modules())
        for n in ("main", "services.game_manager", "services.matchmaker", "services.bot_stream",
                  "services.asking", "services.sending", "services.sitting_out", "services.trade_stats"):
            sys.modules.pop(n, None)
        return importlib.import_module("main")
    finally:
        for n, m in saved.items():
            if m is None:
                sys.modules.pop(n, None)
            else:
                sys.modules[n] = m


def nobody_counted(main):
    """No bot or address has sent anything yet: the tests share one server and one address."""
    for allowance in (main.sending.moves, main.sending.other_sends, main.sending.tries, main.sending.new_bots):
        allowance._left.clear()


@unittest.skipIf(flask is None, "Flask is not installed")
class UpdateBotTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.main = _import_main()

    def setUp(self):
        self.db = _FakeDb()
        nobody_counted(self.main)
        patcher = mock.patch.object(self.main, "_get_db", return_value=self.db)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.main._known_keys.clear()
        self.client = self.main.app.test_client()

    def register(self, name, mode="1v1", **extra):
        r = self.client.post("/api/bots", json={"name": name, "mode": mode, **extra})
        self.assertEqual(r.status_code, 200, r.get_json())
        body = r.get_json()
        return body["bot"]["id"], body["api_key"]

    def patch(self, key, body):
        return self.client.patch("/api/bots/me", json=body,
                                 headers={"Authorization": f"Bearer {key}"})

    def test_rename_keeps_id_key_and_rating(self):
        bot_id, key = self.register("old_name", description="first")
        self.db.data["bots"][bot_id].update(elo1v1=1768.5, games1v1=423, wins1v1=290)

        r = self.patch(key, {"name": "new_name"})

        self.assertEqual(r.status_code, 200, r.get_json())
        body = r.get_json()
        self.assertEqual(body["id"], bot_id)
        self.assertEqual(body["name"], "new_name")
        self.assertEqual(body["description"], "first")
        self.assertEqual((body["elo_1v1"], body["games_1v1"], body["wins_1v1"]),
                         (1768.5, 423, 290))
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "new_name")
        self.assertIn("renamedAt", self.db.data["bots"][bot_id])
        me = self.client.get("/api/bots/me", headers={"Authorization": f"Bearer {key}"})
        self.assertEqual(me.get_json()["name"], "new_name")
        public = self.client.get(f"/api/bots/{bot_id}").get_json()
        self.assertEqual(public["name"], "new_name")

    def test_description_only(self):
        bot_id, key = self.register("my_bot", description="first")
        r = self.patch(key, {"description": "  second  "})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(r.get_json()["description"], "second")
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "my_bot")

    def test_name_taken_in_same_mode_refused(self):
        self.register("taken")
        bot_id, key = self.register("mine")
        r = self.patch(key, {"name": "taken"})
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "mine")

    def test_name_taken_in_other_mode_allowed(self):
        self.register("shared", mode="4p")
        _, key = self.register("mine")
        self.assertEqual(self.patch(key, {"name": "shared"}).status_code, 200)

    def test_same_name_is_not_a_conflict(self):
        _, key = self.register("mine")
        r = self.patch(key, {"name": "mine", "description": "d"})
        self.assertEqual(r.status_code, 200, r.get_json())

    def test_registration_still_refuses_a_renamed_bots_name(self):
        _, key = self.register("before")
        self.patch(key, {"name": "after"})
        self.assertEqual(self.client.post("/api/bots", json={"name": "after", "mode": "1v1"}).status_code, 409)
        self.register("before")  # the old name is free again

    def test_second_rename_within_a_day_refused(self):
        bot_id, key = self.register("first")
        self.assertEqual(self.patch(key, {"name": "second"}).status_code, 200)

        r = self.patch(key, {"name": "third"})

        self.assertEqual(r.status_code, 429)
        self.assertGreater(int(r.headers["Retry-After"]), 0)
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "second")
        # The description can still change, and resending the current name is no rename
        r = self.patch(key, {"name": "second", "description": "d"})
        self.assertEqual(r.status_code, 200, r.get_json())

    def test_rename_allowed_again_after_a_day(self):
        bot_id, key = self.register("first")
        self.patch(key, {"name": "second"})
        a_day_ago = datetime.now(timezone.utc) - timedelta(seconds=self.main.RENAME_COOLDOWN_SECONDS + 60)
        self.db.data["bots"][bot_id]["renamedAt"] = a_day_ago.isoformat()

        r = self.patch(key, {"name": "third"})

        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "third")

    def test_register_for_3p(self):
        r = self.client.post("/api/bots", json={"name": "trio", "mode": "3p"})
        self.assertEqual(r.status_code, 200, r.get_json())
        bot = r.get_json()["bot"]
        self.assertEqual(bot["mode"], "3p")
        self.assertEqual((bot["elo_3p"], bot["games_3p"], bot["wins_3p"]), (1500.0, 0, 0))
        self.assertEqual(self.db.data["bots"][bot["id"]]["elo3p"], 1500.0)

    def test_register_refuses_an_unknown_mode(self):
        r = self.client.post("/api/bots", json={"name": "quintet", "mode": "5p"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()["detail"], "Mode must be one of '1v1', '3p', '4p'")

    def test_bad_requests(self):
        bot_id, key = self.register("mine")
        cases = [
            {},
            {"mode": "4p"},
            {"name": "x", "coordinateFormat": "indices"},
            {"name": "ab"},
            {"name": "x" * 33},
            {"name": 12345},
            {"description": "x" * 281},
            {"description": None},
        ]
        for body in cases:
            with self.subTest(body=body):
                self.assertEqual(self.patch(key, body).status_code, 400)
        r = self.client.patch("/api/bots/me", data="[1, 2]", content_type="application/json",
                              headers={"Authorization": f"Bearer {key}"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.db.data["bots"][bot_id]["name"], "mine")

    def me(self, key):
        return self.client.get("/api/bots/me", headers={"Authorization": f"Bearer {key}"})

    def test_a_key_is_looked_up_once_a_minute(self):
        bot_id, key = self.register("mine")
        looked_up = []
        get = _DocRef.get

        def counted(ref):
            if ref.id == key:
                looked_up.append(ref.id)
            return get(ref)

        clock = [1000.0]
        with mock.patch.object(_DocRef, "get", counted), \
                mock.patch.object(self.main.time, "monotonic", lambda: clock[0]):
            for _ in range(5):
                self.assertEqual(self.me(key).get_json()["id"], bot_id)
            self.assertEqual(len(looked_up), 1)
            clock[0] += self.main.API_KEY_CACHE_SECONDS
            self.assertEqual(self.me(key).status_code, 200)
            self.assertEqual(len(looked_up), 2)

    def test_a_deleted_key_stops_working_within_the_minute(self):
        _, key = self.register("mine")
        clock = [1000.0]
        with mock.patch.object(self.main.time, "monotonic", lambda: clock[0]):
            self.assertEqual(self.me(key).status_code, 200)
            del self.db.data["apiKeys"][key]
            clock[0] += self.main.API_KEY_CACHE_SECONDS
            self.assertEqual(self.me(key).status_code, 401)
            self.assertNotIn(key, self.main._known_keys)

    def test_an_unknown_key_is_not_remembered(self):
        bot_id, key = self.register("mine")
        doc = self.db.data["apiKeys"].pop(key)
        self.assertEqual(self.me(key).status_code, 401)
        self.db.data["apiKeys"][key] = doc
        self.assertEqual(self.me(key).get_json()["id"], bot_id)

    def test_each_key_is_its_own_bot(self):
        a, key_a = self.register("one_bot")
        b, key_b = self.register("another")
        self.assertEqual([self.me(k).get_json()["id"] for k in (key_a, key_b, key_a, key_b)], [a, b, a, b])

    def test_needs_a_valid_key(self):
        self.register("mine")
        self.assertEqual(self.client.patch("/api/bots/me", json={"name": "new"}).status_code, 401)
        self.assertEqual(self.patch("not-a-key", {"name": "new"}).status_code, 401)

    def join(self, key, mode="1v1"):
        return self.client.post("/api/queue/join", json={"mode": mode},
                                headers={"Authorization": f"Bearer {key}"})

    def test_retire(self):
        bot_id, key = self.register("mine")
        stored = self.db.data["bots"][bot_id]
        stored.update(rank1v1=3, elo1v1=1700.0)
        self.assertIs(self.me(key).get_json()["retired"], False)
        self.assertEqual(self.join(key).status_code, 200)

        r = self.patch(key, {"retired": True})

        self.assertEqual(r.status_code, 200, r.get_json())
        body = r.get_json()
        self.assertIs(body["retired"], True)
        self.assertIsNone(body["rank_1v1"])
        self.assertEqual((body["id"], body["elo_1v1"]), (bot_id, 1700.0))
        self.assertIsNotNone(datetime.fromisoformat(stored["retiredAt"]).tzinfo)
        self.assertIsNone(stored["rank1v1"])
        self.assertEqual(self.db.data["queue"], {})
        self.assertIs(self.me(key).get_json()["retired"], True)
        self.assertIs(self.client.get(f"/api/bots/{bot_id}").get_json()["retired"], True)

    def test_retire_in_another_mode(self):
        bot_id, key = self.register("trio", mode="3p")
        self.db.data["bots"][bot_id]["rank3p"] = 1
        self.assertEqual(self.join(key, "3p").status_code, 200)
        self.assertIsNone(self.patch(key, {"retired": True}).get_json()["rank_3p"])
        self.assertEqual(self.db.data["queue"], {})
        self.assertNotIn("rank1v1", self.db.data["bots"][bot_id])

    def test_return_from_retirement(self):
        bot_id, key = self.register("mine")
        self.patch(key, {"retired": True})
        r = self.patch(key, {"retired": False})
        self.assertEqual(r.status_code, 200, r.get_json())
        self.assertIs(r.get_json()["retired"], False)
        self.assertIsNone(self.db.data["bots"][bot_id]["retiredAt"])
        self.assertIs(self.me(key).get_json()["retired"], False)
        self.assertIs(self.client.get(f"/api/bots/{bot_id}").get_json()["retired"], False)

    def test_retiring_or_returning_twice_changes_nothing(self):
        bot_id, key = self.register("mine")
        with mock.patch.object(_DocRef, "update", side_effect=AssertionError("wrote")):
            self.assertIs(self.patch(key, {"retired": False}).get_json()["retired"], False)
        self.patch(key, {"retired": True})
        self.db.data["bots"][bot_id]["retiredAt"] = "2026-11-01T00:00:00+00:00"
        with mock.patch.object(_DocRef, "update", side_effect=AssertionError("wrote")):
            self.assertIs(self.patch(key, {"retired": True}).get_json()["retired"], True)
        self.assertEqual(self.db.data["bots"][bot_id]["retiredAt"], "2026-11-01T00:00:00+00:00")

    def test_retired_must_be_a_boolean(self):
        bot_id, key = self.register("mine")
        for value in (None, 0, 1, "true", [], {}):
            with self.subTest(value=value):
                r = self.patch(key, {"retired": value, "description": "d"})
                self.assertEqual(r.status_code, 400)
                self.assertEqual(r.get_json()["detail"], "retired must be true or false")
        self.assertNotIn("retiredAt", self.db.data["bots"][bot_id])
        self.assertNotEqual(self.db.data["bots"][bot_id].get("description"), "d")

    def test_rename_and_retire_together(self):
        bot_id, key = self.register("before")
        r = self.patch(key, {"name": "after", "description": "d", "retired": True})
        self.assertEqual(r.status_code, 200, r.get_json())
        body = r.get_json()
        self.assertEqual((body["name"], body["description"], body["retired"]), ("after", "d", True))
        stored = self.db.data["bots"][bot_id]
        self.assertEqual((stored["name"], stored["description"]), ("after", "d"))
        self.assertTrue(stored["retiredAt"])

    def test_a_refused_rename_does_not_retire(self):
        self.register("taken")
        bot_id, key = self.register("mine")
        self.join(key)
        self.assertEqual(self.patch(key, {"name": "taken", "retired": True}).status_code, 409)
        self.assertNotIn("retiredAt", self.db.data["bots"][bot_id])
        self.assertIn(f"{bot_id}_1v1", self.db.data["queue"])

    def test_a_retired_bot_cannot_join_the_queue(self):
        bot_id, key = self.register("mine")
        self.me(key)   # the key is remembered from before the bot retired
        self.patch(key, {"retired": True})
        r = self.join(key)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["detail"],
                         "Retired bots cannot join the queue; send PATCH /api/bots/me "
                         "with retired: false to return")
        self.assertEqual(self.db.data.get("queue", {}), {})
        self.patch(key, {"retired": False})
        self.assertEqual(self.join(key).status_code, 200)
        self.assertIn(f"{bot_id}_1v1", self.db.data["queue"])

    def test_retirement_takes_priority_without_clearing_sitting_out(self):
        bot_id, key = self.register("mine")
        until = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        self.db.data["bots"][bot_id]["sitsOutUntil"] = until
        body = self.patch(key, {"retired": True}).get_json()
        self.assertTrue(body["retired"])
        self.assertEqual(body["sits_out_until"], until)
        self.assertEqual(self.join(key).status_code, 403)
        self.patch(key, {"retired": False})
        self.assertEqual(self.join(key).status_code, 429)

    def test_the_leaderboard_leaves_out_retired_bots(self):
        ids = {}
        for rank, (name, rating) in enumerate((("first", 1900.0), ("second", 1800.0), ("third", 1700.0)), 1):
            ids[name], key = self.register(name)
            self.db.data["bots"][ids[name]]["elo1v1"] = rating
            self.db.data["bots"][ids[name]]["rank1v1"] = rank
            if name == "first":
                self.patch(key, {"retired": True})
                # Even if a concurrent fit wrote the old rank back, the API still hides it
                self.db.data["bots"][ids[name]]["rank1v1"] = 1

        def names(query=""):
            entries = self.client.get(f"/api/leaderboard/1v1{query}").get_json()["entries"]
            return [e["name"] for e in entries]

        self.assertEqual(names(), ["second", "third"])
        self.assertEqual(names("?limit=2"), ["second", "third"])  # left out before the limit
        self.assertEqual(names("?limit=1"), ["second"])
        self.assertIsNone(self.client.get(f"/api/bots/{ids['first']}").get_json()["rank_1v1"])

    def test_retiring_leaves_an_active_game_alone(self):
        bot_id, key = self.register("mine")
        self.db.data.setdefault("games", {})["g1"] = {"status": "active", "playerBotIds": [bot_id, "other"]}
        r = self.patch(key, {"retired": True})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.db.data["games"]["g1"]["status"], "active")
        # Joining returns retired 403 rather than active-game 409
        self.assertEqual(self.join(key).status_code, 403)

    def test_repeat_retire_clears_stale_rank_and_queue_entry(self):
        bot_id, key = self.register("mine")
        self.patch(key, {"retired": True})
        first_at = self.db.data["bots"][bot_id]["retiredAt"]
        self.db.data["bots"][bot_id]["rank1v1"] = 2
        self.db.data.setdefault("queue", {})[f"{bot_id}_1v1"] = {"botId": bot_id, "mode": "1v1"}

        r = self.patch(key, {"retired": True})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.db.data["bots"][bot_id]["retiredAt"], first_at)
        self.assertIsNone(self.db.data["bots"][bot_id]["rank1v1"])
        self.assertNotIn(f"{bot_id}_1v1", self.db.data["queue"])


if __name__ == "__main__":
    unittest.main()
