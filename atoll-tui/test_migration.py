import unittest
from contextlib import contextmanager
from copy import deepcopy
from threading import Event, RLock
from types import SimpleNamespace
from unittest.mock import Mock

from migration import INSTANCE_DOCUMENT, Migration


OLD = "old.example"
NEW = "new.example"
OTHER = "other.example"


def document(domain, **fields):
    return {"atoll": 1, "domain": domain, **fields}


class FakeInstance:
    domain = "reader.example"

    def __init__(self):
        self.lock = RLock()
        self.stop = Event()
        self.data = {"following": {OLD: ""}, "blocked": [], "groups": {"birds": {}}}
        self.federation = SimpleNamespace(get_public=Mock(side_effect=self.lookup))
        self.profiles = {
            OLD: document(OLD, moved_to=NEW),
            NEW: document(NEW, moved_from=[OLD]),
        }
        self.action = Mock(side_effect=self.follow)

    def lookup(self, url, timeout):
        if url.startswith("https://") and url.endswith(INSTANCE_DOCUMENT):
            result = self.profiles.get(url[len("https://"):-len(INSTANCE_DOCUMENT)])
            if isinstance(result, Exception):
                raise result
            if result is not None:
                return 200, result
        return 404, {}

    def follow(self, request):
        assert request["action"] == "follow"
        self.data["following"][request["domain"]] = "public" if request["public"] else ""
        return f"Following {request['domain']}"

    def snapshot(self):
        with self.lock:
            return deepcopy(self.data)

    @contextmanager
    def change(self):
        with self.lock:
            yield


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.instance = FakeInstance()
        self.migration = Migration(self.instance)

    def refresh(self):
        self.migration.refresh(self.instance.snapshot()["following"])
        return self.migration.state(self.instance.snapshot())["offers"]

    def test_optional_profile_fields_and_withdrawals(self):
        self.assertEqual(self.migration.profile_fields(), {})
        self.migration.action("migration-set", {"domain": NEW})
        self.migration.action("migration-confirm", {"domain": OLD})
        self.assertEqual(
            self.migration.profile_fields(),
            {"moved_to": NEW, "moved_from": [OLD]},
        )
        self.migration.action("migration-set", {"domain": ""})
        self.migration.action("migration-revoke", {"domain": OLD})
        self.assertEqual(self.migration.profile_fields(), {})

    def test_both_domains_must_confirm_and_match(self):
        self.assertEqual(self.refresh(), {OLD: NEW})
        for invalid in (
            document(NEW),
            document(NEW, moved_from=OLD),
            document(NEW, moved_from=[OTHER]),
            document(OTHER, moved_from=[OLD]),
            document(NEW, moved_from=[OLD], moved_to=OLD),
            {**document(NEW, moved_from=[OLD]), "atoll": True},
            OSError("temporarily offline"),
        ):
            with self.subTest(invalid=invalid):
                self.instance.profiles[NEW] = invalid
                self.assertEqual(self.refresh(), {})

    def test_blocked_destination_is_not_contacted(self):
        self.instance.data["blocked"].append(NEW)
        self.assertEqual(self.refresh(), {})
        self.instance.federation.get_public.assert_called_once_with(
            f"https://{OLD}{INSTANCE_DOCUMENT}", timeout=5,
        )

    def test_live_check_rejects_stale_offer_and_does_not_follow(self):
        self.assertEqual(self.refresh(), {OLD: NEW})
        self.instance.profiles[OLD] = document(OLD, moved_to=OTHER)
        self.instance.profiles[OTHER] = document(OTHER, moved_from=[OLD])
        with self.assertRaisesRegex(ValueError, "no longer be confirmed"):
            self.migration.action("migration-follow", {"domain": OLD, "destination": NEW})
        self.instance.action.assert_not_called()
        self.assertEqual(self.migration.state(self.instance.snapshot())["offers"], {})

    def test_follow_success_keeps_old_follow_and_groups(self):
        self.assertEqual(self.refresh(), {OLD: NEW})
        self.instance.federation.get_public.reset_mock()
        self.assertEqual(
            self.migration.action("migration-follow", {"domain": OLD, "public": True}),
            f"Following {NEW}",
        )
        self.assertEqual(self.instance.federation.get_public.call_count, 2)
        self.instance.action.assert_called_once_with({"action": "follow", "domain": NEW, "public": True})
        self.assertEqual(self.instance.data["following"], {OLD: "", NEW: "public"})
        self.assertEqual(self.instance.data["groups"], {"birds": {}})
        self.assertEqual(self.migration.state(self.instance.snapshot())["offers"], {})

    def test_local_actions_reject_self_or_reciprocal_moves(self):
        with self.assertRaisesRegex(ValueError, "another lowercase DNS domain"):
            self.migration.action("migration-set", {"domain": self.instance.domain})
        self.migration.action("migration-confirm", {"domain": OLD})
        with self.assertRaisesRegex(ValueError, "cannot point back"):
            self.migration.action("migration-set", {"domain": OLD})
        self.migration.action("migration-set", {"domain": NEW})
        with self.assertRaisesRegex(ValueError, "announced a move to this domain"):
            self.migration.action("migration-confirm", {"domain": NEW})

    def test_shutdown_skips_refresh_without_erasing_offers(self):
        self.assertEqual(self.refresh(), {OLD: NEW})
        self.instance.federation.get_public.reset_mock()
        self.instance.stop.set()
        self.assertEqual(self.refresh(), {OLD: NEW})
        self.instance.federation.get_public.assert_not_called()
