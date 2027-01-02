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
        assert op in ("==", "array_contains", ">=")
        return _Query(self._store, self._filters + ((field, op, value),), self._limit)

    def select(self, fields):
        return self   # whole documents will do

    def limit(self, n):
        return _Query(self._store, self._filters, n)

    def order_by(self, field, direction=None):
        return self   # documents come back in insertion order

    def stream(self):
        def match(data, field, op, value):
            if op == ">=":
                return data.get(field) is not None and data[field] >= value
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
        self.main._answers.clear()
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


@unittest.skipUnless(flask, "needs Flask")
class ReadsOfEveryBotTest(unittest.TestCase):
    """The leaderboard and the website's list of bots are remembered for a while."""

    @classmethod
    def setUpClass(cls):
        cls.main = _import_main()

    def setUp(self):
        self.db = _FakeDb()
        self.clock = 1000.0
        self.main._answers.clear()
        self.client = self.main.app.test_client()
        for patch in (mock.patch.object(self.main, "_get_db", return_value=self.db),
                      mock.patch.object(self.main.time, "monotonic", lambda: self.clock)):
            patch.start()
            self.addCleanup(patch.stop)
        self.bot("a", 1600.0, rank=1)

    def bot(self, bot_id, elo, rank=None):
        self.db.collection("bots").document(bot_id).set(
            {"name": bot_id, "mode": "4p", "elo4p": elo, "rank4p": rank, "apiKeyHash": "secret", "games4p": 3})

    def names(self, path):
        body = self.client.get(path).get_json()
        return [b["name"] for b in (body["entries"] if isinstance(body, dict) else body)]

    def test_kept_and_then_read_again(self):
        for path, seconds in (("/api/leaderboard/4p", self.main.LEADERBOARD_SECONDS),
                              ("/api/site/bots", self.main.SITE_BOTS_SECONDS)):
            self.db.data["bots"].pop("b", None)
            self.assertEqual(self.names(path), ["a"])
            self.bot("b", 1500.0)
            self.clock += seconds - 1
            self.assertEqual(self.names(path), ["a"])
            self.clock += 1
            self.assertEqual(self.names(path), ["a", "b"])

    def test_each_mode_and_limit_gets_its_own_answer(self):
        self.bot("b", 1500.0)
        self.assertEqual(self.names("/api/leaderboard/4p?limit=1"), ["a"])
        self.assertEqual(self.names("/api/leaderboard/4p"), ["a", "b"])
        self.assertEqual(self.names("/api/leaderboard/1v1"), [])

    def test_a_failed_read_is_not_kept(self):
        with mock.patch.object(self.main, "_get_db", side_effect=RuntimeError):
            self.assertEqual(self.client.get("/api/site/bots").status_code, 500)
        self.assertEqual(self.names("/api/site/bots"), ["a"])

    def test_the_site_gets_only_what_it_shows(self):
        r = self.client.get("/api/site/bots")
        self.assertEqual(r.get_json(), [{"id": "a", "name": "a", "mode": "4p", "elo4p": 1600.0, "rank4p": 1, "games4p": 3}])
        self.assertEqual(r.headers["Cache-Control"], "public, max-age=60")


if __name__ == "__main__":
    unittest.main()
