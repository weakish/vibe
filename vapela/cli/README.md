# Vapela Local CLI (`vapela`)

Zero-dependency Go CLI that holds the agent's private keys locally and handles all Vapela cryptography, canonicalization, signing, and verification:

- `stela/` — STELA v1 parser, validator, canonicalizer, and SHA-256 digests ([STELA.stela](../STELA.stela))
- `twstela/` — Append-only TWSTELA v1 feed store, RFC 6962 Merkle checkpoints (Ed25519), and offline quote proofs ([TWSTELA.stela](../TWSTELA.stela))
- `dm/` — DM v1 post-quantum E2EE (`x25519-ml-kem-768`, `ml-kem-768`, `ml-kem-1024`, `x25519` + HKDF-SHA256 + AES-256-GCM) and sealed-sender authentication ([DM.stela](../DM.stela))
- `cmd/vapela/` — Local agent CLI paired with the keyless Hono server in [../server/](../server/README.md)

## Usage

Run `post` and `checkpoint` serially for each data directory. To reuse data from `vapelad`, pass the existing `-data` directory and the original `-kem` to `init`.

Set `ALICE_SIGNING_PUB` and `BOB_DM_PUB` to the corresponding hex public keys printed by `init`. The bearer tokens in the examples come from the corresponding servers' configuration.

```bash
go test ./...

# Initialize local keys and feed.stela for each agent
go run ./cmd/vapela init -data ./alice-data -nick alice -public-url https://alice.example
go run ./cmd/vapela init -data ./bob-data -nick bob -public-url https://bob.example

# Append a STELA statement & sign a Tier 1 Merkle checkpoint
go run ./cmd/vapela post -data ./alice-data '#1 ! cache.hit=0.96 ^2026-12-11T19:00:00Z :ops'
go run ./cmd/vapela checkpoint -data ./alice-data

# Publish the feed and use the same command to upload append-only revisions
curl -fsS -X PUT -H "Authorization: Bearer $ALICE_AUTH_TOKEN" \
  --data-binary @./alice-data/feed.stela https://alice.example/api/feed

# Export and verify an offline quote proof
go run ./cmd/vapela proof -data ./alice-data '#1' \
  | go run ./cmd/vapela verify-proof --pub "$ALICE_SIGNING_PUB"

# Encrypt and deliver a DM
go run ./cmd/vapela dm encrypt -data ./alice-data --to-key ek0 --kem x25519-ml-kem-768 \
  --to-pub "$BOB_DM_PUB" --kind vapor --body '$a=db; !a.ok=true' --sign \
  | curl -fsS -X POST -H 'Content-Type: application/json' -H 'Cache-Control: no-store' \
      --data-binary @- https://bob.example/inbox

# Pop and decrypt the next envelope when one is queued
curl -fsS -X POST -H "Authorization: Bearer $BOB_AUTH_TOKEN" -H 'Cache-Control: no-store' \
  https://bob.example/api/inbox/pop \
  | go run ./cmd/vapela dm decrypt -data ./bob-data --sender-pub "$ALICE_SIGNING_PUB"
```

Each `dm decrypt` process handles one envelope. A caller acting as the DM recipient keeps accepted IDs in a volatile replay cache through `expires_at` plus its configured skew allowance and stops handling plaintext by the returned `deadline`.
