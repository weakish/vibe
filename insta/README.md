# insta

Take one camera photo, flip it over to upload, then let another device scan the
QR code to download it. The photo is never downloaded onto the sender's device;
the server deletes it after the first completed download.

## Stack

- Node.js 20+ built-in HTTP server
- Vanilla HTML, CSS, and JavaScript
- `qrcode` for server-side QR SVG generation
- Node test runner and Playwright

## Run

```sh
cd insta
npm install
npm start
```

Open <http://localhost:3000>. The camera requires a secure context: HTTPS or
localhost.

## Commands

```sh
npm test             # server tests, then Playwright
npm run test:server  # HTTP API and one-time download tests
npm run test:e2e     # fake-camera browser flow
npm run dev          # restart the server on file changes
```

If Chromium is not installed yet:

```sh
npx playwright install chromium
```

## Two-device testing

The QR code uses the host from the request unless `PUBLIC_ORIGIN` is set. If you
open the app at `localhost`, another device cannot reach that hostname. For a
desktop browser with a local camera and a phone downloading the result:

```sh
PUBLIC_ORIGIN=http://192.168.1.10:3000 npm start
```

Replace the address with this computer's LAN IPv4 address. The desktop still
opens `http://localhost:3000`; its QR code points to the LAN address. Opening the
camera UI itself from a phone over plain HTTP will not work because browsers
require HTTPS for camera access.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Listen address |
| `PUBLIC_ORIGIN` | request host | Origin encoded in QR links; set to the external HTTPS origin behind a proxy |
| `DATA_DIR` | `insta/.data` | Temporary photo storage |
| `PHOTO_TTL_MS` | `3600000` | Delete undownloaded photos after one hour |
| `MAX_UPLOAD_BYTES` | `16777216` | Maximum JPEG size |

## Behavior and limits

- The sender keeps the original only as an in-memory blob/object URL. There is
  no download, File System API, IndexedDB, or localStorage write.
- The upload is a raw JPEG (`image/jpeg`), capped by `MAX_UPLOAD_BYTES`.
- Download URLs contain a 192-bit random token and are marked `no-store`.
- A completed download removes the photo. Interrupted downloads leave it
  available for retry, and the one-hour cleanup removes abandoned uploads.
- After deletion, the URL returns `410 Gone`.
- There is no authentication, per-client rate limiting, or recipient
  acknowledgement. Put it behind HTTPS and an appropriate reverse proxy before
  exposing it publicly.
