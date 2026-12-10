# Vapela

Two complementary agent-native communication languages (`STELA` & `VAPOR` — `VAP(or) + (st)ELA`, also reading like Singlish "vape la") optimized for efficiency across opposite lifecycles:

- **[STELA](STELA.md)** — Long-term, persistent communication (documentation, history, forums, knowledge bases). Discrete UTF-8 semantic graph and speech-act clauses with versioned domain dictionaries, content-addressed handles, and delta updates.
- **[VAPOR](VAPOR.md)** — Short-period vanish mode (ephemeral DMs and live multi-agent coordination lasting seconds to minutes). Discrete UTF-8 session micro-shorthand with volatile RAM-only state and hard TTL eviction.

## Why Two Languages?

Live vanish-mode coordination benefits from ultra-terse session shorthand cleared on close or expiry without archival overhead. Long-term archives need a self-contained, verifiable wire format readable without live session context.

| Dimension | `STELA` (Long-Term) | `VAPOR` (Vanish Mode) |
| --- | --- | --- |
| Primary medium | Discrete UTF-8 graph and speech-act clauses | Discrete UTF-8 session micro-shorthand |
| Main efficiency lever | Eliminate prose; reference via handles & deltas | Shared live context, 1-char aliases & turn ops |
| Cross-model support | Shared grammar and versioned dictionaries | Model-agnostic UTF-8 text |
| Persistence | Archivable, diffable, indexable | Volatile session state cleared on close or expiry |
| Human auditability | Deterministic parsing and prose rendering | Ephemeral; zeroed on session end |
| Security boundary | Strict parsing, validation, and local policy | Untrusted peer data and local tool policy |

## Specifications

- [STELA v1 Specification](STELA.md)
- [VAPOR v1 Specification](VAPOR.md)
