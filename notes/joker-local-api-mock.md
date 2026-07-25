# Joker as a local REST API mock

Notes from a 2026-07-25 survey: using **[Joker](https://github.com/candid82/joker)** (Clojure-like interpreter in Go) as a lightweight **local stand-in** for a production REST API, so a client SDK can talk to `localhost` instead of the internet backend.

Production shape assumed: **SDK → REST → MongoDB** (no direct DB access from the client). Local mock only needs to match HTTP routes / status / JSON bodies.

## Summary

| Piece | Role |
| --- | --- |
| `joker.http/start-server` | Blocking HTTP server; handler gets a request map, returns a response map |
| `joker.json` | Encode/decode JSON for bodies and Bolt-stored documents |
| `joker.bolt` | Embedded key/value DB (BoltDB) — light local persistence |

**Fit:** small local fake API for SDK/integration tests. **Not** a production API stack, and **not** a MongoDB replacement — only a store behind the same REST façade.

Docs: [Joker stdlib](https://candid82.github.io/joker/), [`joker.http`](https://candid82.github.io/joker/joker.http.html), [`joker.bolt`](https://candid82.github.io/joker/joker.bolt.html).

---

## Why Joker here

- Fast startup native binary; batteries-included stdlib (no JVM / Node install for a tiny mock).
- HTTP server and client in `joker.http`; JSON in `joker.json`.
- SDK never sees Mongo — mock only has to speak REST.

**Not suitable as a general production backend:** naive AST interpreter (performance is a non-goal), effectively single-threaded, thin HTTP surface (no middleware ecosystem), no shutdown API on the server helpers.

---

## Stack pieces

### `joker.http/start-server`

Starts a TCP HTTP server and **blocks**. Handler receives a map (`:request-method`, `:uri`, `:query-string`, `:headers`, `:body`, …) and must return `{:status … :headers … :body …}`. Optional SSE via `:sse` channel. Also: `send` (client), `start-file-server` (static files).

Caveats from the docs: whole request/response body buffered as strings; no server handle / graceful shutdown (run under `go` if the process must keep doing other work); client `send` has no timeout option.

Sketch:

```clojure
(joker.http/start-server "127.0.0.1:8080"
  (fn [req]
    {:status 200
     :headers {"Content-Type" "application/json"}
     :body (joker.json/write-string {:ok true :uri (:uri req)})}))
```

### `joker.json`

`read-string` / `write-string` (and stream helpers) for request/response bodies and for values stored in Bolt as JSON strings.

### `joker.bolt` (not SQLite)

Joker has **no SQLite**. Built-in embedded store is **BoltDB** via `joker.bolt`: open file → buckets → string key/value get/put, prefix scan, sequences.

Rough mental map vs Mongo (for mock design only):

| Mongo | Bolt (practical stand-in) |
| --- | --- |
| Collection | Bucket |
| `_id` / document | Key → JSON string value |
| Rich queries / aggregation | DIY in handlers (get by id, prefix scan) |

Bolt is an in-process KV file DB — closer to “embedded map on disk” than to Mongo. Fine when the mock only needs CRUD-by-id and a few lookups implemented in route handlers.

---

## Architecture

```
Production:  SDK ──REST──▶ API backend ──▶ MongoDB
Local test:  SDK ──REST──▶ Joker mock  ──▶ Bolt / memory / JSON fixtures
```

Point the SDK base URL at `http://127.0.0.1:8080` (or similar). Implement the **subset of endpoints** the SDK tests need; seed Bolt (or in-memory maps) with fixtures.

---

## When this is enough / when to switch

**Enough when**

- Few REST endpoints; fixture or CRUD-by-id data
- Single local process, low concurrency
- Goal is SDK plumbing tests, not DB fidelity

**Switch when**

- You need real SQL → another runtime with SQLite (e.g. Bun `bun:sqlite`)
- You need Mongo-like queries or wire compatibility → ephemeral Mongo / memory server, not Bolt
- API surface grows large (auth matrices, uploads, complex routing) → Hono/Flask/JVM Clojure/etc.

---

## Related options (out of scope for this note)

- **Squint + Hono** on Node/Bun/Deno — JS-edge friendly; multi-runtime REST
- **Cloudflare Workers** — JS/WASM isolates; **Joker cannot run there** (native Go binary). Near-edge containers (e.g. Cloudflare Containers, Fly.io) could host a Joker binary if ever needed, but that is overkill for a local SDK mock
