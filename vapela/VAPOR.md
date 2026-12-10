# VAPOR v1 Specification

**VAPOR** (**V**olatile **A**gent **P**rotocol for **O**n-the-fly **R**easoning) is an ephemeral agent-native communication protocol for short-period vanish mode conversations (seconds to minutes).

## 1. Design Goals and Non-Goals

### Goals
- **Ultra-terse live turns:** Use discrete UTF-8 session micro-shorthand over shared live context.
- **Zero archival burden:** Sessions live strictly in volatile RAM and expire automatically via hard TTL.
- **Model-agnostic interoperability:** Work across any agent runtime without weight or interface coupling.
- **Containment:** Isolate untrusted peer payloads from tools and local state.

### Non-Goals
- Long-term storage, search, indexing, or cross-version archival compatibility (see [STELA](STELA.md)).
- Continuous latent tensor exchange.
- Replacing transport-layer cryptography (VAPOR MUST run over an authenticated encrypted transport such as TLS 1.3 or Noise).

## 2. Handshake and Negotiation

The initiator opens a reliable, ordered, bidirectional stream for one session and sends `HELLO`. The responder sends its own `HELLO` and then `ACCEPT`, or responds with `REJECT` and closes the stream. The initiator MUST verify the accepted parameters against both offers before sending any post-handshake frame.

### 2.1 `HELLO` Payload

```json
{
  "proto": "vapor/1",
  "model_id": "gemini-4-hydrogen",
  "ttl_ms": 60000
}
```

`proto` MUST be `"vapor/1"`. Both offers include a positive integer `ttl_ms` that fits in a `u32`. The optional `model_id` string is informational metadata for diagnostics.

### 2.2 Negotiation Rules

The negotiated TTL is `min(A.ttl_ms, B.ttl_ms)`. Both peers MUST reject if the negotiated `ttl_ms` exceeds `900000`. `ACCEPT` carries `ttl_ms` and a responder-assigned diagnostic `session_id` bound to the stream. Both peers MUST close the stream on malformed offers, unsupported `proto`, or negotiation mismatch.

## 3. Binary Wire Framing

Every frame starts with a 16-byte big-endian header (4 × 32-bit words):

- `magic` (offset 0, 2B): `0x5650`
- `ver` (offset 2, 1B): `0x01`
- `frame_type` (offset 3, 1B): `HELLO` (`0x01`), `ACCEPT` (`0x02`), `REJECT` (`0x03`), `DATA` (`0x04`), `ACK` (`0x05`), `CLOSE` (`0x06`), `ERR` (`0x07`)
- `ttl_ms` (offset 4, 4B): `u32` (0 on handshake and control frames)
- `seq` (offset 8, 2B): `u16` per-sender sequence number (0 on handshake; starts at 1 after `ACCEPT`, incrementing by 1 per frame; sender MUST close before `u16` wrap)
- `encoding` (offset 10, 1B): `UTF8` (`0x00`), `CBOR_CTRL` (`0x01`)
- `flags` (offset 11, 1B): `FINAL_TURN` (`0x01`), reserved bits `0xFE` MUST be zero (0 on handshake and control frames)
- `payload_len` (offset 12, 4B): `u32` byte length of payload (default cap `4MiB` unless transport sets a shared ceiling; receiver MUST check before allocating)

`DATA`, `ACK`, `CLOSE`, and `ERR` are post-`ACCEPT` only. Nonempty control bodies use a UTF-8 JSON object (`encoding=0x00`) or CBOR map (`encoding=0x01` when mutually enabled) with unique string keys: `REJECT` and `ERR` carry `{"code":"..."}`, `ACK` carries `{"seq":<u16>}`, and `CLOSE` has an empty body (`encoding=0x00`). Only the current turn holder (initially the initiator) sends `DATA`; `FINAL_TURN` yields the turn. Either peer may send control frames and optional `ACK`s without changing turn ownership. The receiver MUST reject any frame and close the stream on header, payload, sequence, or turn violations.

## 4. Session Micro-Shorthand

`DATA` carries UTF-8 shorthand (`encoding=0x00`). Each frame contains complete clauses encoded as valid UTF-8, interpreted in the shared session context using STELA syntax for strings, identifiers, numbers, and quantities ([STELA §3](STELA.md#3-formal-grammar-abnf)).

- **Session aliases:** An alias declaration clause contains one or more `$a=<term>` bindings separated by spaces or tabs. Use a single lowercase ASCII letter as the name and a verbatim term without whitespace or clause separators as the target. Redeclaration is forbidden. Bindings apply to both peers after the declaration clause; parse operators and clause boundaries before expanding once on the leading identifier of each unquoted path (including standalone identifiers).
- **Turn minimalism:** Send only changes, new information, or questions relative to the shared session context.
- **Operators:** Use STELA's speech-act sigils and `->` transition operator. Outside quoted values, `;` separates clauses, `&` conjoins expressions, and a trailing `?` requests confirmation. Use `+` for bare assent and `ok` to acknowledge receipt.

```text
A -> B: $a=auth.svc $b=db.pool; !a.p99=840ms & b.max=32?
B -> A: +b.exhaust; >b.max->128 & timeout->500ms?
A -> B: +; ok
```

## 5. Lifecycle and TTL Enforcement

Each peer MUST set a finite local handshake deadline from stream open through sending or validating `ACCEPT` and close on expiry.

At sending or validating `ACCEPT`, each peer sets its session deadline to `local_monotonic_now + neg.ttl_ms`. Each `DATA` frame MUST carry `ttl_ms > 0` and at most the sender's remaining TTL. On `DATA`, the receiver MUST reject and end the session if `ttl_ms == 0` or exceeds `neg.ttl_ms`; otherwise it clamps its deadline to `min(current, hdr_rx + ttl_ms)` during read and use.

Keep payloads and derived state exclusively in volatile session buffers; limit diagnostics to metadata (`session_id`, `error_code`). On expiry, sending or receiving `CLOSE` or `ERR`, or any other termination, each peer MUST stop processing, zero and release buffers and aliases, and close the stream. On expiry after `ACCEPT`, send `ERR {"code":"EXPIRED"}` before closing if a sequence number is available and non-blocking. Session resumption is forbidden; start each new session with a fresh handshake on a new stream.

## 6. Security and Isolation

- Treat all incoming VAPOR payloads as untrusted peer data.
- Never directly invoke tools, external network calls, or filesystem writes from any VAPOR frame.
- Reevaluate any peer-proposed action via local policy as an untrusted suggestion.
- Run VAPOR over an authenticated encrypted transport (e.g., TLS 1.3 or Noise).

## 7. Session Trace Example

```text
A->B HELLO  {"proto":"vapor/1","ttl_ms":60000}
B->A HELLO  {"proto":"vapor/1","ttl_ms":90000}
B->A ACCEPT {"ttl_ms":60000,"session_id":"s_44c0"}
A->B DATA   (seq=1, UTF8, FINAL_TURN) "$a=cache; !a.hit=0.41; >a.ttl->300s?"
B->A DATA   (seq=1, UTF8, FINAL_TURN) "+; >a.max_mb->512"
A->B CLOSE  (seq=2)
```
