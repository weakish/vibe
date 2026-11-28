# Threat Model & Cryptography Notes

## Cryptographic Primitives (`@tracker/core/src/crypto.ts`)

Uses audited `@noble/*` pure-TypeScript primitives across all five targets:

- **Authenticated Encryption:** `XChaCha20-Poly1305` (24-byte random nonce, AAD bound to `vaultId`, `keyVersion`, `opId`, `deviceId`, `hlc`).
- **Key Derivation:** `HKDF-SHA256` for subkey derivation; `scrypt` for passphrase-protected encrypted backups.
- **Device Identity & Pairing:** `Ed25519` signatures on every encrypted op envelope and key transfer; `X25519` ephemeral ECDH for pairing key transfer; 6-digit Short Authentication String (SAS) comparison code verified out-of-band (QR/visual match).

## Threat Scenarios

1. **Compromised Public Relay Server (`public_e2ee` mode):**
   - Sync stores only `EncryptedOpEnvelope` rows (`ciphertextHex`, `nonceHex`, `signatureHex`). Sync encrypts video IDs, titles, languages, durations, and dates.
   - **Metadata exposure:** The server still observes `vaultId`, `deviceId`, `opId`, `hlc`, ciphertext sizes, IP addresses, and sync timing. It can delay, withhold, or delete envelopes.
   - **On-demand video metadata:** A lookup sends the selected video IDs to the configured provider. In proxy mode the tracker server sees these IDs and forwards them upstream. The metadata route uses no vault credentials and stores no lookup records in the tracker database.
   - Plaintext `/api/selfhosted/*` routes return `403 Forbidden` in `public_e2ee` mode.
2. **Compromised Client / Browser Memory:**
   - JavaScript/TypeScript runtimes (and Wasm linear memory readable from JS) cannot guarantee deterministic zeroization of key material in RAM. Treat an actively compromised browser/device as able to read its local vault.
   - Mobile clients store device identity and vault keys in OS Keychain / Keystore (`expo-secure-store`).
3. **Device Removal & Revocation Limits:**
   - `revokeDevice` adds a `deviceId` to `revokedDeviceIds`; peers reject future envelopes from that device.
   - **Limitation:** Revocation does **not** remotely wipe data already copied to the removed device, nor does it retroactively rotate the vault key for past ciphertext. Rotate `vaultKeyHex` + `keyVersion` when removing a compromised device.
   - **Revocation & Fresh Device Restoration:** A removed device that retains the vault key could hypothetically sign a `RestoreInheritCertificate` to rejoin the vault under a fresh device ID. For a language acquisition listening-hours tracker, we deliberately prioritize seamless backup restoration with just the backup passphrase over requiring surviving device approval or separate root recovery keys. When a revoked device must be strictly blocked from all future syncing, rotate `vaultKeyHex` + `keyVersion`.
4. **Malicious Pairing:**
   - Both devices compute the six-digit comparison code from the vault ID and both device IDs and public keys. Users compare the displayed codes directly before the joining device accepts a key transfer signed by the inviter.
5. **Key Loss & Backup/Restore:**
   - Lost vault keys make server-stored ciphertext permanently unrecoverable.
   - A restoring device signs new encrypted envelopes for recovered operations and attaches a vault recovery certificate. Replay preserves the original operation IDs, authors and timestamps so stored conflict resolutions still apply.
   - Neither a sync peer nor a non-storing relay is a backup. Use `exportEncryptedBackup` with a strong passphrase stored separately, and test `restoreEncryptedBackup` on a fresh device.
6. **Self-Hosted Unencrypted Mode (`self_hosted_unencrypted`):**
   - Explicitly separate trust model: intended only for single-user self-hosted deployments where the user trusts the server host to run shared `@tracker/core` projections on plaintext ops.
