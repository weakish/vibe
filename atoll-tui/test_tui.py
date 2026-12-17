import unittest
from unittest.mock import patch

from tui import APIError, Cancelled, Terminal


class FakeScreen:
    def __init__(self, keys=()):
        self.keys = list(keys)

    def getmaxyx(self):
        return (30, 100)

    def erase(self):
        pass

    def addstr(self, *_args, **_kwargs):
        pass

    def move(self, *_args, **_kwargs):
        pass

    def refresh(self):
        pass

    def get_wch(self):
        return self.keys.pop(0) if self.keys else "\x1b"


class FakeAPI:
    def __init__(self, state):
        self.current_state = state
        self.actions = []

    def state(self):
        return self.current_state

    def action(self, action, **fields):
        self.actions.append((action, fields))
        if action in {"group-invitation", "group-join", "group-leave"}:
            group = fields["group"]
            self.current_state = {
                **self.current_state,
                "invited": {
                    url: invitation for url, invitation in self.current_state["invited"].items() if url != group
                },
            }
        return "Done."


def make_terminal(state, keys=()):
    api = FakeAPI(state)
    with patch("tui.curses.curs_set"), patch("tui.curses.has_colors", return_value=False):
        term = Terminal(FakeScreen(keys), api)
    term.state = state
    return term, api


class ComposerTests(unittest.TestCase):
    def test_group_post_retry_preserves_draft_and_requires_public_opt_in(self):
        group = "https://bob.example/groups/birds"
        keys = ["\n", "j", "j", "j", "\n", "\n", "H", "i", "\x04", "\n", "\x04", "j", "\n"]
        term, api = make_terminal({}, keys)
        term.switch(0, group=group)
        with patch.object(api, "action", side_effect=[APIError("Public group"), "Published"]) as publish:
            term.command("post")
        self.assertEqual([call.kwargs["public"] for call in publish.call_args_list], [False, True])
        for call in publish.call_args_list:
            self.assertEqual(call.kwargs["group"], group)
            self.assertEqual(call.kwargs["text"], "Hi")


class InboxInvitationTests(unittest.TestCase):
    def setUp(self):
        self.group = {
            "id": "https://bob.example/groups/birds",
            "owner": "bob.example",
            "visibility": "private",
            "name": "Birds",
            "summary": "Field notes",
            "members": [],
        }
        self.source = "https://bob.example/posts/invite"
        self.state = {
            "domain": "alice.example",
            "name": "Alice",
            "posts": [],
            "following": [],
            "followers": [],
            "blocked": [],
            "groups": [self.group],
            "invited": {self.group["id"]: {"source": self.source, "responses": ["accept", "decline"]}},
            "notices": ["Mention from bob.example: https://bob.example/posts/1"],
            "migration": {},
        }

    def test_enter_in_inbox_accepts_selected_invitation(self):
        term, api = make_terminal(self.state, keys=["\n"])
        term.switch(4)
        self.assertEqual(term.selected()[0], f"invite:{self.group['id']}")
        detail_lines = [line for line, _ in term.selected_details(term.selected()[2])]
        self.assertIn("Invitation to Birds", detail_lines)
        self.assertIn("Enter to accept or decline", detail_lines)

        term.open_selected()
        self.assertEqual(api.actions, [("group-invitation", {
            "group": self.group["id"], "response": "accept", "source": self.source,
        })])
        self.assertEqual(term.state["invited"], {})

    def test_rejected_acceptance_refreshes_inbox_and_shows_error(self):
        term, api = make_terminal(self.state, keys=["\n"])
        term.switch(4)
        api.current_state = {**self.state, "invited": {}, "groups": []}
        with patch.object(api, "action", side_effect=APIError("Group unavailable")):
            term.open_selected()
        self.assertEqual(term.status, "Group unavailable")
        self.assertIsNone(term.selected_invitation())

    def test_enter_in_inbox_declines_selected_invitation(self):
        term, api = make_terminal(self.state, keys=["j", "\n"])
        term.switch(4)
        term.open_selected()
        self.assertEqual(api.actions, [("group-invitation", {
            "group": self.group["id"], "response": "decline", "source": self.source,
        })])
        self.assertEqual(term.state["invited"], {})

    def test_inbox_offers_only_acceptance_when_join_is_pending(self):
        self.state["invited"][self.group["id"]]["responses"] = ["accept"]
        term, api = make_terminal(self.state, keys=["j", "\n"])
        term.switch(4)
        detail_lines = [line for line, _ in term.selected_details(term.selected()[2])]
        self.assertIn("Enter to accept", detail_lines)

        term.open_selected()
        self.assertEqual(api.actions, [("group-invitation", {
            "group": self.group["id"], "response": "accept", "source": self.source,
        })])

    def test_enter_in_inbox_cancel_leaves_invitation_pending(self):
        term, api = make_terminal(self.state, keys=["\x1b"])
        term.switch(4)
        with self.assertRaises(Cancelled):
            term.open_selected()
        self.assertEqual(api.actions, [])
        self.assertIn(self.group["id"], term.state["invited"])

    def test_group_join_action_prefills_selected_inbox_invitation_url(self):
        term, api = make_terminal(self.state, keys=["\n"])
        term.switch(4)
        term.command("group-join")
        self.assertEqual(api.actions, [("group-join", {"group": self.group["id"]})])

    def test_owner_group_action_starts_with_blank_url_in_inbox(self):
        term, api = make_terminal(self.state, keys=["\n"])
        term.switch(4)
        with self.assertRaises(Cancelled):
            term.command("group-invite")
        self.assertEqual(api.actions, [])

    def test_group_invitation_action_works_from_other_tabs_and_errors_when_empty(self):
        term, api = make_terminal(self.state, keys=["\n", "\n"])
        term.switch(0)
        term.command("group-invitation")
        self.assertEqual(api.actions, [("group-invitation", {
            "group": self.group["id"], "response": "accept", "source": self.source,
        })])
        with self.assertRaises(APIError):
            term.command("group-invitation")
