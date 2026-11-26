# Language acquisition time tracker

Status: product specification. Research checked 25 November 2026. “Settled” describes requested product decisions; recommendations and open questions are not decisions.

## Problem and outcome

A learner wants a credible estimate of time spent acquiring selected languages from selected YouTube channels, with enough evidence to inspect and correct it. This is not a general screen-time or YouTube usage tracker. The product works locally first, with optional synchronization across web, mobile and browser extension.

## Settled product requirements

### Evidence and imports

The user selects channels and assigns each a language; a video can override its channel's language. Changing a channel's language asks whether to apply it to the channel's existing videos or only to future imports, and shows the affected counts first; per-video overrides are never changed by it. Each import uses one user-selected method. The user can later switch methods to add evidence or cross-check existing records:

1. Manually import a YouTube history export.
2. Authorize an OAuth import of liked videos through the YouTube API.
3. Use a browser extension to read the signed-in user's history or likes.
4. Import a dedicated public playlist.

These are intended options, not claims that all required data, timestamps, permissions or uses are available. Verify feasibility and policy before committing to implementation. The extension can operate as a standalone local-only product.

Preview an import before applying it. Show source, scope, proposed additions, matches, conflicts, exclusions and problems; distinguish a complete import from a partial or failed one. Expose last attempt, outcome, and sync status so stale or incomplete data cannot look current. Preserve source evidence and its provenance alongside user corrections so later imports can be compared and decisions audited. Report unavailable, deleted or unresolvable videos and missing metadata without silently treating them as zero.

### Counting and review

Count a video at most once across imports and sources. The user chooses whether history evidence alone qualifies, or whether like or playlist confirmation is required. A like or playlist entry is evidence, not proof of a complete watch. Under a history-only rule, a video with only like or playlist evidence is evidence-only: visible in the library, not counted. Every library item shows one counting status: counted, evidence-only, pending review or excluded. Switching the qualification rule recomputes all totals and shows the affected counts before it is applied. Use full video duration as an estimate, visibly labelled as such; users can adjust the credited duration, which is then labelled user-adjusted. Repeated views do not add another count.

Each source documents its date kind (watched, liked, added to a playlist, published) and whether that meaning supports a watch claim; only a date that does may place a count on a day. Dates from different sources conflict when they differ by more than one day (calendar boundary: see open decisions). Conflicting dates enter one review queue by default; do not silently choose the earliest. Pending items are excluded from dated totals until resolved. Show the competing dates and sources, permit individual resolution and bulk resolution with affected counts and exceptions, and retain the resolution and underlying evidence. A manual resolution is not reopened by later imports; new differing evidence is recorded and flagged on the item. Users may configure automatic rules; identify their effect and allow corrections. An outcome produced by an automatic rule is re-evaluated and returns to review when later evidence differs from it. Missing or unreliable dates must be visible rather than invented. An undated item that otherwise qualifies counts in lifetime totals and in goals not limited to a period, is labelled undated, and is excluded from daily, weekly and monthly totals until a date is assigned. A source's date must not be represented as a watch date unless its meaning supports that claim.

Provide a searchable library with evidence, date, language, duration and counting status. Users can correct records, exclude items and undo changes. Show daily, weekly and monthly totals, goals and milestones by language. Totals must reflect corrections, exclusions and resolved dates consistently and label credited time as estimated or user-adjusted. No source measures actual watch time.

### Deployment, privacy and continuity

Local operation is the baseline; synchronization is optional. Prioritize direct device-to-device sync and design for a later encrypted server storage or relay. A non-storing relay requires both devices to be available at the same time; do not imply it provides offline delivery or backup. Communicate pending changes, last successful sync and failures.

Public multi-user deployment requires client-side encryption. A self-hosted single-user deployment may optionally disable encryption and run shared logic on the server. Prefer one codebase supporting both modes. Provide backup and restore; a sync peer or non-storing relay alone is not a backup.

## Research and recommendations — not settled decisions

### Comparable products

- [Dreaming Spanish](https://www.dreamingspanish.com/method) organizes progress around comprehensible-input hours. Its language-specific progress is a useful benchmark; this product focuses on evidence from user-selected YouTube channels instead of a curated catalog.
- [Ente Auth offline mode](https://help-content.ente.io/help/auth/features/offline-mode) offers local-only use and warns that a device-protected key may be lost during migration. It recommends an encrypted export and separately held password. Apply that lesson to explicit backup and restore testing, without assuming the same key design.
- [Standard Notes encryption](https://www.standard-notes.com/guide/standard-notes-encryption-explained) describes client-side encryption and a key hierarchy for server-stored ciphertext. Its model illustrates why a server can synchronize data without reading it; metadata exposure and recovery still need separate analysis.
- [Syncthing device identification](https://docs.syncthing.net/intro/getting-started.html) uses device IDs and mutual device configuration. Consider authenticated pairing with a QR code or comparison code, explicit device approval and revocation. A direct connection may require discovery or a relay; validate browser and mobile background constraints.

### Security, recovery and offline changes

Recommend a documented threat model covering a compromised server, metadata leakage, compromised clients, key loss, device removal and malicious pairing. Use established, audited cryptographic primitives and authenticated encryption; do not invent a protocol. Evaluate a device-held account key, authenticated key transfer, recovery secret and encrypted export. Explain that lost keys may make ciphertext unrecoverable, and test restore on a fresh device. Decide key rotation and revocation semantics before promising them.

For offline edits, evaluate an operation log or established synchronization library with stable record identities and idempotent imports. Retain concurrent changes and tombstones long enough to avoid silently resurrecting exclusions or losing corrections. Surface irreconcilable date or field changes for review; test concurrent edits, repeated imports, delayed peers and restore followed by sync. This is a proposal, not a selected conflict algorithm or library. Clearly distinguish evidence-date conflicts from device-edit conflicts, even if presented through a coherent review experience.

### Technology assessment — unselected

| Candidate shared core | Potential fit | Questions to validate |
| --- | --- | --- |
| Kotlin Multiplatform | Shared domain logic with strong Android and native iOS integration; browser support is possible. | Browser extension bundle, web targets, iOS toolchain and server reuse. |
| Rust | Portable core, native and WebAssembly targets, mature SQLite bindings. | FFI and async complexity, browser storage and debugging cost. |
| Go | Productive server tooling and deployable binaries. | Mobile bindings and browser/Wasm size, storage and runtime constraints. |
| Zig | Native interoperability and fine control. | Library maturity, developer availability, mobile and browser integration. |

Prototype import normalization, storage and synchronization across actual targets before choosing. Compare native UI per platform with shared UI for accessibility, platform integration, maintenance and extension constraints; neither is selected. SQLite for self-hosting and PostgreSQL for public deployment are provisional candidates, not commitments. Browser storage, migrations and sync library remain open. Keep deployment-specific storage and encryption behind shared domain interfaces without presupposing server access to public-user plaintext.

## Feasibility and policy gates

- The [videos.list API](https://developers.google.com/youtube/data/reference/rest/v3/videos/list) supports an authenticated liked-video query. Verify pagination, scopes, quota, completeness and whether a trustworthy liked timestamp is available for the chosen route; do not treat publication date as like or watch date. Test revoked access and unavailable items.
- Two further routes to likes dates need testing; neither is verified. The `playlistItems.list` resource documents `snippet.publishedAt` as the time an item was added to the playlist, which for the likes playlist may approximate the like time; check that it applies to the likes playlist, and how unlike and re-like, deletions and any item limit affect it. A Google Takeout liked-videos file reportedly carries a per-row timestamp; verify its columns, timestamp meaning, localization and completeness. Label each date by its verified meaning.
- YouTube documents that [watch history is not available via the API](https://developers.google.com/youtube/data/revision_history). Validate current export formats and coverage, and independently test what signed-in history and likes pages expose to extensions across browsers, pagination and localization. Page data and timestamps are not guaranteed; review extension-store and YouTube terms.
- A public playlist may expose an addition date, which is not necessarily a watch date. Validate access, duplicates, metadata, quota and changes to public visibility. Handle unknown dates and unavailable videos explicitly.
- Name the source of video duration for each import method (API metadata, page data or user entry) and verify its availability and policy status. Define handling for live streams, premieres, changed durations and unavailable videos. The standalone extension cannot assume API access.
- The [YouTube API developer policies](https://developers.google.com/youtube/terms/developer-policies) restrict derived metrics and impose data handling obligations; the [additional derived metrics policy](https://developers.google.com/youtube/terms/derived-metrics-policy) describes an application process for certain use cases. Determine whether proposed duration estimates, aggregation, storage, source combinations and offline use are permitted for each source and deployment before release. Do not assume user consent or encryption overrides those rules.

## Acceptance scenarios

- Import a history export, preview it, then import likes for the same video: retain both evidence records and count at most once under the selected qualification rule.
- Import conflicting dates: show one pending review item, exclude it from dated totals, and update totals after a user resolves it. Bulk resolution shows affected counts and exceptions; automatic rules act only when configured.
- Change a video's language and credited duration, exclude it, then undo: the library and all affected totals reflect each change while source evidence remains inspectable.
- Interrupt an import or sync: show partial or failed status and actionable details; never present the attempt as complete. An offline edit remains available locally.
- Pair two devices, sync after independent edits, and restore a backup to a fresh device: verify convergence or visible review, evidence preservation, and the chosen encryption mode. With a non-storing relay, show that delivery waits for both devices.
- Switch the qualification rule from history-only to include likes: show affected counts before applying; like-only videos change from evidence-only to counted, and totals update.
- Resolve a conflict manually, then import newer evidence with a different date: the resolution stays and the new evidence is flagged. Repeat with an automatic-rule outcome: the item returns to review.
- Change a channel's language: the app asks whether to apply it to existing videos, shows counts, and leaves per-video overrides unchanged.
- Import a history export containing deleted or unavailable videos: they are listed with the missing metadata, not counted as zero, and the import is not shown as complete if required data is missing.
- Use the extension with no account or server: import, review and totals work locally.

## Open decisions

Define calendar timezone and week boundaries, date precision and undated-item presentation; channel identity and renames, multilingual videos, and whether adding a channel re-evaluates existing evidence; whether undo is a synchronized operation; qualification semantics for likes or playlist-only evidence; rules for source removal and corrections; goal periods and milestone defaults; import limits and retry behavior; backup format and recovery UX; pairing, conflict and revocation protocols; platform scope, architecture, storage and sync library. Resolve the policy and source feasibility gates before treating any import or derived total as shippable.
