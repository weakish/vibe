# Vapela Keyless Server (Hono)

Keyless TypeScript/Hono server for a self-hosted Vapela node. Holds **no private keys** and performs **no signing or encryption** — pair it with the local Go CLI in [../cli/](../cli/README.md).

## Supported Runtimes

- **Cloudflare Workers** (`src/worker.ts`, `wrangler.toml`): uses an in-memory-only Durable Object (`VapelaInboxDO`, never calling `state.storage.put`) for atomic pop-once + RAM-only DM vanish semantics, plus optional R2 (`FEED_BUCKET`) for `/feed.stela`.
- **Node.js** (`src/node.ts`): `@hono/node-server`, with optional `VAPELA_FEED_FILE`.
- **Deno** (`src/deno.ts`): `Deno.serve`.
- **Bun** (`src/bun.ts`): `Bun.serve`.

Expose public endpoints over HTTPS using Cloudflare or a TLS-terminating reverse proxy. A server restart or Durable Object eviction discards the in-memory inbox and replay cache.

## Configuration

- `VAPELA_AUTH_TOKEN` (required): Bearer token for owner endpoints (`POST /api/inbox/pop`, `PUT /api/feed`).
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

## Development & Tests

```bash
bun install
bun run typecheck
bun test
```
