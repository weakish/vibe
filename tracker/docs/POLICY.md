# YouTube & Platform Policy Notes and Workarounds

This project implements all four evidence import methods described in `SPEC.md`. Several features interact with YouTube Data API Terms of Service, Google policies, or browser extension store policies. Review these constraints before distributing a public multi-user hosted service or publishing to extension stores.

## 1. YouTube Data API Derived Metrics & Data Retention

- **Policy risk:** The [YouTube API Developer Policies](https://developers.google.com/youtube/terms/developer-policies) and [Additional Derived Metrics Policy](https://developers.google.com/youtube/terms/derived-metrics-policy) restrict creating derived/aggregated metrics from YouTube API data, combining API data with third-party sources, and storing API metadata indefinitely beyond cache limits.
- **What is implemented:** Core parsers and JSON import/preview flows for YouTube Data API liked/disliked video payloads (`parseYouTubeApiRatings`) and public playlists (`parsePublicPlaylist`), ISO-8601 duration parsing, and aggregation into language acquisition totals. Live OAuth token exchange / API network fetching is left unwired until an OAuth client ID is configured.
- **Workarounds:**
  1. **Google Takeout manual export (`takeout_history`, `takeout_playlist`, `takeout_likes`, and `subscriptions.csv`):** User-exported personal activity, playlist, and subscription files do not use the YouTube Data API.
  2. **User-entered / user-adjusted durations:** Users can enter or adjust credited duration locally (`setVideoCreditedDuration`), which is user-authored data rather than API-cached metadata.
  3. **Apply for Google's derived-metrics exception** before operating a public OAuth client that persists API-derived totals.

## 2. `videos.list` `myRating` 1,000-Video Cap & Missing Rating Timestamps

- **Platform limitation:** `videos.list(myRating=like|dislike)` returns at most the 1,000 most recent rated videos even when `pageInfo.totalResults` is higher, and `snippet.publishedAt` is the video upload date (not the like/dislike date).
- **What is implemented:** `parseYouTubeApiRatings` explicitly detects when results are capped (`isCapped: true`), marks the import preview/batch as `partial`, and **never** uses `snippet.publishedAt` as a watch or rating date.
- **Workarounds:**
  1. Use `playlistItems.list` on the likes playlist (`LL`) where `snippet.publishedAt` approximates playlist addition time, or Google Takeout exports.
  2. Use a dedicated **public playlist** (`public_playlist`) for language immersion videos — avoids OAuth scopes and preserves playlist addition order/dates.
  3. Run periodic incremental imports so older ratings are captured locally before rolling past the 1,000-video window.

## 3. Browser Extension DOM Reading (History & Likes)

- **Policy & fragility risk:** Reading signed-in YouTube pages (`/feed/history`, `/playlist?list=LL`) from a browser extension may conflict with YouTube's Terms of Service (automated access/scraping clauses) and Chrome Web Store / Firefox Add-ons review policies. Page DOM selectors also change without notice.
- **What is implemented:** `packages/extension` provides a standalone local-only MV3 extension with explicit user-triggered page scanning (`SCRAPE_PAGE`) and preview-before-apply. It leaves timestamps undated when the DOM does not expose reliable timestamps.
- **Workarounds:**
  1. **Sideload / self-load unpacked** (`packages/extension/dist`) for personal local-only use.
  2. Prefer **Google Takeout JSON import** in the web or mobile app for store-distributed builds.

## 4. Audio-Based Language Detection (Not Implemented)

- **Policy risk:** YouTube API policies prohibit downloading audiovisual streams without prior written approval. Audio language detection is intentionally not implemented; users rely on channel defaults, video metadata (`defaultAudioLanguage`), and manual per-video language overrides.
