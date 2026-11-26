# Language Acquisition Time Tracker

Local-first YouTube language acquisition time tracker implemented in TypeScript end-to-end across five targets (shared core, web, standalone MV3 browser extension, Android/iOS mobile, and server).

See [SPEC.md](./SPEC.md) for the full product specification, [docs/POLICY.md](./docs/POLICY.md) for YouTube/store policy caveats and workarounds, and [docs/THREAT_MODEL.md](./docs/THREAT_MODEL.md) for the E2EE security model.

## Workspace Layout

- `packages/core` (`@tracker/core`): Runtime-neutral domain engine, 4 import parsers + preview engine, timezone/DST day attribution, conflict review queue, undo stack, causal HLC op-log with tombstones & device-edit conflicts, XChaCha20-Poly1305/Ed25519/X25519 E2EE, encrypted backup/restore, and sync clients.
- `packages/server` (`@tracker/server`): Bun + SQLite server supporting both `public_e2ee` (ciphertext-only storing relay + non-storing WebSocket P2P signaling) and `self_hosted_unencrypted` (runs shared `@tracker/core` projections on the server).
- `packages/web` (`@tracker/web`): React + Vite local-first web app with IndexedDB persistence.
- `packages/extension` (`@tracker/extension`): Standalone Manifest V3 browser extension (works 100% locally with no account or server).
- `packages/mobile` (`@tracker/mobile`): React Native (Expo) app for Android & iOS using `expo-sqlite`, `expo-secure-store`, and `react-native-webrtc`.

## Commands

Run from `tracker/`:

```bash
bun install
bun test              # Run core, server, and extension test suites
bun run typecheck     # Typecheck all 5 packages
bun run build         # Typecheck core + build web (Vite) + build MV3 extension (dist/)
bun run dev:server    # Start server (default TRACKER_SERVER_MODE=public_e2ee)
bun run dev:web       # Start web dev server
```

## Pairing and live sync

In the web or mobile app, create a pairing request on the joining device and copy it to the device sharing its vault. Create an offer there, copy it back, and use **Check Pairing Code** on the joining device. Compare the displayed codes directly and enter the matching code on both devices. Create the encrypted key transfer on the sharing device, then copy and accept it on the joining device.

Set the relay URL on both devices to the same tracker server. Start live sync on both devices within 15 seconds. Each device waits for a signed receipt from a peer before reporting success. Use **Sync via E2EE Relay** for delivery when the other device is offline.
