# Contributing to Journay

Submit public, cleared-for-publication material in a PR to traveler. The Git
repository and PR may be public even while a story is held from the editions.
Confirm permission to publish the text, byline, photos and any video across
editions and distribution channels. Include photo descriptions and credits.

Use one directory per story, such as `stories/night-train/`. A slug starts with
a lowercase letter and uses lowercase ASCII letters, digits and hyphens. Put
the article in `index.md` with TOML front matter:

```markdown
+++
title = "Night train"
byline = "Contributor's public byline"
photos = ["platform.jpg"]
+++
The station clock struck midnight.

![The empty platform under the station clock](platform.jpg)
```

Place listed photos beside the article. Use lowercase media filenames. For a
contributed video, add `video = "departure.mp4"` (MP4 or WebM) to the front
matter and include the file. Omit unused media fields. Use paragraphs,
headings, lists and descriptive Markdown links. Use local photos and absolute
http or https links for external references. Prefer https when the site offers
it. Avoid embedded players, raw HTML, Hugo
shortcodes and layout-dependent formatting. All editions use this single source.

An editor releases a volume by adding `volumes/N/release.toml` and the cover
image beside it. For example, replace the sample date, assets and slugs below
with the actual release details. The list is the reading order.

```toml
released = 2024-03-01
cover = "cover.jpg"
cover_alt = "A train waiting beside the platform"
stories = ["night-train"]
```

Keep released volume numbers and story slugs stable. A story enters one
volume. Only listed articles and explicitly declared media enter the build.
Run `python3 test_release.py` and `python3 build.py` from this directory before
submitting. Review the generated volume, images, capsule and feed. Keep
fixture releases out of the live source. Deployment and social posting are
separate editor actions described in the README.
