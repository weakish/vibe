# Journay

Journay is the working title of a traveler-contributed magazine.

## Publication

A story joins the upcoming volume once any one editor approves it and it is merged.
The editors publish when they judge there is enough material. There are no fixed
publication dates, required themes, or article quotas.

For each volume, the editors choose the reading order and cover, assign the next
sequential volume number, and give the actual publication date. If a volume
spans multiple installments, the editors can add issue numbers later.

Journay launches with digital volumes only. If readers want to buy physical
copies to support the project, the editors may consider offering them later.

## Build and release

Use Python 3.11+, Git and [mise](https://mise.jdx.dev/). From this directory run
`mise install` to get the Hugo version pinned in `mise.toml`, then run
`mise exec -- python3 test_release.py` and `mise exec -- python3 build.py`.
Add `--drafts` to that build to preview unreleased stories at `/draft/<slug>/`
in the web edition only, then run `python3 -m http.server 8000 --directory dist/web`.
The feed, Gemini capsule and IPFS bundles stay limited to released volumes.
The empty archive is intentional until an editor releases volume 1.

For publication, pass `--base-url` with the site's actual HTTPS URL, including
any hosting subpath. On GitHub, set the repository variable
`JOURNAY_PUBLIC_URL`. The Journay editions workflow tests and builds changes
on traveler and attaches the three editions as a downloadable artifact.
A local build uses the same entry point. See [contribution and release
formats](AGENTS.md) for adding a story or selecting a volume.

- Serve the contents of `dist/web/` from the configured URL on a static host.
  Subscribe at `feed.xml`. Each volume has one permanent URL and RSS item.
- Copy the contents of `dist/gemini/` to a Gemini server's capsule root or
  subdirectory. Configure it to serve `.gmi` as `text/gemini; charset=utf-8`
  and use `index.gmi` as the directory index.
- Each `dist/ipfs/N/` is a complete volume. Open its `index.html` offline.
  With a running Kubo node, an editor can run
  `ipfs add -Qr --pin=true dist/ipfs/1` for volume 1. Retain the returned
  directory CID and serve `ipfs://<CID>/index.html`. Keep the pin on an
  online node or replicate it with a pinning provider before sharing the CID.

## Distribution

After deploying, run `python3 distribute.py 1` to preview volume 1's public
announcement, canonical URL, contributed video paths and channel choices.
The build and workflow use no social credentials.

- **Mastodon.** Set `MASTODON_ORIGIN` to the HTTPS instance origin and
  `MASTODON_TOKEN` to an editor token with `write:statuses`. Run
  `python3 distribute.py 1 --send mastodon` once per released volume.
- **PeerTube.** When the preview lists a contributed video, set
  `PEERTUBE_ORIGIN`, `PEERTUBE_TOKEN` (upload permission), and
  `PEERTUBE_CHANNEL_ID`. Run `python3 distribute.py 1 --send peertube --video
  SLUG/FILE.mp4`, substituting the exact listed path. Each invocation uploads
  one public video. Keep the returned video identifier. Check the service
  before retrying an interrupted upload or announcement.
- **Optional, manual.** Editors can adapt the announcement and contributed
  media for Reddit, Facebook, Instagram, TikTok, X, Threads, Bluesky or YouTube.
- **Deferred.** Lemmy and Pixelfed have no release step.

Keep tokens in the editor's environment. The send commands require curl.
