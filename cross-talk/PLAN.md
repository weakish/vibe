# Cross Talk — MVP Plan

Scope: the lift only. One room, two people, one countdown, no instrument
required, no agent. Everything in `README.md` that is not needed to run that
room is deferred by design, not by schedule.

The MVP is done when two people who share no cheap language can be matched,
talk for a fixed few minutes with no way out except safety, and afterwards see
a retro that reports a crossing one of them noticed.

## Non-goals

These are absent from the code path, not hidden behind flags:

- translation, transcript, gloss, TTS, or any per-utterance meaning
- profiles, browsing, native-speaker search, "my languages" screen
- text chat, video, tabs, feed, or any second activity in the room
- scores, streaks, levels, corrections, comprehension estimates
- agent, tutor mode, cartoon cat, warm-up economy
- aggregate-language matching or any query on the language distribution

## Sequence

Each milestone is shippable and testable on its own. Do not start the next
until the previous one has run with real humans.

### M0 — the spine

- Invite-code signup. No public listing, no profiles.
- **Lane declaration** at scheduling: the variety you want to be heard in for
  this session, plus produce/receive claims scoped to this session only.
- **Scheduled disjoint matching**: fixed window, deferred assignment, pair rule
  = the bridge between each side's produce and the other's receive is empty
  above a defined cheap-bridge threshold. Pairwise only; no global optimizer.
- **Audio-only room**: WebRTC, server-authoritative countdown (7 min default,
  configurable per cohort within 5–10), hard end.
- **Safety exit**: report/hang up ends the session immediately, blocks the
  pair, never available for comprehension grounds, no penalty to the reporter.
- Reconnect only on transport failure. No other session controls.

Acceptance:

- Two matched participants with disjoint claims hold a 7-minute call and the
  room ends itself with no participant action.
- A participant cannot leave for comprehension reasons because no such control
  exists; the only early end is the safety exit.
- Re-entering the app after a session never shows a language profile.
- Matching exposes no API that reads cross-session language statistics.

### M1 — crossing and retro

- **Crossing tap**: one mid-session button, "we switched." No picker, no
  confirmation, no penalty, no undo. Visible to both sides.
- **Marked bridge** requires both sides' confirmation after the room. A tap
  confirmed by the other side is recorded as marked; a crossing without mutual
  confirmation is drift evidence.
- **Retro card**: who crossed first, what the other did next (followed /
  didn't / came back), lane-segment totals as segments not scores, one
  free-text field for the words that crossed over. No rating, no number, no
  comparison to other users.
- **Instrumentation tier, disclosed**: where a language pack exists, post-hoc
  LID labels the crossing events and fills a "possible crossing you didn't
  mark" line. Where it doesn't, the room degrades to the self-report tier and
  the app says so *before* the session. Instrumentation never gates entry,
  matching, or the retro.

Acceptance:

- A session with one tap on one side and none on the other produces a retro
  that names the dynamic without blaming the crosser.
- The retro renders identically (minus the possible-crossing line) in the
  uninstrumented tier.
- Audio is not retained by default. LID runs on the live stream and keeps only
  language labels with timestamps; no recording is stored unless the cohort
  explicitly consents for evaluation.

### M2 — one cohort, live

- Launch invite-only into **one corridor** where disjointness already exists
  across a scheduled window (a crew, a floor, a supply-chain team), not a
  public queue.
- Wait state is legible: "matched at 20:00," or who is being waited for.
- Instrument the two things the product claims: crossings that were *noticed*,
  and invites passed to people who cannot meet anyone.

Acceptance / success:

- At least one session in the cohort ends with a retro containing a crossing
  both sides recognize.
- Invite acceptance comes from the cosmopolitan side (distribution), not from
  matching the anglophone demand pool.
- Safety exits are handled without leaking reporter identity to the pair.

Kill criterion: if a full week of cohort rooms produces no recognized crossing
and empty retros, fix the room or the matching before adding any feature.
Reaching for the agent, tutor mode, or translation at that point is the failure
the README warns about.

## Decisions

1. **Self-report is primary, ASR is opportunistic.** Both tiers ship at M1.
   The room must be whole without any speech stack, because low-resource lanes
   must not get a broken instrument panel.
2. **No recordings by default.** Language labels and timestamps are the only
   derived artifact. This keeps safety review and LID from forcing retention.
3. **Server-authoritative clock.** The countdown is the room's one piece of
   state that cannot be client-owned.
4. **Claims are session-scoped.** "Understands X" exists only for matching this
   one room and is never presented as identity or progress.
5. **No agent path exists.** Tutor-mode fences are not built because the feature
   is not built. When it is, it arrives earned-not-bought, never sold, ≤5% of
   human minutes, excluded from the repertoire learner.

## Minimal data model

- `session` — pair, window, start/end, end reason (`clock` | `safety`),
  instrumentation (`none` | `posthoc_lid`)
- `lane_claim` — session, participant, lane, produce[], receive[]
- `crossing_event` — session, speaker, at, source (`tap` | `lid`), detected
  language (nullable), mutual confirmation (bool)
- `retro` — session, ordered dynamic fields, free-text words crossed
- No `user_language_profile`, no cross-session aggregate used by matching

## Deferred

| Feature | Why not now | Trigger to add |
|---|---|---|
| Tutor mode + cat | superset of the lift, eats the product | lift runs, retros are non-empty |
| Comprehension estimate | requires ASR coverage at the moral center | instrumentation tier has a real base |
| Lane-conditional help | unproven under frustration | cohort reports it as the reason for drift |
| Repertoire learning into matching | only collect `crossing_event` now | enough events to beat declared claims |
| Cross-session narrative | needs repeat pairs, MVP is strangers | a pair requests a second room |
| Group / video | competing activity in the room | never; the lift is pairwise |
