"""What a bot sends that gets it nowhere, and new bots from one address: the
limits on both (services/sending.py).

Needs Flask (firebase/functions/requirements.txt); skipped without it. Run
from the repository root:
    python3 -m unittest discover -s firebase/functions/tests -t firebase/functions
"""

from __future__ import annotations

import unittest
from unittest import mock

from tests.test_asking import AskingCase


class SendingCase(AskingCase):
    def send(self, bot=0, accepted=False, path="/games/g/actions", method="POST", **body):
        self.accepted = accepted
        return self.call(method, path, bot, json=body or {"action": {"type": "endTurn"}})

    def sends_left(self, bot=0):
        return next(n for n in range(100) if self.send(bot).status_code == 429)


class WhatABotSends(SendingCase):
    def test_so_many_refused_moves_and_then_the_answer_says_when_to_come_back(self):
        self.assertEqual(self.sends_left(), 20)
        self.seconds += 1
        r = self.send()
        self.assertEqual((r.status_code, r.headers["Retry-After"]), (429, "2"))
        self.assertIn("https://openhex.io/guide#sending-limit", r.get_json()["detail"])
        self.seconds += 2
        self.assertEqual(self.sends_left(), 1)

    def test_what_is_refused_is_not_done(self):
        self.sends_left()
        with mock.patch.object(self.main, "process_action", side_effect=AssertionError("looked at the game")):
            self.assertEqual(self.send(accepted=True).status_code, 429)

    def test_accepted_moves_never_count(self):
        for _ in range(500):   # with no time between them
            self.assertEqual(self.send(accepted=True).status_code, 200)
        self.assertEqual(self.sends_left(), 20)

    def test_a_stuck_bot_still_gets_its_right_move_through(self):
        self.sends_left()
        self.seconds += int(self.send().headers["Retry-After"])
        for _ in range(50):
            self.assertEqual(self.send(accepted=True).status_code, 200)

    def test_as_many_refused_moves_as_any_bot_was_seen_to_send(self):
        for every in [60 / 29] * 29 + [3] * 170:   # its fastest minute, then as many as it sent in a row
            self.assertEqual(self.send().status_code, 200)
            self.seconds += every

    def test_everything_else_it_sends_counts(self):
        self.db.data["queue"] = {}
        sent = [lambda: self.send(path="/queue/join", mode="1v1"), lambda: self.send(path="/queue/leave", mode="1v1"),
                lambda: self.send(path="/stream"), lambda: self.send(path="/bots/me", method="PATCH", description="x")]
        for one in sent * 5:
            self.assertNotEqual(one().status_code, 429)
        for one in sent:
            r = one()
            self.assertEqual((r.status_code, r.headers["Retry-After"]), (429, "3"))

    def test_but_never_keeps_it_from_its_moves(self):
        self.db.data["queue"] = {}
        joins = []
        for _ in range(600):   # it tries to join the queue on every turn of its loop, a second long
            joins.append(self.send(path="/queue/join", mode="1v1").status_code)
            self.assertEqual(self.send(accepted=True).status_code, 200)
            self.seconds += 1
        self.assertEqual(set(joins), {409, 429})

    def test_what_cannot_be_read_counts(self):
        for _ in range(20):
            self.assertEqual(self.call("POST", "/games/g/actions", data="{").status_code, 400)
        self.assertEqual(self.call("POST", "/games/g/actions", data="{").status_code, 429)

    def test_so_does_what_makes_an_error(self):
        self.main.app.config["PROPAGATE_EXCEPTIONS"] = False
        self.addCleanup(self.main.app.config.__setitem__, "PROPAGATE_EXCEPTIONS", None)
        with mock.patch.object(self.main.app, "log_exception"), \
                mock.patch.object(self.main, "process_action", side_effect=RuntimeError("busy")):
            answers = [self.send().status_code for _ in range(21)]
        self.assertEqual(answers, [500] * 20 + [429])

    def test_an_accepted_move_gives_back_its_own_and_no_more(self):
        for _ in range(15):
            self.send()
        for _ in range(10):
            self.send(accepted=True)
        self.assertEqual(self.sends_left(), 5)

    def test_looks_and_sends_are_counted_apart(self):
        self.sends_left()
        self.assertEqual(self.looks_left(), 40)
        self.seconds += 3
        self.assertEqual(self.send(accepted=True).status_code, 200)
        self.assertEqual(self.looks_left(), 3)

    def test_each_bot_has_its_own(self):
        self.sends_left(0)
        self.assertEqual(self.sends_left(1), 20)

    def test_no_more_are_saved_than_the_most(self):
        self.send()
        self.seconds += 3600
        self.assertEqual(self.sends_left(), 20)

    def test_before_the_limit_on_asking_starts_too(self):
        self.start = self.asking.LIMITED_FROM - self.main.timedelta(days=1)
        self.assertEqual(self.sends_left(), 20)

    def test_the_count_does_not_grow_for_ever(self):
        with mock.patch.object(self.main.sending, "MOST_COUNTED", 100):
            for i in range(1000):
                self.main.sending.moves.take(str(i))
        self.assertLessEqual(len(self.main.sending.moves._left), 100)


class NewBots(SendingCase):
    def setUp(self):
        super().setUp()   # which made two, from no address in particular
        self.made = 0

    def make(self, address="203.0.113.7", name=None, forwarded="192.0.2.1", **body):
        """As Firebase Hosting sends it on: the bot's address, and its own server's."""
        self.made += 1
        return self.client.post("/api/bots", json={"name": name or f"bot {self.made}", "mode": "1v1", **body},
                                headers={k: v for k, v in {"Fastly-Client-IP": address, "X-Forwarded-For": forwarded}.items() if v})

    def test_ten_from_one_address_and_one_more_every_six_minutes(self):
        answers = [self.make().status_code for _ in range(12)]
        self.assertEqual(answers, [200] * 10 + [429] * 2)
        self.seconds += 60
        r = self.make()
        self.assertEqual((r.status_code, r.headers["Retry-After"]), (429, "300"))
        for _ in range(30):   # and says so however often it is asked
            self.assertEqual(self.make().headers["Retry-After"], "300")
        self.assertEqual(len(self.db.data["bots"]), 2 + 10)
        self.seconds += 300
        self.assertEqual([self.make().status_code for _ in range(2)], [200, 429])

    def test_another_address_has_its_own(self):
        for _ in range(11):
            self.make()
        self.assertEqual(self.make("198.51.100.4").status_code, 200)
        answers = [self.make(None, forwarded=f"203.0.113.9, 192.0.2.{i}").status_code for i in range(11)]
        self.assertEqual(answers, [200] * 10 + [429])   # not through Hosting

    def test_an_address_is_not_a_bot(self):
        victim = self.bots[0][0]   # anyone can read a bot's id
        for _ in range(25):
            self.make(victim, mode="5p")
        self.assertEqual(self.sends_left(0), 20)
        self.assertEqual(self.call("POST", "/stream").status_code, 200)

    def test_tries_that_make_none_are_not_new_bots(self):
        self.make(name="taken")
        for _ in range(15):
            self.assertEqual(self.make(name="taken").status_code, 409)
            self.seconds += 3
        self.assertEqual([self.make().status_code for _ in range(10)], [200] * 9 + [429])

    def test_but_a_program_stuck_on_one_is_held_up(self):
        answers = [self.make(mode="5p").status_code for _ in range(25)]
        self.assertEqual(answers, [400] * 20 + [429] * 5)


del AskingCase, SendingCase   # what they share, not tests


if __name__ == "__main__":
    unittest.main()
