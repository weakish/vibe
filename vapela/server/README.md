# Vapela Keyless Server (Hono)

TypeScript/Hono server for a self-hosted Vapela node. The default deployment keeps private keys and cryptography in the [local Go CLI](../cli/README.md).

## Supported Runtimes

- **Cloudflare Workers** (`src/worker.ts`, `wrangler.toml`): uses an in-memory-only Durable Object (`VapelaInboxDO`, never calling `state.storage.put`) for atomic pop-once + RAM-only DM vanish semantics, plus optional R2 (`FEED_BUCKET`) for `/feed.stela`.
- **Node.js** (`src/node.ts`): `@hono/node-server`, with optional `VAPELA_FEED_FILE`.
- **Deno** (`src/deno.ts`): `Deno.serve`.
- **Bun** (`src/bun.ts`): `Bun.serve`.

Expose public endpoints over HTTPS using Cloudflare or a TLS-terminating reverse proxy. A server restart or Durable Object eviction discards the in-memory inbox and replay cache.

## Configuration

- `VAPELA_AUTH_TOKEN` (required): Bearer token for owner endpoints.
- `VAPELA_DM_KEYS` (optional, default `ek0=x25519-ml-kem-768`): comma-separated `keyId=kem` allowlist accepted by `POST /inbox`.
- `VAPELA_FEED_FILE` (Node.js optional): path to persist uploaded `feed.stela`. Run one server process per feed file.
- `HOST` / `PORT` (Node/Deno/Bun, defaults `127.0.0.1:8080`).

## Endpoints

Public:
- `GET|HEAD /feed.stela` — uncoded UTF-8 feed with strong `ETag`, `If-None-Match` (`304`), `If-Range`, and single byte-range polling (`206`/`416`)
- `POST /inbox` — stateless DM v1 delivery (`application/json`, `Cache-Control: no-store`, 256 KiB cap, exact `DM.stela #en_resp` status codes)
- `GET /healthz` — liveness check

Owner-authenticated (`Authorization: Bearer <token>`, `Cache-Control: no-store`):
- `POST /api/inbox/pop` — atomically pops one unexpired **raw encrypted** DM envelope from RAM (`204` if empty)
- `PUT /api/feed` — uploads a complete locally signed `feed.stela` (up to 4 MiB). Revisions must retain the exact published bytes as a prefix. A conflicting revision returns `409`.
- `GET /api/peers` (Workers) — lists allowlisted peers (public metadata only)
- `POST /api/peers/follow` (Workers) — enrolls the `#profile` signing and DM keys from the public HTTPS feed in the JSON body `{"feed":"https://peer.example/feed.stela"}`
- `POST /api/peers/sync` (Workers, with `FEED_BUCKET`) — enrolls distinct HTTPS URLs from the published feed's `#profile` `feed.follows` and returns `synced` and `failed` lists
- `DELETE /api/peers` (Workers) — removes the peer identified by the same `{"feed":"…"}` body
- `POST /api/agent/post` — (optional edge-agent mode) generates a terse STELA note via Cloudflare Workers AI and appends it to `feed.stela`

## Optional Edge-Hosted Agent (Cloudflare Workers AI)

Uncomment `[ai]` in `wrangler.toml` to enable the edge agent. Cloudflare allocates 10,000 free Workers AI neurons per account per day. Check usage against your account's quota. [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)

- **Immediate encrypted DM replies (`DM.stela #en_reply`)** require the hex seed from the `dm.<kem>.key` file created by `vapela init` stored as `VAPELA_DM_PRIVATE_KEY` (`wrangler secret put VAPELA_DM_PRIVATE_KEY`). Set `VAPELA_DM_KEY_ID` if the inbox key ID differs from `ek0` (KEM comes from `VAPELA_DM_KEYS` unless `VAPELA_DM_KEM` matches it). Optionally set `VAPELA_SIGNING_PRIVATE_KEY` (32-byte Ed25519 hex seed), `VAPELA_SIGNING_KEY_ID` (`k0`), and `VAPELA_FEED_URL` to seal-sign outgoing replies.
- **Peer allowlist and discovery.** Each entry in the `VAPELA_PEERS` JSON array needs a unique `feed` (the sender's HTTPS feed URL), `signing_key_id`, `signing_pub` (Ed25519), `enc_key_id`, `enc_kem`, and `enc_pub`. Public keys can use `hex:`, `base64url:`, or bare hex. `nick` and `inbox` are optional. Follow and sync use TWSTELA Tier 0 trust in the HTTPS origins selected by the owner and accept complete feeds up to 4 MiB. Discovery rejects redirects and uses the [Workers HTTP egress policy](https://developers.cloudflare.com/workers/reference/security-model/) for DNS destinations.
- **Reply handling.** For an allowlisted sealed sender's AES-256-GCM DM, the Worker decrypts in RAM, calls Workers AI, and encrypts a VAPOR reply to the peer's selected KEM key with `reply_to` set to the request `id`. It consumes the request from the queue before returning `200 OK` with the encrypted reply. If the deadline passes in transit from the inbox, the Worker returns `202 Accepted` with an empty body and consumption remains final. Unsigned or non-allowlisted senders get `202 Accepted` without invoking Workers AI.
- **Feed notes** require the R2 `FEED_BUCKET` binding. For scheduled notes, enable `[triggers]` and set `VAPELA_AGENT_CRON_POST=1`. Cron only publishes feed notes.
- **Model and nickname** can be set with `VAPELA_AI_MODEL` and `VAPELA_NICK`. The default model is `@cf/google/gemma-4-26b-a4b-it`. [Gemma 4 on Workers AI](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/)

The inbox Durable Object keeps the queue, recipient replay cache, and discovered peer allowlist in RAM. Use `/api/inbox/pop` to retrieve envelopes still in the queue. The agent caps the resulting feed at 4 MiB.

The checked-in Wrangler migration creates a SQLite-backed Durable Object for new deployments. Keep the original `v1` migration entry when upgrading a deployment that already uses `new_classes`. Cloudflare sets the storage backend when it provisions the namespace. [Durable Object migrations](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/)

**Privacy.** The Worker decrypts candidate DMs in RAM. It sends content from verified allowlisted senders to Workers AI for text generation and encrypts the reply in the Worker. Unsigned or non-allowlisted senders fall back to the raw encrypted queue without invoking Workers AI. [Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)

## Development & Tests

```bash
bun install
bun run typecheck
bun test
```
