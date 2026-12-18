import http.client
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from atoll import arguments
from server import AtollHTTPServer, GroupUnavailable, Instance, InvalidAction, missing, validated_item


class InstanceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name)
        self.instance = Instance(self.path, "alice.example", "Alice")

    def post(self, text, **fields):
        message = self.instance.action({"action": "post", "text": text, **fields})
        url = message.removeprefix("Published ")
        return next(post for post in self.instance.state()["posts"] if post["url"] == url)

    def test_direct_post_and_tombstone_are_audience_scoped(self):
        post = self.post("Private", visibility="direct", domains=["bob.example"])
        identifier = post["id"]
        self.assertIsNone(self.instance.item(identifier, ""))
        self.assertIsNone(self.instance.item(identifier, "carol.example"))
        self.assertEqual(self.instance.item(identifier, "bob.example")["content_text"], "Private")

        self.instance.action({"action": "delete", "id": identifier})
        self.assertIsNone(self.instance.item(identifier, ""))
        self.assertEqual(self.instance.feed("bob.example", {})["items"], [])
        marker = self.instance.feed("bob.example", {"since": ["2000-01-01T00:00:00Z"]})["items"][0]
        self.assertEqual(marker["_atoll"], {"deleted": True})
        self.assertEqual(marker["content_text"], "")
        reopened = Instance(self.path, "alice.example", "Alice")
        self.assertEqual(reopened.item(identifier, "bob.example"), marker)
        self.assertEqual(reopened.token, self.instance.token)

    def test_custom_type_post_keeps_extension_type_and_tags(self):
        post = self.post(
            "https://routing.openstreetmap.de/example @bob.example",
            title="19 Dec 2026 motorbike ride",
            type="x-route",
            tags=["#motorbike", "Chiang Mai", "motorbike"],
        )
        self.assertEqual(post["_atoll"]["type"], "x-route")
        self.assertEqual(post["title"], "19 Dec 2026 motorbike ride")
        self.assertEqual(post["tags"], ["motorbike", "Chiang Mai"])
        self.assertIn({"rel": "mention", "url": "https://bob.example/"}, post["_atoll"]["refs"])
        self.instance.action({"action": "edit", "id": post["id"], "title": "Updated ride", "tags": ["#new"]})
        edited = next(item for item in self.instance.state()["posts"] if item["url"] == post["url"])
        self.assertEqual(edited["_atoll"]["type"], "x-route")
        self.assertEqual(edited["title"], "Updated ride")
        self.assertEqual(edited["tags"], ["new"])
        self.instance.action({"action": "edit", "id": post["id"], "text": "Updated body"})
        preserved = next(item for item in self.instance.state()["posts"] if item["url"] == post["url"])
        self.assertEqual(preserved["tags"], ["new"])
        self.instance.action({"action": "edit", "id": post["id"], "type": "", "tags": []})
        reset = next(item for item in self.instance.state()["posts"] if item["url"] == post["url"])
        self.assertEqual(reset["_atoll"]["type"], "article")
        self.assertNotIn("tags", reset)
        self.instance.action({"action": "delete", "id": post["id"]})
        self.assertNotIn("tags", self.instance.snapshot()["items"][post["id"]])
        explicit_note = self.post("Hello", title="Titled note", type="note")
        self.assertEqual(explicit_note["_atoll"]["type"], "note")
        self.instance.action({"action": "edit", "id": explicit_note["id"], "title": "Still a note", "text": "Updated"})
        edited_note = next(item for item in self.instance.state()["posts"] if item["url"] == explicit_note["url"])
        self.assertEqual(edited_note["_atoll"]["type"], "note")
        explicit_article = self.post("Hello", type="article")
        self.assertEqual(explicit_article["_atoll"]["type"], "article")
        self.instance.action({"action": "edit", "id": explicit_article["id"], "text": "Updated"})
        edited_article = next(item for item in self.instance.state()["posts"] if item["url"] == explicit_article["url"])
        self.assertEqual(edited_article["_atoll"]["type"], "article")
        with self.assertRaisesRegex(InvalidAction, "x-"):
            self.post("Hello", type="route")
        with self.assertRaisesRegex(InvalidAction, "Unicode"):
            self.post("Hello", tags=["\ud800"])
        trimmed = self.post("Hello", tags=["alpha " * 15])
        self.assertFalse(trimmed["tags"][0].endswith(" "))
        self.assertLessEqual(len(trimmed["tags"][0]), 60)

    def test_reply_accepts_extension_type_and_tags(self):
        parent = self.post("Parent")
        message = self.instance.action({
            "action": "reply", "url": parent["url"], "text": "Child", "type": "x-note", "tags": ["#child"],
        })
        url = message.removeprefix("Published ")
        reply = next(item for item in self.instance.state()["posts"] if item["url"] == url)
        self.assertEqual(reply["_atoll"]["type"], "x-note")
        self.assertEqual(reply["tags"], ["child"])

    def test_remote_item_keeps_at_most_ten_tags(self):
        item = validated_item("bob.example", {
            "id": "tagged", "content_text": "Hello", "date_published": "2026-01-01T00:00:00Z",
            "_atoll": {"type": "x-route"},
            "tags": ["#one", "ONE", 7, "\ud800"] + [f"tag{index}" for index in range(11)],
        })
        self.assertEqual(item["_atoll"]["type"], "x-route")
        self.assertEqual(item["tags"], ["one"] + [f"tag{index}" for index in range(9)])

    def test_public_group_post_requires_explicit_consent(self):
        self.instance.action({"action": "group-create", "slug": "birds", "name": "Birds", "visibility": "public"})
        url = "https://alice.example/groups/birds"
        with self.assertRaisesRegex(InvalidAction, "public"):
            self.post("Private", visibility="group", group=url, public=False)
        self.assertEqual(self.instance.state()["posts"], [])
        post = self.post("Public", visibility="group", group=url, public=True)
        self.assertEqual(self.instance.item(post["id"], "")["content_text"], "Public")

    def test_invalid_peer_data_does_not_interrupt_sync(self):
        url = "https://bob.example/groups/birds"
        with self.instance.change():
            self.instance.data["joined"][url] = {"id": url}
            self.instance.data["following"]["bob.example"] = ""
        group = {"id": url, "owner": "bob.example", "visibility": []}
        feed = {"items": [
            {"id": "invalid", "date_published": "0001-01-01T00:00:00+01:00"},
            {"id": "valid", "date_published": "2026-01-01T00:00:00Z"},
        ]}
        with patch.object(self.instance.federation, "get_public", return_value=(404, None)), \
                patch.object(self.instance.federation, "get", side_effect=[(200, group), (200, feed)]):
            self.instance.sync()
        self.assertEqual(self.instance.sync_errors, [f"Could not refresh group {url}"])
        self.assertEqual([post["id"] for post in self.instance.state()["posts"]], ["valid"])

    def test_private_group_revocation_removes_access_immediately(self):
        self.instance.action({"action": "group-create", "slug": "birds", "name": "Birds", "visibility": "private"})
        url = "https://alice.example/groups/birds"
        with self.instance.change():
            self.instance._add_member(self.instance.data["groups"]["birds"], "bob.example")
        post = self.post("Group post", visibility="group", group=url)
        self.assertIsNone(self.instance.group("birds", ""))
        self.assertIsNotNone(self.instance.item(post["id"], "bob.example"))
        source = "https://bob.example/posts/cached"
        cached = {"url": source, "_atoll": {"group": url}}
        with self.instance.change():
            self.instance.data["remote"][f"bob.example {url}"] = {"cached": cached}
            self.instance.data["threads"][source] = cached
        self.instance.action({"action": "group-remove", "group": url, "domain": "bob.example"})
        self.assertIsNone(self.instance.item(post["id"], "bob.example"))
        self.assertEqual(self.instance.snapshot()["remote"], {})
        self.assertEqual(self.instance.snapshot()["threads"], {})
        self.assertEqual(self.instance.feed("bob.example", {"group": [url]})["items"], [])

    def test_group_authority_404_discards_remote_group_cache(self):
        url = "https://bob.example/groups/birds"
        with self.instance.change():
            self.instance.data["joined"][url] = {"id": url}
            self.instance.data["remote"][f"bob.example {url}"] = {"cached": {}}
            self.instance.data["threads"]["https://bob.example/posts/cached"] = {"_atoll": {"group": url}}
        with patch.object(self.instance.federation, "get", return_value=(404, missing("group", "birds"))):
            self.instance.sync()
        self.assertEqual(self.instance.snapshot()["joined"], {})
        self.assertEqual(self.instance.snapshot()["remote"], {})
        self.assertEqual(self.instance.snapshot()["threads"], {})

    def test_restricted_disclosed_reaction_has_no_bearer_access(self):
        target = "https://bob.example/posts/target"
        parent = {
            "id": "target", "content_text": "Bob's post",
            "date_published": "2026-01-01T00:00:00Z", "_atoll": {"visibility": "restricted"},
        }
        with patch.object(self.instance.federation, "get", return_value=(200, parent)):
            self.instance.action({"action": "react", "url": target, "text": "🐦", "public": True})
        reaction = self.instance.state()["posts"][0]
        self.assertIsNone(self.instance.item(reaction["id"], ""))
        self.assertIsNone(self.instance.item(reaction["id"], "carol.example"))
        self.assertTrue(self.instance.item(reaction["id"], "bob.example")["_atoll"]["disclosed"])

    def test_upstream_compatible_mode_matches_upstream_access(self):
        args = arguments([
            "serve", "--data", str(self.path), "--domain", "alice.example", "--upstream-compatible",
        ])
        self.assertTrue(args.upstream_compatible)
        compatible = Instance(
            self.path / "compatible", "alice.example", "Alice", upstream_compatible=True,
        )
        content = b"\x89PNG\r\n\x1a\nimage"
        upload = compatible.media_store.upload(io.BytesIO(content), len(content), "Example.png")
        identifier = upload["id"]
        message = compatible.action({
            "action": "post", "text": "Private", "visibility": "direct",
            "domains": ["bob.example"], "attachments": [identifier],
        })
        url = message.removeprefix("Published ")
        post = next(post for post in compatible.state()["posts"] if post["url"] == url)
        for reader in ("", "carol.example"):
            file, _metadata = compatible.federation_media(post["id"], identifier, reader)
            with file:
                self.assertEqual(file.read(), content)

        target = "https://bob.example/posts/target"
        parent = {
            "id": "target", "content_text": "Bob's post",
            "date_published": "2026-01-01T00:00:00Z", "_atoll": {"visibility": "restricted"},
        }
        with patch.object(compatible.federation, "get", return_value=(200, parent)):
            compatible.action({"action": "react", "url": target, "text": "🐦", "public": True})
        reaction = next(
            post for post in compatible.state()["posts"]
            if any(ref["url"] == target for ref in post["_atoll"].get("refs", []))
        )
        self.assertEqual(compatible.item(reaction["id"], "carol.example")["content_text"], "🐦")

        private_target = "https://bob.example/posts/other"
        private_parent = {**parent, "id": "other"}
        with patch.object(compatible.federation, "get", return_value=(200, private_parent)):
            compatible.action({"action": "react", "url": private_target, "text": "🐦", "public": False})
        private_reaction = next(
            post for post in compatible.state()["posts"]
            if any(ref["url"] == private_target for ref in post["_atoll"].get("refs", []))
        )
        self.assertIsNone(compatible.item(private_reaction["id"], "carol.example"))

    def test_reaction_shortcodes_resolve_only_picker_emojis(self):
        target = "https://bob.example/posts/target"
        parent = {
            "id": "target", "content_text": "Bob's post",
            "date_published": "2026-01-01T00:00:00Z", "_atoll": {"visibility": "public"},
        }
        with patch.object(self.instance.federation, "get", return_value=(200, parent)):
            self.instance.action({"action": "react", "url": target, "text": ":tada:", "public": True})
            self.assertEqual(self.instance.state()["posts"][0]["content_text"], "🎉")

            self.instance.action({"action": "react", "url": target, "text": " :+1: ", "public": True})
            self.assertEqual(self.instance.state()["posts"][0]["content_text"], "👍")

            self.instance.action({"action": "react", "url": target, "text": ":HEART:", "public": True})
            self.assertEqual(self.instance.state()["posts"][0]["content_text"], "❤️")

            self.instance.action({"action": "react", "url": target, "text": "🚀", "public": True})
            self.assertEqual(self.instance.state()["posts"][0]["content_text"], "🚀")

            with self.assertRaises(InvalidAction):
                self.instance.action({"action": "react", "url": target, "text": ":rocket:", "public": True})

    def test_notification_retries_then_hides_verified_reply(self):
        target = self.post("Public")
        source = "https://bob.example/posts/reply"
        self.instance.accept_mention("bob.example", source, target["url"])
        key, pending = next(iter(self.instance.snapshot()["incoming"].items()))
        with patch.object(self.instance.federation, "get", side_effect=OSError):
            self.instance._receive_one(key, pending)
        retry = self.instance.snapshot()["incoming"][key]
        self.assertEqual(retry["tries"], 1)
        reply = {
            "id": "reply", "content_text": "Reply", "date_published": "2026-01-01T00:00:00Z",
            "_atoll": {"refs": [{"rel": "reply", "url": target["url"]}]},
        }
        with patch.object(self.instance.federation, "get", return_value=(200, reply)):
            self.instance._receive_one(key, retry)
        self.assertFalse(self.instance.snapshot()["incoming"])
        self.assertEqual(self.instance.item(target["id"], "")["_atoll"]["replies"][0]["url"], source)
        self.instance.action({"action": "hide-reply", "url": source})
        self.assertNotIn("replies", self.instance.item(target["id"], "")["_atoll"])
        self.assertFalse(any("Reply from" in notice for notice in self.instance.state()["notices"]))

    def test_malformed_invite_reference_does_not_drop_mention(self):
        profile = self.instance.origin + "/"
        source = "https://bob.example/posts/mention"
        self.instance.accept_mention("bob.example", source, profile)
        key, pending = next(iter(self.instance.snapshot()["incoming"].items()))
        item = {
            "id": "mention", "content_text": "Hello @alice.example",
            "date_published": "2026-01-01T00:00:00Z",
            "_atoll": {"visibility": "public", "refs": [
                {"rel": "invite", "url": "not-a-url"}, {"rel": "mention", "url": profile},
            ]},
        }
        with patch.object(self.instance.federation, "get", return_value=(200, item)):
            self.instance._receive_one(key, pending)
        self.assertFalse(self.instance.snapshot()["incoming"])
        self.assertIn(f"Mention from bob.example: {source}", self.instance.state()["notices"])

    def test_thread_load_keeps_cache_on_outage_and_drops_withdrawn_replies(self):
        target = self.post("Public")
        offline, withdrawn = "https://bob.example/posts/offline", "https://carol.example/posts/gone"
        with self.instance.change():
            for source in (offline, withdrawn):
                self.instance.data["events"][f"{source} {target['url']}"] = {
                    "source": source, "target": target["url"], "rel": "reply",
                    "date": "2026-01-01T00:00:00Z", "visibility": "public", "group": "",
                    "emoji": "", "disclosed": False, "hidden": False,
                }
                self.instance.data["threads"][source] = {"url": source, "_atoll": {}}

        def fetch(url, timeout=8):
            if url.startswith(offline):
                raise OSError("peer offline")
            return 404, missing("item", "gone")

        with patch.object(self.instance.federation, "get", side_effect=fetch):
            self.instance.action({"action": "thread", "url": target["url"]})
        self.assertEqual(list(self.instance.snapshot()["threads"]), [offline])


    def test_attachments_are_bound_to_each_containing_posts_audience(self):
        content = b"\x89PNG\r\n\x1a\nimage"
        upload = self.instance.media_store.upload(io.BytesIO(content), len(content), "Example.png")
        identifier = upload["id"]
        private = self.post("", visibility="direct", domains=["bob.example"], attachments=[identifier])
        public = self.post("Public", attachments=[identifier])

        self.assertIsNone(self.instance.federation_media(private["id"], identifier, ""))
        self.assertIsNone(self.instance.federation_media(private["id"], identifier, "carol.example"))
        self.assertNotEqual(private["attachments"][0]["url"], public["attachments"][0]["url"])
        file, metadata = self.instance.federation_media(private["id"], identifier, "bob.example")
        with file:
            self.assertEqual(file.read(), content)
        self.assertEqual(metadata["mime_type"], "image/png")
        file, _ = self.instance.download_attachment(private["url"], private["attachments"][0]["url"])
        with file:
            self.assertEqual(file.read(), content)
        with self.assertRaises(InvalidAction):
            self.instance.download_attachment(private["url"], public["attachments"][0]["url"])

        self.instance.action({"action": "edit", "id": private["id"], "text": "Edited", "attachments": []})
        self.assertIsNone(self.instance.federation_media(private["id"], identifier, "bob.example"))
        self.instance.action({"action": "delete", "id": public["id"]})
        self.assertIsNone(self.instance.federation_media(public["id"], identifier, ""))
        self.assertNotIn("attachments", self.instance.item(public["id"], ""))

    def test_remote_download_signs_only_requests_for_restricted_media_on_the_authors_domain(self):
        post = "https://bob.example/posts/post"
        attachment_urls = ["https://bob.example/media/file", "https://media.example/file"]
        remote_post = {
            "id": "post", "content_text": "", "date_published": "2026-01-01T00:00:00Z",
            "_atoll": {"visibility": "restricted"},
            "attachments": [{"url": url, "mime_type": "image/png"} for url in attachment_urls],
        }
        with patch.object(self.instance.federation, "get", return_value=(200, remote_post)), \
                patch.object(self.instance.federation, "get_media", return_value=b"image") as get_media:
            for url in attachment_urls:
                file, metadata = self.instance.download_attachment(post, url)
                with file:
                    self.assertEqual(file.read(), b"image")
                self.assertEqual(metadata["mime_type"], "application/octet-stream")
        self.assertEqual(
            [(call.args[0], call.kwargs["signed"]) for call in get_media.call_args_list],
            [(attachment_urls[0], True), (attachment_urls[1], False)],
        )

    def test_remote_download_refuses_blocked_attachment_host(self):
        post = "https://bob.example/posts/post"
        attachment_url = "https://blocked.example/media/file"
        remote_post = {
            "id": "post", "content_text": "", "date_published": "2026-01-01T00:00:00Z",
            "_atoll": {"visibility": "public"},
            "attachments": [{"url": attachment_url, "mime_type": "image/png"}],
        }
        self.instance.action({"action": "block", "domain": "blocked.example"})
        with patch.object(self.instance.federation, "get", return_value=(200, remote_post)), \
                patch.object(self.instance.federation, "get_media") as get_media:
            with self.assertRaisesRegex(InvalidAction, "blocked"):
                self.instance.download_attachment(post, attachment_url)
        get_media.assert_not_called()

    def add_group_invitation(self):
        url = "https://bob.example/groups/birds"
        group = {
            "atoll": 2, "id": url, "owner": "bob.example", "visibility": "private",
            "name": "Birds", "summary": "Field notes", "join": "invite", "members": [],
        }
        with self.instance.change():
            self.instance.data["invited"][url] = group
        return group

    def receive_group_invitation(self, group, identifier, date="2026-01-01T00:00:00Z"):
        profile = self.instance.origin + "/"
        source = f"https://{group['owner']}/posts/{identifier}"
        item = {
            "id": identifier, "date_published": date,
            "_atoll": {"type": "membership", "visibility": "restricted", "refs": [
                {"rel": "invite", "url": group["id"]}, {"rel": "mention", "url": profile},
            ]},
        }
        with patch.object(self.instance.federation, "get", side_effect=[(200, item), (200, group)]):
            self.instance._process_notification({"source": source, "target": profile})
        return source

    def test_group_invitation_references_its_group_and_clears_on_acceptance(self):
        group = self.add_group_invitation()
        url = group["id"]
        state = self.instance.state()
        self.assertEqual(state["invited"], {url: {"source": None, "responses": ["accept", "decline"]}})
        self.assertEqual(state["groups"], [group])
        self.assertNotIn(f"Invitation to {url}", state["notices"])

        with patch.object(self.instance.federation, "get", return_value=(200, group)):
            self.instance.action({"action": "group-invitation", "group": url, "response": "accept"})
        self.assertEqual(self.instance.state()["invited"], {})
        self.assertIn(url, self.instance.snapshot()["joined"])
        join_item = next(iter(self.instance.snapshot()["items"].values()))
        self.assertEqual(join_item["_atoll"]["type"], "note")
        self.assertEqual(join_item["_atoll"]["refs"], [{"rel": "join", "url": url}])
        self.assertEqual(self.instance.state()["posts"], [])
        with self.assertRaisesRegex(InvalidAction, "not found"):
            self.instance.action({"action": "delete", "id": join_item["id"]})

    def test_group_invite_publishes_hidden_action_note(self):
        self.instance.action({"action": "group-create", "slug": "birds", "name": "Birds", "visibility": "private"})
        url = "https://alice.example/groups/birds"
        self.instance.action({"action": "group-invite", "group": url, "domain": "bob.example"})
        invite_item = next(iter(self.instance.snapshot()["items"].values()))
        self.assertEqual(invite_item["_atoll"]["type"], "note")
        self.assertEqual(
            invite_item["_atoll"]["refs"],
            [{"rel": "invite", "url": url}, {"rel": "mention", "url": "https://bob.example/"}],
        )
        self.assertEqual(self.instance.state()["posts"], [])
        with self.assertRaisesRegex(InvalidAction, "not found"):
            self.instance.action({"action": "edit", "id": invite_item["id"], "text": "Edited"})

    def test_declining_pending_group_invitation_queues_leave(self):
        url = self.add_group_invitation()["id"]
        message = self.instance.action({"action": "group-invitation", "group": url, "response": "decline"})
        self.assertEqual(message, "Decline sent")
        self.assertEqual(self.instance.state()["invited"], {})
        snapshot = self.instance.snapshot()
        self.assertNotIn(url, snapshot["joined"])
        self.assertEqual([entry["target"] for entry in snapshot["outgoing"].values()], [url])
        item = next(iter(snapshot["items"].values()))
        self.assertEqual(item["_atoll"]["type"], "note")
        self.assertEqual(item["_atoll"]["refs"], [{"rel": "leave", "url": url}])
        for action in ("edit", "delete"):
            with self.assertRaisesRegex(InvalidAction, "not found"):
                self.instance.action({"action": action, "id": item["id"], "text": "Edited"})
        self.assertEqual(self.instance.snapshot()["items"][item["id"]]["content_text"], "")

    def test_declining_stale_or_repeated_invitation_preserves_join(self):
        group = self.add_group_invitation()
        url = group["id"]
        with patch.object(self.instance.federation, "get", return_value=(200, group)):
            self.instance.action({"action": "group-invitation", "group": url, "response": "accept"})
        for replayed in (False, True):
            with self.subTest(replayed=replayed):
                if replayed:
                    self.add_group_invitation()
                before = self.instance.snapshot()
                with self.assertRaises(InvalidAction):
                    self.instance.action({"action": "group-invitation", "group": url, "response": "decline"})
                self.assertEqual(self.instance.snapshot(), before)

    def test_stale_response_preserves_replacement_invitation(self):
        group = self.add_group_invitation()
        url = group["id"]
        old_source = self.receive_group_invitation(group, "first")
        decline = {"action": "group-invitation", "group": url, "response": "decline"}
        self.instance.action({**decline, "source": old_source})
        new_source = self.receive_group_invitation(group, "second", "2026-01-02T00:00:00Z")
        self.instance = Instance(self.path, "alice.example", "Alice")
        self.receive_group_invitation(group, "first")

        state = self.instance.state()
        self.assertEqual(state["invited"], {url: {"source": new_source, "responses": ["accept", "decline"]}})
        self.assertEqual(state["groups"], [group])
        before = self.instance.snapshot()
        for response in ("accept", "decline"):
            with self.subTest(response=response), patch.object(self.instance.federation, "get") as fetch:
                with self.assertRaisesRegex(InvalidAction, "This invitation is no longer pending"):
                    self.instance.action({**decline, "response": response, "source": old_source})
                self.assertEqual(self.instance.snapshot(), before)
                fetch.assert_not_called()

        self.instance.action({**decline, "source": new_source})
        self.instance = Instance(self.path, "alice.example", "Alice")
        self.receive_group_invitation(group, "second", "2026-01-02T00:00:00Z")
        self.assertEqual(self.instance.state()["invited"], {})

    def test_sync_remembers_invitation_cleared_by_membership_confirmation(self):
        group = {**self.add_group_invitation(), "visibility": "public", "join": "request"}
        url = group["id"]
        with self.instance.change():
            self.instance.data["joined"][url] = group
        source = self.receive_group_invitation(group, "original")
        self.assertEqual(self.instance.state()["invited"], {url: {"source": source, "responses": ["accept"]}})
        confirmed = {**group, "members": [self.instance.domain]}
        with patch.object(self.instance.federation, "get", return_value=(200, confirmed)):
            self.instance.sync()
        self.assertEqual(self.instance.state()["invited"], {})
        self.assertNotIn(url, self.instance.snapshot()["invited"])

        with patch.object(self.instance.federation, "get", return_value=(200, group)):
            self.instance.sync()
        self.instance = Instance(self.path, "alice.example", "Alice")
        self.receive_group_invitation(group, "original")
        self.assertNotIn(url, self.instance.snapshot()["invited"])

    def test_sync_preserves_invitation_received_during_membership_lookup(self):
        group = self.add_group_invitation()
        url = group["id"]
        with self.instance.change():
            self.instance.data["joined"][url] = group
        confirmed = {**group, "members": [self.instance.domain]}

        def receive_replacement(_url):
            self.receive_group_invitation(group, "replacement")
            return 200, confirmed

        with patch.object(self.instance.federation, "get", side_effect=receive_replacement):
            self.instance.sync()
        self.assertEqual(self.instance.state()["invited"], {
            url: {"source": "https://bob.example/posts/replacement", "responses": ["accept"]},
        })

    def test_accept_clears_only_the_invitation_reported_unavailable(self):
        group = self.add_group_invitation()
        url = group["id"]
        source = self.receive_group_invitation(group, "original")
        request = {"action": "group-invitation", "group": url, "response": "accept", "source": source}
        unavailable = 404, missing("group", "birds")

        def receive_replacement(_url):
            self.receive_group_invitation(group, "replacement", "2026-01-02T00:00:00Z")
            return unavailable

        with patch.object(self.instance.federation, "get", side_effect=receive_replacement):
            with self.assertRaises(GroupUnavailable):
                self.instance.action(request)
        replacement = self.instance.state()["invited"][url]["source"]
        self.assertEqual(replacement, "https://bob.example/posts/replacement")
        with patch.object(self.instance.federation, "get", return_value=unavailable):
            with self.assertRaises(GroupUnavailable):
                self.instance.action({**request, "source": replacement})
        self.assertEqual(self.instance.state()["invited"], {})
        self.assertEqual(self.instance.snapshot()["outgoing"], {})

    def test_blocked_domain_is_not_contacted_or_left_in_group_state(self):
        target = self.post("Public")
        source = "https://bob.example/posts/reply"
        self.instance.accept_mention("bob.example", source, target["url"])
        key, pending = next(iter(self.instance.snapshot()["incoming"].items()))
        group = {
            "atoll": 1, "id": "https://bob.example/groups/birds", "owner": "bob.example",
            "visibility": "private", "name": "Birds", "summary": "", "join": "invite", "members": [],
        }
        with self.instance.change():
            self.instance.data["invited"][group["id"]] = group
            self.instance.data["joined"][group["id"]] = group
        with patch.object(self.instance.federation, "get") as fetch:
            self.instance.action({"action": "block", "domain": "bob.example"})
            self.instance._receive_one(key, pending)
            with self.assertRaises(InvalidAction):
                self.instance._fetch_group(group["id"])
        fetch.assert_not_called()
        snapshot = self.instance.snapshot()
        self.assertNotIn(group["id"], snapshot["invited"])
        self.assertNotIn(group["id"], snapshot["joined"])
        self.assertEqual(self.instance.state()["groups"], [])

    def test_blocking_domain_does_not_contact_it_for_follow(self):
        self.instance.action({"action": "block", "domain": "bob.example"})
        with patch.object(self.instance.federation, "get") as fetch:
            with self.assertRaisesRegex(InvalidAction, "Unblock this domain"):
                self.instance.action({"action": "follow", "domain": "bob.example"})
        fetch.assert_not_called()

    def test_block_removes_domain_from_local_group_roles(self):
        self.instance.action({"action": "group-create", "slug": "birds", "name": "Birds", "visibility": "public"})
        url = "https://alice.example/groups/birds"
        with self.instance.change():
            group = self.instance.data["groups"]["birds"]
            group["members"].append("bob.example")
            group["invites"].append("bob.example")
            group["requests"].append("bob.example")
        self.assertTrue(any("bob.example requested" in notice for notice in self.instance.state()["notices"]))

        self.instance.action({"action": "block", "domain": "bob.example"})

        group = self.instance.snapshot()["groups"]["birds"]
        for field in ("members", "invites", "requests"):
            self.assertNotIn("bob.example", group[field])
        self.assertNotIn("bob.example", self.instance.group("birds", "carol.example")["members"])
        self.assertFalse(any("bob.example" in notice for notice in self.instance.state()["notices"]))
        with self.assertRaises(InvalidAction):
            self.instance.action({"action": "group-accept", "group": url, "domain": "bob.example"})

    def test_state_groups_ignore_invitations_from_blocked_owner(self):
        group = {
            "atoll": 1, "id": "https://bob.example/groups/birds", "owner": "bob.example",
            "visibility": "private", "name": "Birds", "summary": "", "join": "invite", "members": [],
        }
        with self.instance.change():
            self.instance.data["blocked"].append("bob.example")
            self.instance.data["invited"][group["id"]] = group
        state = self.instance.state()
        self.assertEqual(state["invited"], {})
        self.assertEqual(state["groups"], [])

    def test_follow_requires_integer_atoll_version(self):
        profile = {"atoll": True, "domain": "bob.example"}
        with patch.object(self.instance.federation, "get", return_value=(200, profile)):
            with self.assertRaises(InvalidAction):
                self.instance.action({"action": "follow", "domain": "bob.example"})
        self.assertEqual(self.instance.snapshot()["following"], {})

    def test_accepting_missing_or_blocked_invitation_does_not_contact_owner(self):
        group = self.add_group_invitation()
        url = group["id"]
        self.instance.action({"action": "block", "domain": group["owner"]})
        self.assertEqual(self.instance.state()["invited"], {})
        for target in (url, "https://carol.example/groups/birds"):
            with self.subTest(target=target), patch.object(self.instance.federation, "get") as fetch:
                with self.assertRaises(InvalidAction):
                    self.instance.action({"action": "group-invitation", "group": target, "response": "accept"})
                fetch.assert_not_called()

    def test_accept_rechecks_invitation_after_fetch(self):
        group = self.add_group_invitation()
        url = group["id"]

        def decline_during_fetch(_url):
            self.instance.action({"action": "group-invitation", "group": url, "response": "decline"})
            return 200, group

        with patch.object(self.instance.federation, "get", side_effect=decline_during_fetch):
            with self.assertRaises(InvalidAction):
                self.instance.action({"action": "group-invitation", "group": url, "response": "accept"})
        self.assertNotIn(url, self.instance.snapshot()["joined"])

    def test_owner_action_accepts_max_text_with_escaped_unicode(self):
        server = AtollHTTPServer(("127.0.0.1", 0), self.instance, owner=True)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
        self.addCleanup(connection.close)
        text = "😀" * 16_000
        body = json.dumps({"action": "post", "text": text, "visibility": "public"}).encode("utf-8")

        connection.request("POST", "/api/action", body=body, headers={
            "Authorization": f"Bearer {self.instance.token}",
            "Content-Type": "application/json",
        })
        response = connection.getresponse()
        result = json.loads(response.read())
        self.assertEqual(response.status, 200)
        self.assertIn("Published", result["message"])

    def test_root_redirects_to_llms_txt_and_serves_public_overview(self):
        instance = Instance(self.path / "public", "alice.example", "Alice", "Notes\nfrom home")
        instance.action({"action": "migration-set", "domain": "alice.new.example"})
        server = AtollHTTPServer(("127.0.0.1", 0), instance, owner=False)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
        self.addCleanup(connection.close)

        connection.request("GET", "/")
        response = connection.getresponse()
        body = response.read()
        self.assertEqual(response.status, 302)
        self.assertEqual(response.getheader("Location"), "/llms.txt")
        self.assertEqual(response.getheader("X-Content-Type-Options"), "nosniff")
        self.assertEqual(body, b"")

        connection.request("GET", "/llms.txt")
        response = connection.getresponse()
        text = response.read().decode("utf-8")
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Content-Type"), "text/plain; charset=utf-8")
        self.assertEqual(response.getheader("X-Content-Type-Options"), "nosniff")
        self.assertIn("# Alice (@alice.example)", text)
        self.assertIn("> Notes\n> from home", text)
        self.assertIn("This instance has announced a move to @alice.new.example.", text)
        self.assertIn("https://alice.example/.well-known/atoll", text)
        self.assertIn("https://alice.example/profile.json", text)
        self.assertIn("https://alice.example/feed.json", text)

        instance.action({"action": "profile-details", "details": [
            {"field": "language", "value": "en"},
            {"field": "location", "value": "Lisbon", "visibility": "following"},
        ]})
        connection.request("GET", "/profile.json")
        response = connection.getresponse()
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader("Cache-Control"), "private, no-store")
        self.assertEqual(json.loads(response.read()), {"details": [{"field": "language", "value": "en"}]})

        connection.request("POST", "/llms.txt", body=b"", headers={"Content-Length": "0"})
        response = connection.getresponse()
        response.read()
        self.assertEqual(response.status, 404)

    def test_protocol_version_two_and_profile_details(self):
        self.assertEqual(self.instance.profile()["atoll"], 2)
        self.instance.action({"action": "group-create", "slug": "climbers", "name": "Climbers", "visibility": "private"})
        self.assertEqual(self.instance.group("climbers", "alice.example")["atoll"], 2)
        with self.instance.change():
            self.instance.data["following"]["bob.example"] = ""
            self.instance.data["groups"]["climbers"]["members"].append("carol.example")

        self.instance.action({
            "action": "profile-details",
            "details": [
                {"field": "location", "value": "Lisbon, Portugal"},
                {"field": "birthday", "value": "1990-05-14", "visibility": "following"},
                {"field": "link", "value": "https://github.com/alice", "visibility": "direct", "domains": ["bob.example"]},
                {
                    "field": "x-favourite-crag",
                    "label": "Favourite crag",
                    "value": "Sintra, Portugal",
                    "visibility": "group",
                    "group": "https://alice.example/groups/climbers",
                },
            ],
        })

        self.assertEqual(self.instance.profile_details(None), {
            "details": [{"field": "location", "value": "Lisbon, Portugal"}],
        })
        self.assertEqual(self.instance.profile_details("bob.example"), {
            "details": [
                {"field": "location", "value": "Lisbon, Portugal"},
                {"field": "birthday", "value": "1990-05-14", "visibility": "restricted"},
                {"field": "link", "value": "https://github.com/alice", "visibility": "restricted"},
            ],
        })
        self.assertEqual(self.instance.profile_details("carol.example"), {
            "details": [
                {"field": "location", "value": "Lisbon, Portugal"},
                {
                    "field": "x-favourite-crag",
                    "label": "Favourite crag",
                    "value": "Sintra, Portugal",
                    "visibility": "restricted",
                },
            ],
        })

        with self.assertRaises(InvalidAction):
            self.instance.action({"action": "profile-details", "details": [{"field": "unknown", "value": "x"}]})
        with self.assertRaises(InvalidAction):
            self.instance.action({"action": "profile-details", "details": [{"field": "x-custom", "value": "x"}]})
        with self.assertRaises(InvalidAction):
            self.instance.action({"action": "profile-details", "details": [{"field": "birthday", "value": "May 14"}]})
        with self.assertRaises(InvalidAction):
            self.instance.action({"action": "profile-details", "details": [{"field": "link", "value": "not-a-url"}]})

        with patch.object(self.instance.federation, "get", return_value=(200, {"atoll": 2, "domain": "dave.example"})):
            self.assertEqual(self.instance.action({"action": "follow", "domain": "dave.example"}), "Following dave.example")

    def test_profile_owner_round_trip_preserves_restrictions(self):
        detail = {"field": "location", "value": "Lisbon", "visibility": "direct", "domains": ["bob.example"]}
        self.instance.action({"action": "profile-details", "details": [detail]})
        saved = self.instance.state()["profile_details"]
        self.instance.action({"action": "profile-details", "details": saved})
        self.assertEqual(self.instance.profile_details(None), {"details": []})
        self.assertEqual(self.instance.profile_details("bob.example")["details"][0]["value"], "Lisbon")
        for invalid in ({"visibility": None}, {"visibility": ["direct"]}, {"visibility": "group"},
                        {"audience": {}}, {"audience": {"kind": "group"}},
                        {"audience": {"kind": "public", "visibility": "direct"}}, {"group": ""},
                        {**saved[0], "visibility": "public"}):
            with self.subTest(invalid=invalid), self.assertRaises(InvalidAction):
                self.instance.action({"action": "profile-details", "details": [{"field": "location", "value": "Paris", **invalid}]})
        self.assertEqual(self.instance.state()["profile_details"], saved)

    def test_profile_value_validation(self):
        valid = [("birthday", "--02-29"), ("birthday", "2000"), ("language", "en-GB"),
                 ("timezone", "Europe/Lisbon"), ("link", "mailto:alice@example.com")]
        self.instance.action({"action": "profile-details", "details": [
            {"field": field, "value": value} for field, value in valid
        ]})
        for field, value in (("birthday", "2023-02-29"), ("birthday", "--13-01"), ("timezone", "Mars/Olympus"),
                             ("language", "en_US"), ("language", "bad tag"), ("link", "https://"),
                             ("link", "https://example.com:bad")):
            with self.subTest(field=field, value=value), self.assertRaises(InvalidAction):
                self.instance.action({"action": "profile-details", "details": [{"field": field, "value": value}]})
