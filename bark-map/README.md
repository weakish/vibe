# Barkmap (`bark-map`)

Official name **Barkmap**, code name `bark-map`: a crowdsourced map of **real aggressive-dog sightings** to protect humans, cats, and other dogs.

Strict rebuild of the [HKmap.live](https://en.wikipedia.org/wiki/HKmap.live) loop — same low-bandwidth, click-to-report, vote-to-verify model — but pins are aggressive dogs, not police. V1 supports **website submissions only**; the Telegram bot comes later.

## Why not the existing apps?

- `Rocky's Map`, `Barkeez`, `Amico Fido`: poison-bait / general danger warnings where aggressive animals are one subtype, expiry-driven.
- `GoodPaws`, `WalkWise`, `Paws Near Me`: reactive-dog walk helpers (avoid crowds/triggers).
- Toronto / Minneapolis / San Antonio registries, `BiteDB`: court-declared or press-aggregated history, city-locked, not live avoidance.

None is a live *avoid this aggressive dog now* map for humans, cats, and dogs. That is Barkmap.

## How it works (v1)

1. Serve `index.html` over HTTP (static, Leaflet via CDN only in map mode; `?text=1` skips Leaflet CSS/JS and tiles). If that CDN load fails, the list and form still start and the map pane shows the error. Chromium and Safari block its module imports on `file://`.
2. Click / tap the map to set a pending location, or `Locate me` to center the view and use your GPS as the pending pin. The report payload stays in `localStorage` in v1; map tiles still request the viewport from OSM.
3. Pick `target` (`human` 🧍 / `dog` 🐕 / `cat` 🐈), `situation` (`roaming` / `off-leash` / `leashed` / `yard`), `severity` (`warning` / `chase` / `bite`), optional note (max 280 chars).
4. Submit: raw pin kept locally for duplicate checks; the map shows the **fuzzed pin (3 decimals, ~100m)**. The list shows those same reports without coordinates. Votes apply to that stored report.
5. Verify crowd-side, HKmap-style:
   - `Still there` (+1 confirm, extends expiry 24h from that vote)
   - `Gone / false` (+1 dispute; `3+` disputes with margin `2` over confirms removes, like Barkeez rejections + HKmap BAN)
   - Reports expire after 24h without confirmation; list/map cap at newest 100
   - Duplicate hint when a same-target sighting is within 150m and 1h (raw location, not the fuzzed pin)
6. Storage is `localStorage` only in v1 (`barkmap.reports.v1`, newest 500 kept on disk, newest 100 shown). No server, no account.

## Privacy / safety rules

- Never post owner names, human photos, exact house numbers, or license plates.
- Fuzzy pins only; do not confront owners; emergencies → local animal control.
- False reports are removed by disputes. There is no owner identity or block list in v1.

## Stack

- Zero-dependency static site: `index.html` + `src/reports.js` (pure logic) + `src/store.js` (`localStorage`) + `src/app.js` (Leaflet glue) + `src/styles.css`
- Tests: Node built-in `node --test`, no install needed

## Commands

```sh
cd bark-map
npm test    # node --test test/*.test.js
npm run check  # node --check src + test files
```

Serve the directory over HTTP, e.g. `npx serve .` or `python3 -m http.server`. Chromium and Safari block module imports when `index.html` is opened as a `file://` URL.

## Roadmap

- Telegram bot intake (`@barkmapverify`-style password + photo/location submit) — deferred to v2, mirroring HKmap.live's `@hkmapverify_bot` flow
- Shared backend + moderation queue + trusted ground crew / live-channel ingestion
- Owner dispute channel, PGP contact, multilingual UI

## Known gaps (v1)

- `localStorage`-only: reports do not sync across devices/browsers
- Leaflet + OSM tiles need network; text mode (`?text=1`) skips those assets. Map pan/zoom/locate reveals the viewport to the tile server even though reports stay local.
- Map defaults to Hong Kong view (HKmap lineage); geolocation optional
- No auth/rate-limit yet — v2 bot + server will add it
