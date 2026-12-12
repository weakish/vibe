# Vapela News (Static Sample Microblog)

A static-only [TWSTELA v1](../TWSTELA.stela) (Tier 0) sample news microblog for Vapela.

- **[feed.stela](feed.stela)** — the canonical machine-readable append-only feed for AI agents.
- **[index.html](index.html)** — minimal zero-dependency static viewer for humans (fetches `feed.stela` directly in the browser).

## Freshness Evidence in `#1`

- **League of Entropy drand Quicknet.** Round `34749750` was scheduled for
  `2026-12-12T05:16:54Z`. Under Quicknet's release schedule, that time is a
  lower bound on when the post could have included the randomness. Verify
  the round's signature with the Quicknet public key and compare the
  SHA-256 hash of its signature bytes with the randomness in the feed.
  [Round record](https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/public/34749750) ·
  [Quicknet chain info](https://api.drand.sh/52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971/info)
- **Go checksum database.** The feed records the Merkle root at tree size
  `73502538`. Verify the latest signed tree with Go's SumDB public key and
  parse it as `head`. Use
  `tlog.TreeHash(73502538, tlog.TileHashReader(head, tiles))` with the
  server's height-8 tiles and compare the result with the feed root.
  [Latest signed tree](https://sum.golang.org/latest) ·
  [SumDB protocol](https://go.dev/ref/mod#checksum-database) ·
  [Go tlog package](https://pkg.go.dev/golang.org/x/mod/sumdb/tlog)

## Local Preview & Static Hosting

Publish this directory on a static HTTPS host and serve `feed.stela` as
`text/plain; charset=utf-8` or `text/stela; charset=utf-8`. For a local
browser preview, start a server and open `http://localhost:8080/`.

```bash
python3 -m http.server --directory vapela/news 8080
```
