"""HTTPS transport and HTTP Message Signatures for Atoll federation."""

import base64
from collections import OrderedDict
import hashlib
import hmac
import http.client
import ipaddress
import json
import re
import socket
import ssl
from threading import BoundedSemaphore, Lock, Timer
from time import monotonic, time
from urllib.parse import urlencode, urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


KEY_DIRECTORY = "/.well-known/http-message-signatures-directory"
MAX_PEER_RESPONSE = 2 * 1024 * 1024
MAX_KEY_RESPONSE = 64 * 1024
_MAX_SIGNATURE_HEADER = 4096
_MAX_CACHE_ENTRIES = 256
_LABEL = r"[a-z*][a-z0-9_.*-]*"
_COMPONENT = re.compile(r'"([@a-z][a-z0-9_-]*)"(?:;key="(' + _LABEL + r')")?')
_PARAMETER = re.compile(
    r';([a-z][a-z0-9_.*-]*)=("(?:[^"\\]|\\["\\])*"|-?[0-9]+|\?[01])'
)
_DOMAIN_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_VISIBLE_ASCII = re.compile(r"[!-~]+")
_V6_GLOBAL_UNICAST = ipaddress.ip_network("2000::/3")
_SPECIAL_NETWORKS = tuple(map(ipaddress.ip_network, (
    "192.0.0.0/24", "192.88.99.0/24", "2001::/23", "2002::/16", "3fff::/20",
)))
SIGNATURE_LIFETIME = 300
SIGNATURE_CLOCK_SKEW = 60
MAX_SIGNATURE_LIFETIME = 1800


def valid_domain(value):
    if not isinstance(value, str) or len(value) > 253:
        return False
    labels = value.split(".")
    if re.fullmatch(r"0x[0-9a-f]+", labels[-1]):
        try:
            socket.inet_aton(value)
        except OSError:
            pass
        else:
            return False
    return (
        len(labels) >= 2
        and not labels[-1].isdigit()
        and not value.endswith((".localhost", ".local", ".onion", ".home.arpa"))
        and all(_DOMAIN_LABEL.fullmatch(label) for label in labels)
    )


def parse_peer_url(value):
    if (
        not isinstance(value, str)
        or len(value) > 4096
        or not _VISIBLE_ASCII.fullmatch(value)
        or not value.startswith("https://")
        or any(char in value for char in ("\\", "#"))
    ):
        raise ValueError("Expected a public HTTPS peer URL")
    parsed = urlsplit(value)
    if not valid_domain(parsed.netloc) or parsed.path.startswith("//"):
        raise ValueError("Expected a canonical federation domain")
    return parsed


def _public_address(address):
    ip = ipaddress.ip_address(address)
    return (
        ip.is_global and not ip.is_multicast and not ip.is_reserved
        and (ip.version == 4 or ip in _V6_GLOBAL_UNICAST)
        and not any(ip in network for network in _SPECIAL_NETWORKS)
    )


class _PublicHTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        deadline = monotonic() + self.timeout
        records = socket.getaddrinfo(
            self.host + ".", 443, socket.AF_UNSPEC, socket.SOCK_STREAM, socket.IPPROTO_TCP,
        )
        if not records or any(not _public_address(record[4][0]) for record in records):
            raise OSError("Peer DNS must resolve exclusively to public addresses")
        last_error = None
        for family, kind, proto, _, address in records:
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError("Timed out connecting to peer")
            sock = socket.socket(family, kind, proto)
            try:
                sock.settimeout(remaining)
                sock.connect(address)
                sock.settimeout(max(deadline - monotonic(), 0.001))
                self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
                return
            except ssl.SSLCertVerificationError:
                sock.close()
                raise
            except OSError as error:
                last_error = error
                sock.close()
        raise OSError("Could not connect to peer") from last_error


def _b64(data):
    return base64.b64encode(data).decode("ascii")


def _b64url(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _jwk(public_key):
    fields = {"crv": "Ed25519", "kty": "OKP", "x": _b64url(public_key.public_bytes_raw())}
    canonical = json.dumps(fields, separators=(",", ":"), sort_keys=True).encode("ascii")
    return {**fields, "kid": _b64url(hashlib.sha256(canonical).digest())}


def _header(headers, name):
    if hasattr(headers, "get_all"):
        return headers.get_all(name) or []
    return [value for key, value in headers.items() if key.lower() == name]


def _single_header(headers, name):
    values = _header(headers, name)
    if len(values) != 1 or not 0 < len(values[0]) <= _MAX_SIGNATURE_HEADER:
        raise ValueError(f"Invalid {name} header")
    return values[0].strip()


def _decode_digest(value):
    if not value.startswith(":") or not value.endswith(":"):
        raise ValueError("Invalid structured binary")
    return base64.b64decode(value[1:-1], validate=True)


def _verify_digest(value, body):
    known = {"sha-256": hashlib.sha256, "sha-512": hashlib.sha512}
    checked = set()
    for member in value.split(","):
        alg, separator, digest = member.strip().partition("=")
        if not separator or alg in checked:
            raise ValueError("Invalid Content-Digest")
        if alg in known:
            if not hmac.compare_digest(_decode_digest(digest), known[alg](body).digest()):
                raise ValueError("Content-Digest mismatch")
            checked.add(alg)
    if not checked:
        raise ValueError("Missing supported digest")


def _signature_base(components, params, method, uri, headers, label, agent):
    parsed = urlsplit(uri)
    derived = {
        "@method": method, "@target-uri": uri, "@authority": parsed.netloc,
        "@scheme": "https", "@path": parsed.path or "/",
        "@query": "?" + parsed.query, "@request-target": uri.removeprefix("https://" + parsed.netloc),
    }
    lines = []
    for component, name, key in components:
        if key:
            if name != "signature-agent" or key != label:
                raise ValueError("Unexpected dictionary component")
            value = agent
        elif name.startswith("@"):
            if name not in derived:
                raise ValueError("Unsupported derived component")
            value = derived[name]
        else:
            values = _header(headers, name)
            if not values:
                raise ValueError("Missing signed header")
            value = ", ".join(entry.strip() for entry in values)
        if "\r" in value or "\n" in value:
            raise ValueError("Invalid signed component")
        lines.append(f"{component}: {value}")
    lines.append(f'"@signature-params": {params}')
    return "\n".join(lines).encode("utf-8")


def _signature_input(value):
    label, separator, params = value.partition("=")
    if not separator or not re.fullmatch(_LABEL, label):
        raise ValueError("Invalid signature label")
    components, separator, rest = params.removeprefix("(").partition(")")
    if not params.startswith("(") or not separator:
        raise ValueError("Invalid covered component list")
    covered = []
    for component in components.split(" "):
        match = _COMPONENT.fullmatch(component)
        if not match:
            raise ValueError("Invalid covered component")
        covered.append((component, *match.groups()))
    if len({entry[0] for entry in covered}) != len(covered):
        raise ValueError("Repeated covered component")
    attributes = {}
    while rest:
        match = _PARAMETER.match(rest)
        if not match or match[1] in attributes:
            raise ValueError("Invalid signature parameter")
        attributes[match[1]] = match[2]
        rest = rest[match.end():]
    return label, params, covered, attributes


def _cache_duration(headers):
    directives = dict(
        directive.strip().lower().partition("=")[::2]
        for directive in headers.get("Cache-Control", "").split(",")
    )
    if any(value in directives for value in ("no-store", "no-cache")):
        return 0
    try:
        max_age = int(directives.get("max-age", "0").strip('"'))
        age = max(0, int(headers.get("Age", "0")))
    except ValueError:
        return 0
    return max(0, min(300, max_age - age))


class Federation:
    def __init__(self, domain, private_key):
        if not valid_domain(domain):
            raise ValueError("Expected a canonical federation domain")
        self.domain = domain
        self._private_key = private_key
        self._public_key = _jwk(private_key.public_key())
        self._ssl_context = ssl.create_default_context()
        self._slots = BoundedSemaphore(16)
        self._key_cache = OrderedDict()
        self._cache_lock = Lock()

    def keys(self):
        return {"keys": [self._public_key.copy()]}

    def _signed_headers(self, method, uri, body):
        now = int(time())
        label = "sig"
        agent = f'"https://{self.domain}{KEY_DIRECTORY}"'
        headers = {"Signature-Agent": f"{label}={agent}"}
        covered = ['"@method"', '"@target-uri"', '"signature-agent";key="sig"']
        if body:
            headers["Content-Digest"] = f"sha-256=:{_b64(hashlib.sha256(body).digest())}:"
            covered.append('"content-digest"')
        params = (
            f'({" ".join(covered)});created={now};expires={now + SIGNATURE_LIFETIME};'
            f'keyid="{self._public_key["kid"]}";tag="web-bot-auth"'
        )
        components = [(component, *_COMPONENT.fullmatch(component).groups()) for component in covered]
        base = _signature_base(components, params, method, uri, headers, label, agent)
        headers["Signature-Input"] = f"{label}={params}"
        headers["Signature"] = f"{label}=:{_b64(self._private_key.sign(base))}:"
        return headers

    def _request(self, method, uri, body=None, *, signed, timeout=8, limit=MAX_PEER_RESPONSE,
                 accept="application/json"):
        parsed = parse_peer_url(uri)
        authority = "https://" + parsed.netloc
        target = (parsed.path or "/") + ("?" + parsed.query if "?" in uri[len(authority):] else "")
        headers = {"Accept": accept, "Connection": "close", "User-Agent": "atoll-tui/1"}
        if not signed and parsed.path == KEY_DIRECTORY:
            headers["Accept"] += ", application/jwk-set+json, application/http-message-signatures-directory+json"
        if body is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        if signed:
            headers.update(self._signed_headers(method, authority + target, body))
        if not self._slots.acquire(blocking=False):
            raise OSError("Too many concurrent federation requests")
        connection = _PublicHTTPSConnection(parsed.netloc, timeout=timeout, context=self._ssl_context)
        timer = None
        try:
            deadline = monotonic() + timeout
            connection.request(method, target, body=body, headers=headers)
            stream = connection.sock
            remaining = deadline - monotonic()
            if remaining <= 0:
                raise TimeoutError("Peer response exceeded its deadline")
            stream.settimeout(remaining)

            def end_response():
                try:
                    stream.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

            timer = Timer(remaining, end_response)
            timer.daemon = True
            timer.start()
            with connection.getresponse() as response:
                if response.length is not None and response.length > limit:
                    raise ValueError("Peer response exceeds the size limit")
                result = bytearray()
                while len(result) <= limit:
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise TimeoutError("Peer response exceeded its deadline")
                    if stream.fileno() >= 0:
                        stream.settimeout(remaining)
                    chunk = response.read1(min(65536, limit + 1 - len(result)))
                    if not chunk:
                        if response.length:
                            raise OSError("Peer HTTP response ended early")
                        return response.status, response.headers, bytes(result)
                    result.extend(chunk)
                raise ValueError("Peer response exceeds the size limit")
        except http.client.HTTPException as error:
            raise OSError("Invalid peer HTTP response") from error
        except TimeoutError as error:
            raise OSError("Peer request timed out") from error
        finally:
            if timer is not None:
                timer.cancel()
            connection.close()
            self._slots.release()

    def get(self, url, timeout=8):
        return self._get_json(url, timeout, signed=True)

    def get_public(self, url, timeout=8):
        return self._get_json(url, timeout, signed=False)

    def _get_json(self, url, timeout, *, signed):
        status, _, body = self._request("GET", url, signed=signed, timeout=timeout)
        try:
            decoded = json.loads(body)
        except (ValueError, RecursionError):
            decoded = None
        return status, decoded if isinstance(decoded, dict) else None

    def get_media(self, url, *, signed, limit):
        status, _, body = self._request("GET", url, signed=signed, timeout=15, limit=limit, accept="*/*")
        if status != 200:
            raise ValueError("Attachment is unavailable")
        return body

    def mention(self, domain, source, target):
        if not valid_domain(domain) or parse_peer_url(target).netloc != domain:
            raise ValueError("Webmention target must belong to the recipient")
        if parse_peer_url(source).netloc != self.domain:
            raise ValueError("Webmention source must belong to the local instance")
        form = urlencode({"source": source, "target": target}).encode("ascii")
        status, _, _ = self._request(
            "POST", f"https://{domain}/webmention", form, signed=True, limit=MAX_KEY_RESPONSE,
        )
        if not 200 <= status < 300:
            raise ValueError(f"Peer declined Webmention (HTTP {status})")

    def _load_keys(self, directory):
        status, headers, body = self._request(
            "GET", directory, signed=False, limit=MAX_KEY_RESPONSE,
        )
        if status != 200:
            raise ValueError("Peer key directory unavailable")
        payload = json.loads(body)
        if not isinstance(payload, dict) or not isinstance(payload.get("keys"), list):
            raise ValueError("Invalid key directory")
        keys = {}
        for entry in payload["keys"]:
            if not isinstance(entry, dict) or entry.get("kty") != "OKP" or entry.get("crv") != "Ed25519":
                continue
            if entry.get("alg", "EdDSA") not in ("EdDSA", "Ed25519") or entry.get("use", "sig") != "sig":
                continue
            kid, encoded = entry.get("kid"), entry.get("x")
            if not isinstance(kid, str) or not isinstance(encoded, str):
                continue
            if not re.fullmatch(r"[A-Za-z0-9_-]{43}", encoded):
                continue
            raw = base64.b64decode(encoded + "=", altchars=b"-_", validate=True)
            if kid in keys or _b64url(raw) != encoded:
                raise ValueError("Invalid key directory")
            keys[kid] = Ed25519PublicKey.from_public_bytes(raw)
        return keys, _cache_duration(headers)

    def _verification_key(self, directory, keyid):
        now = monotonic()
        with self._cache_lock:
            cached = self._key_cache.get(directory)
            if cached and cached[0] > now:
                self._key_cache.move_to_end(directory)
                key = cached[1].get(keyid)
                if key:
                    return key
        keys, duration = self._load_keys(directory)
        with self._cache_lock:
            if duration:
                self._key_cache[directory] = (monotonic() + duration, keys)
                self._key_cache.move_to_end(directory)
                if len(self._key_cache) > _MAX_CACHE_ENTRIES:
                    self._key_cache.popitem(last=False)
            else:
                self._key_cache.pop(directory, None)
        if keyid not in keys:
            raise ValueError("Unknown key")
        return keys[keyid]

    def requester(self, method, path, headers, body):
        signature_headers = ("signature-agent", "signature-input", "signature")
        if not any(_header(headers, name) for name in signature_headers):
            return ""
        try:
            return self._requester(method, path, headers, body)
        except (ValueError, OSError, http.client.HTTPException, InvalidSignature, RecursionError) as error:
            raise ValueError("Invalid federation signature") from error

    def _requester(self, method, path, headers, body):
        label, params, covered, attributes = _signature_input(_single_header(headers, "signature-input"))
        required = {'"@method"', '"@target-uri"', f'"signature-agent";key="{label}"'}
        names = {entry[0] for entry in covered}
        if not required <= names:
            raise ValueError("Missing required signature components")
        if body or _header(headers, "content-digest"):
            if '"content-digest"' not in names:
                raise ValueError("Unsigned request body")
            _verify_digest(_single_header(headers, "content-digest"), body)
        created, expires = attributes.get("created", ""), attributes.get("expires", "")
        if not all(re.fullmatch(r"[0-9]{1,12}", value) for value in (created, expires)):
            raise ValueError("Missing signature times")
        now = int(time())
        if not (int(created) <= now + SIGNATURE_CLOCK_SKEW
                and now - SIGNATURE_CLOCK_SKEW <= int(expires)
                and 0 < int(expires) - int(created) <= MAX_SIGNATURE_LIFETIME):
            raise ValueError("Signature outside validity window")
        if attributes.get("tag") != '"web-bot-auth"':
            raise ValueError("Unsupported signature tag")
        if attributes.get("alg", '"ed25519"') != '"ed25519"':
            raise ValueError("Unsupported signature algorithm")
        kid = attributes.get("keyid", "")
        if not re.fullmatch(r'"[!-~]{1,256}"', kid):
            raise ValueError("Missing signature key identifier")

        agent_header = _single_header(headers, "signature-agent")
        agent_label, _, agent = agent_header.partition("=")
        if agent_label != label or not re.fullmatch(r'"[^"\\]+"', agent):
            raise ValueError("Invalid signature agent")
        directory = agent[1:-1]
        peer = parse_peer_url(directory)
        if directory != f"https://{peer.netloc}{KEY_DIRECTORY}":
            raise ValueError("Invalid agent key directory")

        signature_header = _single_header(headers, "signature")
        signature_label, _, signature_value = signature_header.partition("=")
        if signature_label != label:
            raise ValueError("Signature label mismatch")
        signature = _decode_digest(signature_value)
        if len(signature) != 64 or not path.startswith("/"):
            raise ValueError("Malformed signature or request path")
        uri = f"https://{self.domain}{path}"
        parse_peer_url(uri)
        data = _signature_base(covered, params, method, uri, headers, label, agent)
        self._verification_key(directory, kid[1:-1]).verify(signature, data)
        return peer.netloc
