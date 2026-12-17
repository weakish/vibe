import json
import socket
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from transport import (
    Federation, KEY_DIRECTORY, SIGNATURE_CLOCK_SKEW, SIGNATURE_LIFETIME,
    _PublicHTTPSConnection, parse_peer_url,
)


class FederationTests(unittest.TestCase):
    def setUp(self):
        self.alice = Federation("alice.example", Ed25519PrivateKey.generate())
        self.bob = Federation("bob.example", Ed25519PrivateKey.generate())
        self.path = "/webmention?source=feed"
        self.body = b"source=alice&target=bob"

    def key_response(self, method, url, *, signed, limit):
        self.assertEqual(method, "GET")
        self.assertEqual(url, f"https://alice.example{KEY_DIRECTORY}")
        self.assertFalse(signed)
        return 200, {"Cache-Control": "max-age=120"}, json.dumps(self.alice.keys()).encode()

    def test_signature_binds_request_target_method_and_body(self):
        headers = self.alice._signed_headers("POST", f"https://bob.example{self.path}", self.body)
        with patch.object(self.bob, "_request", side_effect=self.key_response) as request:
            self.assertEqual(self.bob.requester("POST", self.path, headers, self.body), "alice.example")
            with self.assertRaises(ValueError):
                self.bob.requester("POST", "/webmention", headers, self.body)
            with self.assertRaises(ValueError):
                self.bob.requester("GET", self.path, headers, self.body)
            with self.assertRaises(ValueError):
                self.bob.requester("POST", self.path, headers, self.body + b"!")
            self.assertEqual(request.call_count, 1)

    def test_peer_timeouts_surface_as_os_error(self):
        with patch("transport._PublicHTTPSConnection") as connection:
            connection.return_value.request.side_effect = TimeoutError("slow peer")
            with self.assertRaises(OSError) as caught:
                self.alice.get("https://bob.example/feed.json")
            self.assertNotIsInstance(caught.exception, TimeoutError)

    def test_expired_partial_and_anonymous_requests(self):
        with patch("transport.time", return_value=1000):
            headers = self.alice._signed_headers("GET", "https://bob.example/feed.json", None)
        with patch.object(self.bob, "_request", side_effect=self.key_response):
            with patch("transport.time", return_value=1000 + SIGNATURE_LIFETIME + SIGNATURE_CLOCK_SKEW):
                self.assertEqual(self.bob.requester("GET", "/feed.json", headers, b""), "alice.example")
            with patch("transport.time", return_value=1000 - SIGNATURE_CLOCK_SKEW):
                self.assertEqual(self.bob.requester("GET", "/feed.json", headers, b""), "alice.example")
        with patch("transport.time", return_value=1000 + SIGNATURE_LIFETIME + SIGNATURE_CLOCK_SKEW + 1):
            with self.assertRaises(ValueError):
                self.bob.requester("GET", "/feed.json", headers, b"")
        with patch("transport.time", return_value=1000 - SIGNATURE_CLOCK_SKEW - 1):
            with self.assertRaises(ValueError):
                self.bob.requester("GET", "/feed.json", headers, b"")
        with patch("transport.time", return_value=1000):
            with self.assertRaises(ValueError):
                self.bob.requester("GET", "/feed.json", {"Signature": headers["Signature"]}, b"")
            self.assertEqual(self.bob.requester("GET", "/feed.json", {}, b""), "")

    def test_bogus_signer_directory_is_rejected_without_fetching(self):
        headers = self.alice._signed_headers("GET", "https://bob.example/feed.json", None)
        headers["Signature-Agent"] = 'sig="https://alice.example/elsewhere"'
        with patch.object(self.bob, "_request") as request:
            with self.assertRaises(ValueError):
                self.bob.requester("GET", "/feed.json", headers, b"")
        request.assert_not_called()

    def test_noncanonical_peer_origins_are_rejected(self):
        invalid = (
            "http://alice.example/feed.json",
            "https://127.0.0.1/feed.json",
            "https://127.1/feed.json",
            "https://0x7f.0x1/feed.json",
            "https://alice.example:443/feed.json",
            "https://alice.example./feed.json",
            "https://alice.example@bob.example/feed.json",
            "https://alice.example/feed.json#post",
        )
        for url in invalid:
            with self.subTest(url=url), self.assertRaises(ValueError):
                parse_peer_url(url)

    def test_connection_checks_all_dns_answers_and_pins_validated_address(self):
        public = (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("8.8.8.8", 443))
        private = (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("127.0.0.1", 443))
        with patch("transport.socket.getaddrinfo", return_value=[public, private]), \
                patch("transport.socket.socket") as make_socket:
            with self.assertRaises(OSError):
                _PublicHTTPSConnection("alice.example", timeout=5).connect()
            make_socket.assert_not_called()
        with patch("transport.socket.getaddrinfo", return_value=[public]) as lookup, \
                patch("transport.socket.socket") as make_socket:
            connection = _PublicHTTPSConnection("alice.example", timeout=5)
            with patch.object(connection._context, "wrap_socket") as wrap_socket:
                connection.connect()
                lookup.assert_called_once_with(
                    "alice.example.", 443, socket.AF_UNSPEC, socket.SOCK_STREAM, socket.IPPROTO_TCP,
                )
                make_socket.return_value.connect.assert_called_once_with(public[4])
                wrap_socket.assert_called_once_with(make_socket.return_value, server_hostname="alice.example")


if __name__ == "__main__":
    unittest.main()
