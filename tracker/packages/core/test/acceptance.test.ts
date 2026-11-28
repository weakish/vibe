import { describe, expect, test } from 'bun:test';
import {
  addGoal,
  addMilestone,
  advanceClockFromOps,
  approveDevice,
  applyBulkConflictResolution,
  applyChannelLanguageChange,
  applyImport,
  applyImportWithOps,
  applyQualificationChange,
  applyTakeoutSubscriptionsWithOps,
  applyTimeZoneChange,
  assignVideoDate,
  buildTakeoutHistoryFilter,
  checkPairingOffer,
  computeTotals,
  createEncryptedKeyTransfer,
  createInitialState,
  createPairingOffer,
  createPairingRequest,
  decryptOpEnvelope,
  encryptOpEnvelope,
  exportEncryptedBackup,
  extractYouTubeChannelId,
  formatDayInTimeZone,
  formatQualificationRule,
  generateDeviceIdentity,
  generateVaultKey,
  getLatestFieldHlc,
  HlcClock,
  isDateKindEligible,
  materializeOpLog,
  mergeOpLogs,
  openEncryptedKeyTransfer,
  parseExtensionScrape,
  parsePublicPlaylist,
  parseQualificationRule,
  parseTakeoutHistoryJson,
  parseTakeoutPlaylistCsv,
  parseTakeoutSubscriptionsCsv,
  parseYouTubeApiRatings,
  previewBulkConflictResolution,
  previewChannelLanguageChange,
  previewChannelLanguageImpact,
  previewImport,
  previewQualificationChange,
  previewTakeoutSubscriptions,
  previewTimeZoneChange,
  projectLibrary,
  restoreBackupAndMerge,
  restoreEncryptedBackup,
  revokeDevice,
  searchLibrary,
  setVideoCreditedDuration,
  setVideoExcluded,
  setVideoLanguageOverride,
  syncWithDirectPeer,
  syncWithEncryptedRelay,
  undoLastChange,
  type EncryptedOpEnvelope,
  type OpEnvelope,
  type PeerTransport,
  type TrackerState,
} from '../src/index.ts';

describe('Tracker Core — Acceptance Scenarios', () => {
  test('1. Language-wide tracking shows missing/uncertain languages and allows correction', () => {
    let state = createInitialState();
    const payload = parseYouTubeApiRatings({
      rating: 'like',
      items: [
        {
          id: 'vidEsp00001',
          snippet: { title: 'Historia de Madrid', channelId: 'ch1', defaultAudioLanguage: 'es' },
          contentDetails: { duration: 'PT20M' },
          ratingTimestamp: '2026-11-01T12:00:00Z',
        },
        {
          id: 'vidUnk00002',
          snippet: { title: 'Unknown Audio', channelId: 'ch2' },
          contentDetails: { duration: 'PT10M' },
          ratingTimestamp: '2026-11-01T13:00:00Z',
        },
      ],
    });
    state = applyImport(state, payload).state;

    const uncertain = searchLibrary(state, { onlyUncertainLanguage: true });
    expect(uncertain.map((i) => i.videoId)).toEqual(['vidUnk00002']);

    state = setVideoLanguageOverride(state, 'vidUnk00002', 'es');
    expect(searchLibrary(state, { onlyUncertainLanguage: true })).toHaveLength(0);
    expect(computeTotals(state).byLanguage['es']!.lifetimeMinutes).toBe(30);
  });

  test('2. History + likes for same video retain both evidence records and count at most once', () => {
    let state = createInitialState();
    const history = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Comprehensible Spanish',
          titleUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          subtitles: [{ name: 'Canal ES', url: 'https://www.youtube.com/channel/UCes1' }],
          time: '2026-11-05T15:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'es',
        },
      ]),
    );
    const preview = previewImport(state, history);
    expect(preview.proposedAdditions).toHaveLength(1);
    expect(preview.outcome).toBe('complete');

    state = applyImport(state, history).state;

    const likes = parseYouTubeApiRatings({
      rating: 'like',
      items: [
        {
          id: 'dQw4w9WgXcQ',
          snippet: { title: 'Comprehensible Spanish', channelId: 'UCes1', defaultAudioLanguage: 'es' },
          contentDetails: { duration: 'PT10M' },
          ratingTimestamp: '2026-11-05T16:00:00Z',
        },
      ],
    });
    state = applyImport(state, likes).state;

    const lib = projectLibrary(state);
    expect(lib).toHaveLength(1);
    expect(lib[0]!.evidence).toHaveLength(2);
    expect(lib[0]!.status).toBe('counted');
    expect(computeTotals(state).byLanguage['es']!.lifetimeMinutes).toBe(10);
    expect(computeTotals(state).byLanguage['es']!.countedVideos).toBe(1);
  });

  test('3. Dislike evidence qualifies only when configured, preserves provenance, undated in lifetime only', () => {
    let state = createInitialState();
    // Existing undated history
    const history = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Bad Audio Video',
          titleUrl: 'https://www.youtube.com/watch?v=disVid00001',
          durationSeconds: 900,
          audioLanguage: 'ja',
        },
      ]),
    );
    // Require dislike alone to qualify (disable watch_history temporarily to test dislike qualification explicitly)
    state = applyQualificationChange(state, { clauses: [['dislike']] });
    state = applyImport(state, history).state;
    expect(projectLibrary(state)[0]!.status).toBe('evidence-only');

    // Import dislike (undated from API)
    const dislikes = parseYouTubeApiRatings({
      rating: 'dislike',
      items: [
        {
          id: 'disVid00001',
          snippet: { title: 'Bad Audio Video', defaultAudioLanguage: 'ja', publishedAt: '2020-01-01T00:00:00Z' },
          contentDetails: { duration: 'PT15M' },
        },
      ],
    });
    const preview = previewImport(state, dislikes);
    expect(preview.proposedAdditions).toHaveLength(1);
    state = applyImport(state, dislikes).state;

    const item = projectLibrary(state)[0]!;
    expect(item.evidence.map((e) => e.eventType)).toEqual(['watch_history', 'dislike']);
    expect(item.status).toBe('counted');
    expect(item.durationLabel).toBe('estimated_full_duration');
    expect(item.attributedDay).toBeNull(); // publishedAt was NOT treated as watch date!

    // Lifetime includes undated, daily/monthly do not
    const totalsBeforeDate = computeTotals(state);
    expect(totalsBeforeDate.byLanguage['ja']!.lifetimeMinutes).toBe(15);
    expect(totalsBeforeDate.byLanguage['ja']!.undatedMinutes).toBe(15);
    expect(Object.keys(totalsBeforeDate.byLanguage['ja']!.dailyMinutes)).toHaveLength(0);

    // Adjust duration & assign date
    state = setVideoCreditedDuration(state, 'disVid00001', 300);
    state = assignVideoDate(state, 'disVid00001', '2026-11-10');
    const totalsAfterDate = computeTotals(state);
    expect(totalsAfterDate.byLanguage['ja']!.dailyMinutes['2026-11-10']).toBe(5);
    expect(totalsAfterDate.byLanguage['ja']!.undatedMinutes).toBe(0);

    // Preview removing dislike from qualification
    const rulePreview = previewQualificationChange(state, { clauses: [['like']] });
    expect(rulePreview.noLongerCounted).toBe(1);
  });

  test('4. Conflicting dates enter review queue, excluded from dated totals, bulk resolution works', () => {
    let state = createInitialState();
    const h1 = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Conflict 1',
          titleUrl: 'https://www.youtube.com/watch?v=conf0000001',
          time: '2026-11-01T10:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'th',
        },
      ]),
    );
    const l1 = parseYouTubeApiRatings({
      rating: 'like',
      items: [
        {
          id: 'conf0000001',
          snippet: { title: 'Conflict 1', defaultAudioLanguage: 'th' },
          contentDetails: { duration: 'PT10M' },
          ratingTimestamp: '2026-11-10T10:00:00Z', // 9-day spread -> conflict
        },
      ],
    });
    state = applyImport(state, h1).state;
    state = applyImport(state, l1).state;

    const pending = projectLibrary(state)[0]!;
    expect(pending.status).toBe('pending_review');
    expect(pending.dateConflict?.candidates).toHaveLength(2);
    expect(computeTotals(state).byLanguage['th']!.lifetimeMinutes).toBe(0);
    expect(computeTotals(state).byLanguage['th']!.pendingReviewVideos).toBe(1);

    const bulkPreview = previewBulkConflictResolution(state, ['conf0000001', 'missingId'], 'earliest_eligible_date');
    expect(bulkPreview.affectedCount).toBe(1);
    expect(bulkPreview.exceptions).toHaveLength(1);

    state = applyBulkConflictResolution(state, ['conf0000001'], 'earliest_eligible_date', 'manual').state;
    const resolved = projectLibrary(state)[0]!;
    expect(resolved.status).toBe('counted');
    expect(resolved.attributedDay).toBe('2026-11-01');
    expect(computeTotals(state).byLanguage['th']!.dailyMinutes['2026-11-01']).toBe(10);
  });

  test('5. Manual resolution stays sticky on new conflicting evidence; automatic resolution reopens', () => {
    let state = createInitialState();
    const h1 = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Sticky Test',
          titleUrl: 'https://www.youtube.com/watch?v=stick000001',
          time: '2026-11-01T10:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'fr',
        },
      ]),
    );
    state = applyImport(state, h1).state;
    // Manual resolution
    state = assignVideoDate(state, 'stick000001', '2026-11-01', 'manual');

    // Later conflicting playlist addition
    const pl = parsePublicPlaylist('PL1', [
      { videoId: 'stick000001', addedAt: '2026-11-20T10:00:00Z', durationSeconds: 600, audioLanguage: 'fr' },
    ]);
    state = applyImport(state, pl).state;

    let item = projectLibrary(state)[0]!;
    expect(item.status).toBe('counted');
    expect(item.attributedDay).toBe('2026-11-01');
    expect(item.hasUnreviewedNewEvidence).toBe(true);
    expect(item.unreviewedNewEvidenceIds).toHaveLength(1);

    // Repeat with automatic resolution: newer conflicting evidence reopens review
    let stateAuto = createInitialState();
    stateAuto = applyImport(stateAuto, h1).state;
    stateAuto = assignVideoDate(stateAuto, 'stick000001', '2026-11-01', 'automatic');
    stateAuto = applyImport(stateAuto, pl).state;

    item = projectLibrary(stateAuto)[0]!;
    expect(item.status).toBe('pending_review');
    expect(item.dateConflict?.reason).toBe('auto_reopened');
  });

  test('6. Edit language, duration, exclude, then undo step-by-step', () => {
    let state = createInitialState();
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'undoVid0001', title: 'Thai Vlog', durationText: '12:00', timestamp: '2026-11-02T10:00:00Z', audioLanguage: 'en' },
      ]),
    ).state;

    state = setVideoLanguageOverride(state, 'undoVid0001', 'th');
    state = setVideoCreditedDuration(state, 'undoVid0001', 600);
    state = setVideoExcluded(state, 'undoVid0001', true);
    expect(projectLibrary(state)[0]!.status).toBe('excluded');
    expect(computeTotals(state).byLanguage['th']!.lifetimeMinutes).toBe(0);

    // Undo exclude
    state = undoLastChange(state).state;
    expect(projectLibrary(state)[0]!.status).toBe('counted');
    expect(computeTotals(state).byLanguage['th']!.lifetimeMinutes).toBe(10);

    // Undo duration edit
    state = undoLastChange(state).state;
    expect(computeTotals(state).byLanguage['th']!.lifetimeMinutes).toBe(12);

    // Undo language override
    state = undoLastChange(state).state;
    expect(projectLibrary(state)[0]!.language).toBe('en');
  });

  test('7. Channel language change previews counts, preserves per-video overrides, supports future-only & undo', () => {
    let state = createInitialState();
    state = applyChannelLanguageChange(state, 'UCpoly', 'es', true);
    state = applyImport(
      state,
      parseExtensionScrape('likes', [
        { videoId: 'chVid000001', channelId: 'UCpoly', durationSeconds: 600, timestamp: '2026-11-03T10:00:00Z' },
        { videoId: 'chVid000002', channelId: 'UCpoly', durationSeconds: 600, timestamp: '2026-11-03T11:00:00Z' },
      ]),
    ).state;
    // Override video 2 to French
    state = setVideoLanguageOverride(state, 'chVid000002', 'fr');

    const prevExisting = previewChannelLanguageChange(state, 'UCpoly', 'pt', true);
    expect(prevExisting.affectedVideoCount).toBe(1);
    expect(prevExisting.preservedOverrideCount).toBe(1);

    // Apply future-only first: existing video 1 retains 'es', video 2 retains 'fr'
    const futureOnly = applyChannelLanguageChange(state, 'UCpoly', 'pt', false);
    const itemsFuture = new Map(projectLibrary(futureOnly).map((i) => [i.videoId, i]));
    expect(itemsFuture.get('chVid000001')!.language).toBe('es');
    expect(itemsFuture.get('chVid000002')!.language).toBe('fr');

    // Apply to existing: video 1 becomes 'pt', video 2 STILL 'fr', and undoable
    let applied = applyChannelLanguageChange(state, 'UCpoly', 'pt', true);
    let itemsApplied = new Map(projectLibrary(applied).map((i) => [i.videoId, i]));
    expect(itemsApplied.get('chVid000001')!.language).toBe('pt');
    expect(itemsApplied.get('chVid000002')!.language).toBe('fr');

    applied = undoLastChange(applied).state;
    itemsApplied = new Map(projectLibrary(applied).map((i) => [i.videoId, i]));
    expect(itemsApplied.get('chVid000001')!.language).toBe('es');
  });

  test('8. Qualification rule switch previews affected counts and transitions evidence-only to counted', () => {
    let state = createInitialState();
    state = applyQualificationChange(state, { clauses: [['watch_history', 'like']] });
    state = applyImport(
      state,
      parseExtensionScrape('likes', [
        { videoId: 'likeOnly001', durationSeconds: 900, timestamp: '2026-11-04T12:00:00Z', audioLanguage: 'es' },
      ]),
    ).state;
    expect(projectLibrary(state)[0]!.status).toBe('evidence-only');

    const preview = previewQualificationChange(state, { clauses: [['like']] });
    expect(preview.newlyCounted).toBe(1);

    state = applyQualificationChange(state, { clauses: [['like']] });
    expect(projectLibrary(state)[0]!.status).toBe('counted');
    expect(computeTotals(state).byLanguage['es']!.lifetimeMinutes).toBe(15);
  });

  test('9. Deleted/unavailable videos and capped API imports are reported as partial, never counted as zero', () => {
    let state = createInitialState();
    const deletedExport = parseTakeoutHistoryJson(
      JSON.stringify([
        { title: 'Watched a video that has been removed', time: '2026-11-01T12:00:00Z' },
      ]),
    );
    const { state: s1, batch } = applyImport(state, deletedExport);
    expect(batch.outcome).toBe('partial');
    expect(batch.problems.some((p) => p.code === 'deleted_video')).toBe(true);
    expect(projectLibrary(s1)[0]!.durationLabel).toBe('unavailable');
    expect(computeTotals(s1).byLanguage['unassigned']!.unknownDurationCountedVideos).toBe(1);

    // 1000-video API cap detection
    const cappedApi = parseYouTubeApiRatings({
      rating: 'like',
      totalResults: 1450,
      items: [{ id: 'capVid00001', contentDetails: { duration: 'PT5M' } }],
    });
    const capPreview = previewImport(s1, cappedApi);
    expect(capPreview.isCapped).toBe(true);
    expect(capPreview.outcome).toBe('partial');
    expect(capPreview.problems.some((p) => p.code === 'api_limit_capped')).toBe(true);
  });

  test('Ratings previews report missing API pages independently of the cap', () => {
    const item = { id: 'ratings0001', contentDetails: { duration: 'PT5M' } };
    for (const pagination of [{ nextPageToken: 'next' }, { totalResults: 50 }]) {
      const payload = parseYouTubeApiRatings({ rating: 'like', items: [item], ...pagination });
      const { batch, preview } = applyImport(createInitialState(), payload);
      expect(preview.isCapped).toBe(false);
      expect(batch.outcome).toBe('partial');
      expect(batch.problems.map(({ code }) => code)).toContain('api_pages_missing');
    }
    const complete = parseYouTubeApiRatings({ rating: 'like', items: [item], totalResults: 1 });
    expect(previewImport(createInitialState(), complete).outcome).toBe('complete');
  });

  test('10. Home time zone change previews affected totals and applies consistently to past records', () => {
    let state = createInitialState();
    // 2026-11-05T01:30:00Z is Nov 5 in UTC, but Nov 4 in America/Los_Angeles (UTC-8)
    state = applyImport(
      state,
      parseExtensionScrape('likes', [
        { videoId: 'tzVid000001', durationSeconds: 1800, timestamp: '2026-11-05T01:30:00Z', audioLanguage: 'es' },
      ]),
    ).state;

    expect(computeTotals(state).byLanguage['es']!.dailyMinutes['2026-11-05']).toBe(30);

    const preview = previewTimeZoneChange(state, 'America/Los_Angeles');
    expect(preview.changedDayVideoIds).toEqual(['tzVid000001']);
    expect(preview.totalsAfter.byLanguage['es']!.dailyMinutes['2026-11-04']).toBe(30);

    state = applyTimeZoneChange(state, 'America/Los_Angeles');
    expect(computeTotals(state).byLanguage['es']!.dailyMinutes['2026-11-04']).toBe(30);
    expect(projectLibrary(state)[0]!.dateLabel).toBe('assumed_completion');

    // Missing timezone offset is flagged as uncertain
    state = applyImport(
      state,
      parseExtensionScrape('likes', [
        { videoId: 'noTzVid0001', durationSeconds: 600, timestamp: '2026-11-05T00:30:00', audioLanguage: 'es' },
      ]),
    ).state;
    const noTzItem = projectLibrary(state).find((i) => i.videoId === 'noTzVid0001')!;
    expect(noTzItem.dateUncertain).toBe(true);
  });

  test('11. Goals and milestones reflect counted totals by language', () => {
    let state = createInitialState();
    state = addGoal(state, { id: 'g1', language: 'es', targetMinutes: 60, period: 'daily' });
    state = addMilestone(state, { id: 'm1', language: 'es', targetHours: 1, label: 'First Hour' });
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'goalVid0001', durationSeconds: 3600, timestamp: '2026-11-12T10:00:00Z', audioLanguage: 'es' },
      ]),
    ).state;

    const totals = computeTotals(state, '2026-11-12');
    expect(totals.byLanguage['es']!.goals[0]!.percent).toBe(100);
    expect(totals.byLanguage['es']!.milestones[0]!.reached).toBe(true);
  });

  test('12. Offline convergence, tombstones, device-edit conflicts, pairing, revocation & backup restore', async () => {
    const devA = generateDeviceIdentity('dev-A');
    const devB = generateDeviceIdentity('dev-B');
    const devRogue = generateDeviceIdentity('dev-rogue');
    const vaultInit = generateVaultKey('vault-1', devA);

    // Authenticated pairing + comparison code + encrypted key transfer (registers approved device keys)
    const joinerRequest = createPairingRequest(devB);
    const offer = createPairingOffer(devA, joinerRequest, vaultInit.vaultId);
    const comparisonCode = checkPairingOffer(offer, createPairingRequest(devB));
    expect(comparisonCode).toBe(offer.comparisonCode);
    expect(() => checkPairingOffer({ ...offer, comparisonCode: '' }, joinerRequest)).toThrow(/does not match/);
    expect(() => createEncryptedKeyTransfer(devA, joinerRequest, '', vaultInit)).toThrow(/matching six-digit/);
    const { transfer, updatedVault: vaultA } = createEncryptedKeyTransfer(
      devA,
      joinerRequest,
      comparisonCode,
      vaultInit,
    );
    expect(() => openEncryptedKeyTransfer(devB, offer, '', transfer)).toThrow(/matching six-digit/);
    expect(() => openEncryptedKeyTransfer(devB, offer, comparisonCode, { ...transfer, toDeviceId: devRogue.deviceId }))
      .toThrow(/does not match/);
    const vaultB = openEncryptedKeyTransfer(devB, offer, comparisonCode, transfer);
    expect(vaultB.vaultKeyHex).toBe(vaultA.vaultKeyHex);
    expect(vaultA.approvedDevices[devB.deviceId]).toBe(devB.signingPublicKeyHex);

    // Unapproved device cannot submit ops even if it somehow had the symmetric key
    const rogueOp: OpEnvelope = {
      opId: 'op-rogue',
      deviceId: devRogue.deviceId,
      hlc: new HlcClock(devRogue.deviceId).tick(1500),
      payload: { type: 'set_video_language', videoId: 'syncVid0001', language: 'de' },
    };
    const rogueEnv = encryptOpEnvelope(rogueOp, vaultA, devRogue);
    expect(() => decryptOpEnvelope(rogueEnv, vaultA)).toThrow(/approvedDevices/);

    // Offline independent edits on devA and devB for the same video
    const clockA = new HlcClock(devA.deviceId);
    const clockB = new HlcClock(devB.deviceId);

    const sharedEv: OpEnvelope = {
      opId: 'op-ev-1',
      deviceId: devA.deviceId,
      hlc: clockA.tick(1000),
      payload: {
        type: 'add_evidence',
        evidence: {
          id: 'ev:syncVid0001:takeout_history:watch_history:2026-11-01T10:00:00.000Z:',
          videoId: 'syncVid0001',
          method: 'takeout_history',
          eventType: 'watch_history',
          dateKind: 'recorded_watch',
          timestamp: '2026-11-01T10:00:00.000Z',
          hasTimeZone: true,
          importedAt: '2026-11-01T10:05:00.000Z',
          importOrder: 1,
          importBatchId: 'b1',
          metadata: { title: 'Sync Video', durationSeconds: 600 },
        },
      },
    };
    const editA: OpEnvelope = {
      opId: 'op-lang-a',
      deviceId: devA.deviceId,
      hlc: clockA.tick(2000),
      payload: { type: 'set_video_language', videoId: 'syncVid0001', language: 'es' },
    };
    const editB: OpEnvelope = {
      opId: 'op-lang-b',
      deviceId: devB.deviceId,
      hlc: clockB.tick(2050),
      payload: { type: 'set_video_language', videoId: 'syncVid0001', language: 'pt' },
    };

    // Non-storing relay when peer is offline -> reports waiting, does not fake delivery
    const offlineTransport: PeerTransport = {
      mode: 'p2p_non_storing_relay',
      isPeerOnline: () => false,
      exchange: async () => [],
    };
    const offlineRes = await syncWithDirectPeer([sharedEv, editA], vaultA, devA, offlineTransport);
    expect(offlineRes.status.requiresBothOnline).toBe(true);
    expect(offlineRes.status.lastError).toContain('offline');

    // Direct peer sync when both online
    const onlineTransport: PeerTransport = {
      mode: 'p2p_direct',
      isPeerOnline: () => true,
      exchange: async (incoming: EncryptedOpEnvelope[]) => {
        // Verify peer B can decrypt A's envelopes and returns B's encrypted op
        incoming.forEach((env) => decryptOpEnvelope(env, vaultB));
        return [encryptOpEnvelope(editB, vaultB, devB)];
      },
    };
    const syncRes = await syncWithDirectPeer([sharedEv, editA], vaultA, devA, onlineTransport);
    expect(syncRes.status.lastSuccessAt).toBeDefined();

    // Both devices converge on the exact same state and surface the concurrent device-edit conflict
    const stateA = materializeOpLog(syncRes.mergedOps, devA.deviceId);
    const stateB = materializeOpLog(mergeOpLogs([sharedEv, editB], [editA]), devB.deviceId);
    expect(stateA.deviceConflicts).toHaveLength(1);
    expect(stateB.deviceConflicts).toHaveLength(1);
    expect(stateA.deviceConflicts[0]!.values.map((v) => v.value).sort()).toEqual(['es', 'pt']);

    // Device revocation rejects future ops from revoked device
    const revokedVault = revokeDevice(vaultA, devB.deviceId);
    const futureOpFromB = encryptOpEnvelope(
      {
        opId: 'op-after-revoke',
        deviceId: devB.deviceId,
        hlc: clockB.tick(5000),
        payload: { type: 'set_video_duration', videoId: 'syncVid0001', durationSeconds: 999 },
      },
      vaultB,
      devB,
    );
    expect(() => decryptOpEnvelope(futureOpFromB, revokedVault)).toThrow(/revoked/);

    // Encrypted backup & restore on a fresh device
    const backup = exportEncryptedBackup({ vault: vaultA, ops: syncRes.mergedOps }, 'correct-horse-battery', 1024);
    expect(JSON.stringify(backup)).not.toContain('Sync Video');
    expect(() => restoreEncryptedBackup(backup, 'wrong-password')).toThrow();

    const restored = restoreEncryptedBackup(backup, 'correct-horse-battery');
    expect(restored.vault.vaultId).toBe(vaultA.vaultId);
    expect(restored.ops).toHaveLength(3);
  });

  test('Encrypted sync retains valid incoming ops and reports a partial result when an op is rejected', async () => {
    const owner = generateDeviceIdentity();
    const peer = generateDeviceIdentity();
    const stranger = generateDeviceIdentity();
    const vault = approveDevice(generateVaultKey(undefined, owner), peer.deviceId, peer.signingPublicKeyHex);
    const makeOp = (deviceId: string): OpEnvelope => ({
      opId: `op-${deviceId}`,
      deviceId,
      hlc: new HlcClock(deviceId).tick(),
      payload: { type: 'set_video_language', videoId: 'syncVid0001', language: 'es' },
    });
    const valid = makeOp(peer.deviceId);
    const incoming = [encryptOpEnvelope(valid, vault, peer), encryptOpEnvelope(makeOp(stranger.deviceId), vault, stranger)];
    const results = await Promise.all([
      syncWithDirectPeer([], vault, owner, {
        mode: 'p2p_direct',
        isPeerOnline: () => true,
        exchange: async () => incoming,
      }),
      syncWithEncryptedRelay([], vault, owner, {
        pushCiphertext: async () => ({ accepted: 0 }),
        pullCiphertext: async () => incoming,
      }),
    ]);
    for (const result of results) {
      expect(result.mergedOps).toEqual([valid]);
      expect(result.rejectedCount).toBe(1);
      expect(result.status.lastSuccessAt).toBeUndefined();
      expect(result.status.lastError).toContain('Rejected 1');
    }
  });

  test('13. Scoped undo preserves subsequent imports and emits compensating sync ops', () => {
    let state = createInitialState('dev-A');
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'vidFirst001', title: 'First', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z', audioLanguage: 'en' },
      ]),
    ).state;

    // Edit video 1, then import video 2 AFTER the edit
    state = setVideoLanguageOverride(state, 'vidFirst001', 'es');
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'vidSecond02', title: 'Second', durationSeconds: 600, timestamp: '2026-11-02T10:00:00Z', audioLanguage: 'es' },
      ]),
    ).state;

    const clock = new HlcClock('dev-A');
    const undone = undoLastChange(state, clock);
    expect(undone.undoneLabel).toContain('vidFirst001');
    expect(undone.compensatingOps.length).toBeGreaterThan(0);

    // Video 1 reverted to 'en', while video 2 imported AFTER the edit is STILL present!
    const byId = new Map(projectLibrary(undone.state).map((i) => [i.videoId, i]));
    expect(byId.get('vidFirst001')!.language).toBe('en');
    expect(byId.get('vidSecond02')).toBeDefined();
  });

  test('14. Import preview deduplicates in-batch rows, flags in-batch conflicts, and handles null Takeout entries', () => {
    const state = createInitialState();
    const payload = parseTakeoutHistoryJson(
      JSON.stringify([
        null,
        {
          title: 'Watched Same Video',
          titleUrl: 'https://www.youtube.com/watch?v=dupVid00001',
          time: '2026-11-01T10:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'es',
        },
        {
          title: 'Watched Same Video',
          titleUrl: 'https://www.youtube.com/watch?v=dupVid00001',
          time: '2026-11-01T10:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'es',
        },
        {
          title: 'Watched Same Video',
          titleUrl: 'https://www.youtube.com/watch?v=dupVid00001',
          time: '2026-11-15T10:00:00Z',
          durationSeconds: 600,
          audioLanguage: 'es',
        },
      ]),
    );
    const preview = previewImport(state, payload);
    expect(preview.outcome).toBe('partial'); // malformed null entry -> never 'complete'
    expect(preview.proposedAdditions).toHaveLength(2); // duplicate timestamp collapsed into matches
    expect(preview.matches).toHaveLength(1);
    expect(preview.potentialConflictVideoIds).toEqual(['dupVid00001']);
  });

  test('15. Op-log replay honors applyToExisting=false, resolves date/channel conflicts, and keeps new conflicts distinct', () => {
    const cA = new HlcClock('dev-A');
    const cB = new HlcClock('dev-B');

    const ops: OpEnvelope[] = [
      {
        opId: 'op-ch-1',
        deviceId: 'dev-A',
        hlc: cA.tick(1000),
        payload: {
          type: 'set_channel_language',
          channel: { channelId: 'UC1', language: 'es', updatedAt: '2026-11-01T00:00:00Z' },
          applyToExisting: true,
        },
      },
      {
        opId: 'op-ev-ch',
        deviceId: 'dev-A',
        hlc: cA.tick(1100),
        payload: {
          type: 'add_evidence',
          evidence: {
            id: 'ev:chRepVid001:takeout_history:watch_history:2026-11-01T10:00:00.000Z:',
            videoId: 'chRepVid001',
            method: 'takeout_history',
            eventType: 'watch_history',
            dateKind: 'recorded_watch',
            timestamp: '2026-11-01T10:00:00.000Z',
            hasTimeZone: true,
            importedAt: '2026-11-01T10:05:00.000Z',
            importOrder: 1,
            importBatchId: 'b1',
            metadata: { title: 'Ch Video', channelId: 'UC1', durationSeconds: 600 },
          },
        },
      },
      {
        opId: 'op-ch-2',
        deviceId: 'dev-A',
        hlc: cA.tick(1200),
        payload: {
          type: 'set_channel_language',
          channel: { channelId: 'UC1', language: 'fr', updatedAt: '2026-11-02T00:00:00Z' },
          applyToExisting: false,
        },
      },
      // First concurrent conflict on video language
      { opId: 'op-l1', deviceId: 'dev-A', hlc: cA.tick(2000), payload: { type: 'set_video_language', videoId: 'chRepVid001', language: 'ja' } },
      { opId: 'op-l2', deviceId: 'dev-B', hlc: cB.tick(2010), payload: { type: 'set_video_language', videoId: 'chRepVid001', language: 'ko' } },
    ];

    let state = materializeOpLog(ops, 'dev-A');
    // applyToExisting=false froze existing video's channel language before language override
    expect(state.videoOverrides['chRepVid001']!.assignedChannelLanguage).toBe('es');
    expect(state.deviceConflicts).toHaveLength(1);
    const firstConflictId = state.deviceConflicts[0]!.id;

    // Resolve first conflict, then create a SECOND concurrent conflict on the same field
    const ops2: OpEnvelope[] = [
      ...ops,
      { opId: 'op-res1', deviceId: 'dev-A', hlc: cA.tick(3000), payload: { type: 'resolve_device_conflict', conflictId: firstConflictId, chosenValue: 'ja' } },
      { opId: 'op-l3', deviceId: 'dev-A', hlc: cA.tick(4000), payload: { type: 'set_video_language', videoId: 'chRepVid001', language: 'th' } },
      { opId: 'op-l4', deviceId: 'dev-B', hlc: cB.tick(4010), payload: { type: 'set_video_language', videoId: 'chRepVid001', language: 'vi' } },
    ];

    state = materializeOpLog(ops2, 'dev-A');
    expect(state.deviceConflicts).toHaveLength(2);
    expect(state.deviceConflicts[0]!.resolved).toBe(true);
    expect(state.deviceConflicts[1]!.resolved).toBe(false);
  });

  test('16. Tracking mode and trackedLanguages filter counted scope', () => {
    let state = createInitialState();
    state.settings.trackingMode = 'languages';
    state.settings.trackedLanguages = ['es'];
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'scopeEs0001', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z', audioLanguage: 'es' },
        { videoId: 'scopeEn0002', durationSeconds: 600, timestamp: '2026-11-01T11:00:00Z', audioLanguage: 'en' },
      ]),
    ).state;
    const byId = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
    expect(byId.get('scopeEs0001')!.status).toBe('counted');
    expect(byId.get('scopeEn0002')!.status).toBe('evidence-only');
  });

  test('17. Field-specific undo emits only the undone field and preserves peer edits on other fields', () => {
    let state = createInitialState('dev-A');
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'fieldUndo01', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z', audioLanguage: 'en' },
      ]),
    ).state;

    // Local device edits language; peer edits duration
    state = setVideoLanguageOverride(state, 'fieldUndo01', 'es');
    state.videoOverrides['fieldUndo01']!.creditedDurationSeconds = 900;

    const clock = new HlcClock('dev-A');
    const undone = undoLastChange(state, clock);
    expect(undone.compensatingOps).toHaveLength(1);
    expect(undone.compensatingOps[0]!.payload.type).toBe('set_video_language');
    expect(undone.state.videoOverrides['fieldUndo01']!.creditedDurationSeconds).toBe(900);
    expect(projectLibrary(undone.state)[0]!.language).toBe('en');
  });

  test('18. Causal HLC advance + baseHlc prevents false conflicts after observing a peer edit', () => {
    const clockA = new HlcClock('dev-A');
    const clockB = new HlcClock('dev-B');

    const opA: OpEnvelope = {
      opId: 'op-c-1',
      deviceId: 'dev-A',
      hlc: clockA.tick(5000),
      payload: { type: 'set_video_language', videoId: 'causal00001', language: 'es' },
    };

    // Device B receives opA, advances clock, and edits with baseHlc
    advanceClockFromOps(clockB, [opA]);
    const baseHlc = getLatestFieldHlc([opA], 'video', 'causal00001', 'language');
    const opB: OpEnvelope = {
      opId: 'op-c-2',
      deviceId: 'dev-B',
      hlc: clockB.tick(1000), // even if B's wall clock is behind A!
      payload: { type: 'set_video_language', videoId: 'causal00001', language: 'pt', baseHlc },
    };

    const state = materializeOpLog([opA, opB], 'dev-B');
    expect(state.deviceConflicts).toHaveLength(0);
    expect(state.videoOverrides['causal00001']!.language).toBe('pt');
  });

  test('A peer write after a conflict resolution uses the resolution as its causal baseline', () => {
    const clockA = new HlcClock('A');
    const clockB = new HlcClock('B');
    const videoId = 'causal00001';
    const ops: OpEnvelope[] = [
      { opId: 'a', deviceId: 'A', hlc: clockA.tick(1000), payload: { type: 'set_video_language', videoId, language: 'es' } },
      { opId: 'b', deviceId: 'B', hlc: clockB.tick(2000), payload: { type: 'set_video_language', videoId, language: 'fr' } },
    ];
    const conflict = materializeOpLog(ops).deviceConflicts[0]!;
    const resolutionHlc = clockA.tick(3000);
    ops.push({
      opId: 'resolution',
      deviceId: 'A',
      hlc: resolutionHlc,
      payload: { type: 'resolve_device_conflict', conflictId: conflict.id, chosenValue: 'es' },
    });

    const baseHlc = getLatestFieldHlc(ops, 'video', videoId, 'language');
    expect(baseHlc).toBe(resolutionHlc);
    ops.push({
      opId: 'c',
      deviceId: 'B',
      hlc: clockB.tick(4000),
      payload: { type: 'set_video_language', videoId, language: 'ja', baseHlc },
    });

    const state = materializeOpLog(ops);
    expect(state.deviceConflicts.map(({ resolved }) => resolved)).toEqual([true]);
    expect(state.videoOverrides[videoId]?.language).toBe('ja');
  });

  test('19. Fresh device restoring backup rejoins vault, merges local ops, and notifies existing peers', () => {
    const devA = generateDeviceIdentity('dev-A');
    const devFresh = generateDeviceIdentity('dev-fresh');
    const vaultA = generateVaultKey('vault-orig', devA);
    const clockA = new HlcClock(devA.deviceId);

    const opA: OpEnvelope = {
      opId: 'op-orig-1',
      deviceId: devA.deviceId,
      hlc: clockA.tick(1000),
      payload: { type: 'set_video_language', videoId: 'bkVid000001', language: 'es' },
    };
    const backup = exportEncryptedBackup({ vault: vaultA, ops: [opA] }, 'strong-passphrase', 1024);

    // Fresh device already had a local op in a temporary vault before restoring
    const tempVault = generateVaultKey('vault-temp', devFresh);
    const clockFresh = new HlcClock(devFresh.deviceId);
    const localOp: OpEnvelope = {
      opId: 'op-local-1',
      deviceId: devFresh.deviceId,
      hlc: clockFresh.tick(2000),
      payload: { type: 'set_video_duration', videoId: 'bkVid000001', durationSeconds: 1200 },
    };

    const restored = restoreBackupAndMerge(
      [localOp],
      tempVault,
      devFresh,
      backup,
      'strong-passphrase',
      clockFresh,
    );

    expect(restored.vault.vaultId).toBe('vault-orig');
    expect(restored.vault.approvedDevices[devFresh.deviceId]).toBe(devFresh.signingPublicKeyHex);
    const materialized = materializeOpLog(restored.mergedOps, devFresh.deviceId);
    expect(materialized.videoOverrides['bkVid000001']!.language).toBe('es');
    expect(materialized.videoOverrides['bkVid000001']!.creditedDurationSeconds).toBe(1200);
    expect(materialized.notifications).toHaveLength(1);
    expect(materialized.notifications[0]!.kind).toBe('device_restore_inherit');
    expect(materialized.notifications[0]!.deviceId).toBe('dev-fresh');
  });

  test('Restoring an older same-vault backup retains newer approvals and revocations', () => {
    const owner = generateDeviceIdentity();
    const removed = generateDeviceIdentity();
    const added = generateDeviceIdentity();
    const before = approveDevice(generateVaultKey(undefined, owner), removed.deviceId, removed.signingPublicKeyHex);
    const after = approveDevice(revokeDevice(before, removed.deviceId), added.deviceId, added.signingPublicKeyHex);
    const backup = exportEncryptedBackup({ vault: before, ops: [] }, 'backup-secret', 1024);

    const restored = restoreBackupAndMerge([], after, owner, backup, 'backup-secret', new HlcClock(owner.deviceId));
    expect(restored.vault.approvedDevices).toEqual(after.approvedDevices);
    expect(restored.vault.revokedDeviceIds).toEqual([removed.deviceId]);
  });

  test('Recovered operations retain their authors and conflict resolutions on fresh devices and existing peers', async () => {
    const owner = generateDeviceIdentity('owner');
    const peer = generateDeviceIdentity('peer');
    const fresh = generateDeviceIdentity('fresh');
    const vault = approveDevice(generateVaultKey(undefined, owner), peer.deviceId, peer.signingPublicKeyHex);
    const ownerClock = new HlcClock(owner.deviceId);
    const freshClock = new HlcClock(fresh.deviceId);
    const videoId = 'history0001';
    const ops: OpEnvelope[] = [
      { opId: 'first', deviceId: owner.deviceId, hlc: ownerClock.tick(1000), payload: { type: 'set_video_language', videoId, language: 'es' } },
      { opId: 'second', deviceId: peer.deviceId, hlc: new HlcClock(peer.deviceId).tick(2000), payload: { type: 'set_video_language', videoId, language: 'fr' } },
    ];
    const conflict = materializeOpLog(ops).deviceConflicts[0]!;
    ops.push({
      opId: 'resolve', deviceId: owner.deviceId, hlc: ownerClock.tick(3000),
      payload: { type: 'resolve_device_conflict', conflictId: conflict.id, chosenValue: 'es' },
    });
    const backup = exportEncryptedBackup({ vault, ops }, 'backup-secret', 1024);
    const restored = restoreBackupAndMerge([], null, fresh, backup, 'backup-secret', freshClock);
    const repeated = restoreBackupAndMerge(restored.mergedOps, restored.vault, fresh, backup, 'backup-secret', freshClock);
    expect(repeated.mergedOps).toHaveLength(restored.mergedOps.length + 1);

    const incoming = await syncWithEncryptedRelay(ops, vault, owner, {
      pushCiphertext: async () => ({ accepted: 0 }),
      pullCiphertext: async () => restored.mergedOps.map(
        (op) => encryptOpEnvelope(op, restored.vault, fresh, restored.restoreCert),
      ),
    });
    expect(incoming.status.lastError).toBeUndefined();
    for (const log of [restored.mergedOps, incoming.mergedOps]) {
      const state = materializeOpLog(log);
      expect(state.videoOverrides[videoId]?.language).toBe('es');
      expect(state.deviceConflicts).toEqual([{ ...conflict, resolved: true }]);
      expect(getLatestFieldHlc(log, 'video', videoId, 'language')).toBe(ops[2]?.hlc);
    }
  });

  test('Import preview follows the current review policy and reports malformed or undated evidence', () => {
    const history = parseTakeoutHistoryJson(JSON.stringify([
      { titleUrl: 123 },
      { titleUrl: 'https://www.youtube.com/watch?v=preview0001', time: '2026-11-01T12:00:00Z' },
    ]));
    expect(history.rows).toHaveLength(1);
    const state = applyImport(createInitialState(), history).state;
    const dislikes = parseYouTubeApiRatings({
      rating: 'dislike',
      items: [{ id: 'preview0001', ratingTimestamp: '2026-11-20T12:00:00Z' }],
    });
    expect(previewImport(state, dislikes).potentialConflictVideoIds).toEqual([]);
    const requiringPlaylist = applyQualificationChange(state, {
      clauses: [['watch_history'], ['dislike', 'playlist_addition']],
    });
    expect(previewImport(requiringPlaylist, dislikes).potentialConflictVideoIds).toEqual([]);
    const allowingDislikes = applyQualificationChange(state, { clauses: [['watch_history'], ['dislike']] });
    expect(previewImport(allowingDislikes, dislikes).potentialConflictVideoIds).toEqual(['preview0001']);

    const malformedDate = parseExtensionScrape('history', [{ videoId: 'preview0002', timestamp: 'invalid' }]);
    expect(previewImport(state, malformedDate).problems.map((problem) => problem.code))
      .toEqual(['missing_duration', 'missing_date', 'missing_language']);
  });

  test('Import preview reports a missing duration when the projected library has no usable estimate', () => {
    const state = createInitialState();
    const payload = parseExtensionScrape('history', [
      { videoId: 'preview0001', durationSeconds: -60, timestamp: '2026-11-01T12:00:00Z' },
      { videoId: 'preview0002', durationSeconds: Infinity, timestamp: '2026-11-01T12:00:00Z' },
    ]);

    const imported = applyImport(state, payload);
    expect(imported.preview.outcome).toBe('partial');
    expect(imported.preview.problems.filter(({ code }) => code === 'missing_duration').map(({ videoId }) => videoId))
      .toEqual(['preview0001', 'preview0002']);
    expect(projectLibrary(imported.state).map(({ creditedDurationSeconds }) => creditedDurationSeconds))
      .toEqual([null, null]);
  });

  test('Concurrent imports retain both batch reports when replayed', () => {
    const now = '2026-11-26T16:00:00.000Z';
    const payload = parseExtensionScrape('history', [{ videoId: 'batch000001' }]);
    const ops = ['device-a', 'device-b'].map((id) => {
      const { batch } = applyImport(createInitialState(id), payload, now);
      return {
        opId: `record-${id}`,
        deviceId: id,
        hlc: new HlcClock(id).tick(Date.parse(now)),
        payload: { type: 'record_import_batch', batch },
      } satisfies OpEnvelope;
    });
    expect(materializeOpLog(ops).importBatches).toHaveLength(2);
  });

  test('A matching reimport fills missing metadata without changing evidence provenance on replay', () => {
    const deviceId = 'A';
    const clock = new HlcClock(deviceId);
    const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick();
      return { opId: hlc, deviceId, hlc, payload };
    };
    const videoId = 'refill00001';
    const timestamp = '2026-11-20T12:00:00Z';
    const first = applyImportWithOps(createInitialState(deviceId), parseExtensionScrape('history', [{
      videoId, timestamp,
    }]), makeOp);
    const payload = parseExtensionScrape('history', [{
      videoId, timestamp, title: 'French lesson', durationSeconds: 600, audioLanguage: 'fr', channelId: 'UC1',
    }]);
    const second = applyImportWithOps(first.state, payload, makeOp);
    expect(second.batch.addedCount).toBe(0);
    expect(second.batch.matchedCount).toBe(1);
    const replayed = materializeOpLog([...second.ops, ...first.ops], deviceId);
    expect(projectLibrary(replayed)).toEqual(projectLibrary(second.state));
    const item = projectLibrary(replayed)[0]!;
    expect(item).toMatchObject({ title: 'French lesson', language: 'fr', languageUncertain: false, channelId: 'UC1' });
    expect(item.evidence).toHaveLength(1);
    expect(item.evidence[0]).toMatchObject({ importOrder: 1, importBatchId: first.batch.id });
    expect(computeTotals(replayed).byLanguage.fr?.lifetimeMinutes).toBe(10);
    expect(applyImportWithOps(replayed, payload, makeOp).ops.map(({ payload }) => payload.type)).toEqual(['record_import_batch']);
  });

  test('Date assignments reject invalid days and can repair a legacy invalid saved date', () => {
    const videoId = 'manual00001';
    const state = applyImport(createInitialState(), parseExtensionScrape('history', [{
      videoId, timestamp: '2026-11-20T12:00:00Z', durationSeconds: 600, audioLanguage: 'es',
    }])).state;
    expect(() => assignVideoDate(state, videoId, '2026-02-29')).toThrow(/valid calendar date/);
    expect(() => assignVideoDate(state, videoId, 'mistyped')).toThrow(/valid calendar date/);
    const dated = assignVideoDate(state, videoId, '2024-02-29');
    expect(computeTotals(dated).byLanguage.es?.dailyMinutes['2024-02-29']).toBe(10);
    dated.videoOverrides[videoId]!.dateResolution!.resolvedDay = 'mistyped';
    expect(projectLibrary(dated)[0]).toMatchObject({ attributedDay: null, dateUncertain: true });
    expect(computeTotals(dated).byLanguage.es?.undatedMinutes).toBe(10);
    expect(projectLibrary(assignVideoDate(dated, videoId, '2024-02-29'))[0]?.attributedDay).toBe('2024-02-29');
  });

  test('Bulk date undo preserves peer edits and emits a causal date write', () => {
    const videoId = 'undoBulk001';
    const state = applyImport(createInitialState('A'), parseExtensionScrape('history', [
      { videoId, timestamp: '2026-11-01T12:00:00Z' },
      { videoId, timestamp: '2026-11-20T12:00:00Z' },
    ])).state;
    const { state: resolved } = applyBulkConflictResolution(state, [videoId], 'earliest_eligible_date');
    const override = resolved.videoOverrides[videoId]!;
    override.language = 'es';
    override.languageOverridden = true;
    override.creditedDurationSeconds = 600;
    override.excluded = true;
    const peerDate: OpEnvelope = {
      opId: 'peer-date',
      deviceId: 'B',
      hlc: new HlcClock('B').tick(1000),
      payload: { type: 'set_video_date_resolution', videoId, resolution: override.dateResolution! },
    };
    const persisted = JSON.parse(JSON.stringify(resolved)) as TrackerState;
    const undone = undoLastChange(persisted, new HlcClock('A'), [peerDate]);
    expect(undone.state.videoOverrides[videoId]).toMatchObject({
      language: 'es', languageOverridden: true, creditedDurationSeconds: 600, excluded: true,
    });
    expect(undone.state.videoOverrides[videoId]?.dateResolution).toBeUndefined();
    expect(undone.compensatingOps[0]?.payload).toMatchObject({
      type: 'set_video_date_resolution', resolution: null, baseHlc: peerDate.hlc,
    });
  });

  test('Channel language undo preserves subsequent per-video edits and records watch date label accurately', () => {
    let state = createInitialState('A');
    state = applyChannelLanguageChange(state, 'UCkeep', 'es', true);
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'keepVid0001', channelId: 'UCkeep', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z' },
      ]),
    ).state;
    state = applyImport(
      state,
      parseExtensionScrape('likes', [
        { videoId: 'keepVid0001', channelId: 'UCkeep', durationSeconds: 600, timestamp: '2026-11-10T10:00:00Z' },
      ]),
    ).state;

    // Automatic resolution picking recorded_watch date keeps recorded_watch label
    state = applyBulkConflictResolution(state, ['keepVid0001'], 'earliest_eligible_date', 'automatic').state;
    expect(projectLibrary(state)[0]!.dateLabel).toBe('recorded_watch');

    // Change channel language, then edit duration on video, then undo channel change
    state = applyChannelLanguageChange(state, 'UCkeep', 'fr', true);
    state.videoOverrides['keepVid0001']!.creditedDurationSeconds = 900;
    const undone = undoLastChange(state, new HlcClock('A'));
    const item = projectLibrary(undone.state)[0]!;
    expect(item.language).toBe('es');
    expect(item.creditedDurationSeconds).toBe(900);
  });

  test('Channel undo replays removal and frozen language assignments after a persisted round trip', () => {
    const deviceId = 'A';
    const channelId = 'UCkeep';
    const videoId = 'keepVid0001';
    const clock = new HlcClock(deviceId);
    const ops: OpEnvelope[] = [];
    const addOp = (payload: OpEnvelope['payload']) => {
      const hlc = clock.tick();
      ops.push({ opId: hlc, deviceId, hlc, payload });
    };
    const undoAndReplay = (state: TrackerState) => {
      const persisted = JSON.parse(JSON.stringify(state)) as TrackerState;
      const undone = undoLastChange(persisted, clock, ops);
      const replayed = materializeOpLog([...ops, ...undone.compensatingOps], deviceId);
      expect(replayed.channels).toEqual(undone.state.channels);
      expect(projectLibrary(replayed)[0]?.language).toBe(projectLibrary(undone.state)[0]?.language);
      return replayed;
    };
    const imported = applyImport(createInitialState(deviceId), parseExtensionScrape('history', [
      { videoId, channelId, audioLanguage: 'en', durationSeconds: 600 },
    ])).state;
    addOp({ type: 'add_evidence', evidence: Object.values(imported.evidenceById)[0]! });

    const change = (state: TrackerState, language: string, applyToExisting: boolean) => {
      const changed = applyChannelLanguageChange(state, channelId, language, applyToExisting);
      addOp({ type: 'set_channel_language', channel: changed.channels[channelId]!, applyToExisting });
      return changed;
    };
    const first = change(materializeOpLog(ops, deviceId), 'es', true);
    expect(undoAndReplay(first).channels[channelId]).toBeUndefined();

    const future = change(materializeOpLog(ops, deviceId), 'fr', false);
    expect(undoAndReplay(future).videoOverrides[videoId]?.assignedChannelLanguage).toBeUndefined();

    const all = change(materializeOpLog(ops, deviceId), 'de', true);
    expect(undoAndReplay(all).videoOverrides[videoId]?.assignedChannelLanguage).toBe('es');
  });

  test('Distinct deleted Takeout videos and mixed-source language certainty stay accurate', () => {
    const deleted = parseTakeoutHistoryJson(
      JSON.stringify([
        { title: 'Watched a video that has been removed', time: '2026-11-01T10:00:00Z' },
        { title: 'Watched a video that has been removed', time: '2026-11-20T10:00:00Z' },
      ]),
    );
    let state = applyImport(createInitialState(), deleted).state;
    expect(projectLibrary(state)).toHaveLength(2);
    expect(projectLibrary(state).every((i) => i.status === 'counted')).toBe(true);

    // Known audioLanguage from API should not become uncertain when Takeout history has no language
    state = applyImport(
      state,
      parseYouTubeApiRatings({
        rating: 'like',
        items: [{ id: 'langCert001', snippet: { defaultAudioLanguage: 'ja' }, contentDetails: { duration: 'PT5M' } }],
      }),
    ).state;
    state = applyImport(
      state,
      parseTakeoutHistoryJson(
        JSON.stringify([
          { title: 'Watched Known JA', titleUrl: 'https://www.youtube.com/watch?v=langCert001', time: '2026-11-02T10:00:00Z' },
        ]),
      ),
    ).state;
    const certItem = projectLibrary(state).find((i) => i.videoId === 'langCert001')!;
    expect(certItem.language).toBe('ja');
    expect(certItem.languageUncertain).toBe(false);
  });

  test('Preserves real video titles, normalizes invalid durations, and respects channel language in import preview', () => {
    let state = createInitialState('dev-A');
    state = applyChannelLanguageChange(state, 'UCesChan', 'es', true);

    const history = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Real Spanish Title',
          titleUrl: 'https://www.youtube.com/watch?v=keepTitle01',
          subtitles: [{ name: 'Canal ES', url: 'https://www.youtube.com/channel/UCesChan' }],
          time: '2026-11-01T10:00:00Z',
          durationSeconds: 600,
        },
      ]),
    );
    const preview = previewImport(state, history);
    expect(preview.problems.some((p) => p.code === 'missing_language')).toBe(false);
    state = applyImport(state, history).state;

    // Later playlist row without title or with invalid duration must not clobber the real title
    const playlist = parsePublicPlaylist('PLkeep', [
      { videoId: 'keepTitle01', durationSeconds: -5, addedAt: '2026-11-01T12:00:00Z' },
      { videoId: 'badDur00002', durationSeconds: 0, addedAt: 'bad-date' },
    ]);
    expect(playlist.rows[0]!.metadata?.durationSeconds).toBeNull();
    expect(playlist.rows[0]!.metadata?.durationSource).toBe('unknown');
    expect(playlist.rows[1]!.metadata?.durationSeconds).toBeNull();
    state = applyImport(state, playlist).state;

    const item = projectLibrary(state).find((i) => i.videoId === 'keepTitle01')!;
    expect(item.title).toBe('Watched Real Spanish Title'.replace(/^Watched\s+/, ''));
    const badItem = projectLibrary(state).find((i) => i.videoId === 'badDur00002')!;
    expect(badItem.evidence[0]!.dateKind).toBe('unknown');
  });

  test('Repeated backup restores generate distinct opIds and reject malformed restore certificates', () => {
    const owner = generateDeviceIdentity('dev-owner');
    const vault = generateVaultKey('vault-rep', owner);
    const backup = exportEncryptedBackup({ vault, ops: [] }, 'backup-pass-1', 1024);
    const clock = new HlcClock(owner.deviceId);
    const fixedNow = '2026-11-26T18:00:00.000Z';

    const r1 = restoreBackupAndMerge([], vault, owner, backup, 'backup-pass-1', clock, fixedNow);
    const r2 = restoreBackupAndMerge(r1.mergedOps, r1.vault, owner, backup, 'backup-pass-1', clock, fixedNow);
    expect(r2.mergedOps.length).toBe(2);

    const badEnv = encryptOpEnvelope(
      {
        opId: 'op-bad-cert',
        deviceId: 'other-dev',
        hlc: new HlcClock('other-dev').tick(1000),
        payload: { type: 'set_video_language', videoId: 'v1', language: 'es' },
      },
      vault,
      generateDeviceIdentity('other-dev'),
      { ...r1.restoreCert, newDeviceId: 'other-dev', recoverySignatureHex: 'not-valid-hex' },
    );
    expect(() => decryptOpEnvelope(badEnv, vault)).toThrow(/approvedDevices/);
  });

  test('Takeout playlist and liked-videos CSVs parse timestamps, handle malformed rows, and merge with watch history', () => {
    let state = createInitialState();
    const history = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Comprehensible Japanese',
          titleUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          subtitles: [{ name: 'Nihongo', url: 'https://www.youtube.com/channel/UCjp1' }],
          time: '2026-07-06T07:30:00Z',
          durationSeconds: 600,
          audioLanguage: 'ja',
        },
      ]),
    );
    state = applyImport(state, history).state;

    const playlistCsv = [
      '\uFEFFPlaylist ID,Channel ID,Time Created',
      'PLstudyJP,UCme,2026-01-01T00:00:00+00:00',
      '',
      'Video ID,Playlist Video Creation Timestamp',
      'dQw4w9WgXcQ,2026-07-06T07:37:02+00:00',
      'jNQXAC9IVRw,2026-07-08 00:42:19 +01:00',
      'not-a-valid-id,2026-07-08T00:00:00Z',
    ].join('\r\n');
    const playlistPayload = parseTakeoutPlaylistCsv(playlistCsv);
    expect(playlistPayload.method).toBe('takeout_playlist');
    expect(playlistPayload.scope).toBe('Takeout playlist PLstudyJP');
    expect(playlistPayload.rows).toHaveLength(2);
    expect(playlistPayload.errorMessage).toContain('Skipped 1 malformed');

    const playlistResult = applyImport(state, playlistPayload);
    expect(playlistResult.batch.outcome).toBe('partial');
    state = playlistResult.state;

    const likesCsv = [
      'Video ID,Playlist Video Creation Timestamp',
      'jNQXAC9IVRw,2026-07-07T23:45:00Z',
    ].join('\n');
    const likesPayload = parseTakeoutPlaylistCsv(likesCsv, { kind: 'likes' });
    expect(likesPayload.method).toBe('takeout_likes');
    expect(likesPayload.rows[0]!.eventType).toBe('like');
    expect(likesPayload.rows[0]!.dateKind).toBe('assumed_completion_like');
    state = applyImport(state, likesPayload).state;

    const byId = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
    const first = byId.get('dQw4w9WgXcQ')!;
    expect(first.title).toBe('Comprehensible Japanese');
    expect(first.evidence.map((e) => e.method)).toEqual(['takeout_history', 'takeout_playlist']);
    expect(computeTotals(state).byLanguage['ja']!.countedVideos).toBe(1);

    const second = byId.get('jNQXAC9IVRw')!;
    expect(second.attributedDay).toBe('2026-07-07');
    expect(second.dateUncertain).toBe(false);
    expect(second.dateLabel).toBe('assumed_completion');
    expect(second.evidence.map((e) => e.eventType)).toEqual(['playlist_addition', 'like']);
    expect(second.evidence[0]).toMatchObject({
      timestamp: '2026-07-07T23:42:19.000Z',
      hasTimeZone: true,
      originalOffset: '+01:00',
    });

    const badHeader = parseTakeoutPlaylistCsv('Foo,Bar\n1,2\n');
    expect(previewImport(state, badHeader).outcome).toBe('failed');
  });

  test('Takeout CSVs reject malformed quotes and playlist evidence preserves known availability', () => {
    const state = applyImport(createInitialState(), parseTakeoutHistoryJson(JSON.stringify([{
      title: 'Watched Private video',
      titleUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    }]))).state;
    const header = 'Video ID,Playlist Video Creation Timestamp';
    const valid = parseTakeoutPlaylistCsv(`${header}\ndQw4w9WgXcQ,"2026-07-07 23:42:19 UTC"`);
    const imported = applyImport(state, valid).state;
    const [item] = projectLibrary(imported);
    expect(item?.availability).toBe('private');
    expect(item?.evidence[1]).toMatchObject({
      timestamp: '2026-07-07T23:42:19.000Z',
      hasTimeZone: true,
      originalOffset: 'UTC',
    });
    const malformedPlaylist = parseTakeoutPlaylistCsv(`${header}\n"dQw4w9WgXcQ"x,\n`);
    expect(previewImport(state, malformedPlaylist).outcome).toBe('failed');
    const malformedSubscriptions = parseTakeoutSubscriptionsCsv('Channel ID,Channel Title\nUC1,"Unclosed');
    expect(malformedSubscriptions.channels).toHaveLength(0);
    expect(malformedSubscriptions.errorMessage).toContain('CSV record 2');
  });

  test('Takeout subscriptions CSV seeds channels, preserves existing languages, and syncs via op-log', () => {
    const clock = new HlcClock('dev-sub');
    const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick();
      return { opId: `op-${hlc}`, deviceId: clock.deviceId, hlc, payload };
    };

    let state = createInitialState('dev-sub');
    state.settings.trackingMode = 'channels';
    state = applyChannelLanguageChange(state, 'UCes1', 'es', true);
    const initialOps: OpEnvelope[] = [
      makeOp({
        type: 'set_channel_language',
        channel: state.channels['UCes1']!,
        applyToExisting: true,
      }),
    ];

    const subsCsv = [
      '\uFEFFChannel Id,Channel Url,Channel Title',
      'UCes1,http://www.youtube.com/channel/UCes1,"Canal Español, Oficial"',
      ',http://www.youtube.com/channel/UCfr2,Français Facile',
      'UCfr2,http://www.youtube.com/channel/UCfr2,Duplicate Ignored',
      ',,Missing Both',
    ].join('\n');

    const payload = parseTakeoutSubscriptionsCsv(subsCsv);
    expect(payload.channels).toHaveLength(2);
    expect(payload.skippedCount).toBe(1);

    const preview = previewTakeoutSubscriptions(state, payload);
    expect(preview.newChannels.map((c) => c.channelId)).toEqual(['UCfr2']);
    expect(preview.existingChannels.map((c) => c.channelId)).toEqual(['UCes1']);
    expect(preview.updatedTitleCount).toBe(1);

    const applied = applyTakeoutSubscriptionsWithOps(state, payload, makeOp);
    expect(applied.addedCount).toBe(1);
    expect(applied.updatedCount).toBe(1);
    expect(applied.state.channels['UCes1']!.language).toBe('es');
    expect(applied.state.channels['UCes1']!.channelTitle).toBe('Canal Español, Oficial');
    expect(applied.state.channels['UCfr2']!.language).toBe('');
    expect(applied.state.channels['UCfr2']!.channelTitle).toBe('Français Facile');

    // Unassigned subscription channel must not count in channels-only mode until given a language
    const history = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched French Video',
          titleUrl: 'https://www.youtube.com/watch?v=frSubVid001',
          subtitles: [{ name: 'Français Facile', url: 'https://www.youtube.com/channel/UCfr2' }],
          time: '2026-11-10T10:00:00Z',
          durationSeconds: 600,
        },
      ]),
    );
    const withVid = applyImport(applied.state, history).state;
    expect(projectLibrary(withVid)[0]!.status).toBe('evidence-only');

    // Assigning a language for future imports only keeps existing videos on the unassigned channel untouched
    const futureOnly = applyChannelLanguageChange(withVid, 'UCfr2', 'fr', false);
    expect(projectLibrary(futureOnly)[0]!.status).toBe('evidence-only');
    expect(projectLibrary(futureOnly)[0]!.language).toBeNull();

    const withLang = applyChannelLanguageChange(withVid, 'UCfr2', 'fr', true);
    expect(projectLibrary(withLang)[0]!.status).toBe('counted');
    expect(projectLibrary(withLang)[0]!.language).toBe('fr');

    // Op-log replay preserves both channels and titles
    const replayed = materializeOpLog([...initialOps, ...applied.ops], 'dev-sub');
    expect(replayed.channels['UCes1']!.channelTitle).toBe('Canal Español, Oficial');
    expect(replayed.channels['UCes1']!.language).toBe('es');
    expect(replayed.channels['UCfr2']!.channelTitle).toBe('Français Facile');
  });

  test('A subscription refresh preserves concurrent language edits and leaves video assignments alone', () => {
    const channelId = 'UCstudy';
    const clockA = new HlcClock('A');
    const makeOp = (clock: HlcClock, time: number, payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick(time);
      return { opId: hlc, deviceId: clock.deviceId, hlc, payload };
    };
    const initial = makeOp(clockA, 1000, {
      type: 'set_channel_language',
      channel: { channelId, language: 'es', channelTitle: 'Original', updatedAt: '2026-11-01T00:00:00Z' },
      applyToExisting: true,
    });
    const shared = applyImportWithOps(materializeOpLog([initial], 'A'), parseExtensionScrape('history', [
      { videoId: 'keepVid0001', channelId, audioLanguage: 'es', durationSeconds: 600 },
    ]), (payload) => makeOp(clockA, 2000, payload));
    const ops = [initial, ...shared.ops];
    const refresh = applyTakeoutSubscriptionsWithOps(
      shared.state,
      parseTakeoutSubscriptionsCsv('Channel ID,Channel Title\nUCstudy,Renamed'),
      (payload) => makeOp(clockA, 4000, payload),
    );
    expect(refresh.state.videoOverrides).toEqual(shared.state.videoOverrides);

    for (const time of [3000, 5000]) {
      const clockB = new HlcClock('B');
      const peerState = applyChannelLanguageChange(shared.state, channelId, 'fr', true);
      const { language, updatedAt } = peerState.channels[channelId]!;
      const peerEdit = makeOp(clockB, time, {
        type: 'set_channel_language',
        channel: { channelId, language, updatedAt },
        applyToExisting: true,
        baseHlc: initial.hlc,
      });
      const merged = mergeOpLogs([...ops, ...refresh.ops], [peerEdit]);
      const replayed = materializeOpLog(merged, 'B');
      expect(replayed.channels[channelId]).toMatchObject({ channelTitle: 'Renamed', language: 'fr' });
      expect(replayed.deviceConflicts).toHaveLength(0);
      expect(projectLibrary(replayed)[0]?.language).toBe('fr');
      expect(getLatestFieldHlc(merged, 'channel', channelId, 'language')).toBe(peerEdit.hlc);

      replayed.undoStack = peerState.undoStack;
      const undone = undoLastChange(replayed, clockB, merged);
      expect(undone.state.channels[channelId]).toMatchObject({ channelTitle: 'Renamed', language: 'es' });
      expect(materializeOpLog([...merged, ...undone.compensatingOps], 'B').channels).toEqual(undone.state.channels);
    }
  });

  test('Channel language previews count tracking-scope changes even when the language is unchanged', () => {
    const channelId = 'UCstudy';
    const videoId = 'scopeVid001';
    const initial = createInitialState();
    initial.settings.trackingMode = 'channels';
    const state = applyImport(initial, parseExtensionScrape('history', [
      { videoId, channelId, audioLanguage: 'es', durationSeconds: 600 },
    ])).state;
    const preview = previewChannelLanguageChange(state, channelId, 'es', true);
    expect(preview.affectedVideoCount).toBe(1);
    expect(preview.totalsBefore.byLanguage.es?.lifetimeMinutes).toBe(0);
    expect(preview.totalsAfter.byLanguage.es?.lifetimeMinutes).toBe(10);

    state.settings.trackingMode = 'both';
    state.settings.trackedLanguages = ['fr'];
    const overridden = setVideoLanguageOverride(state, videoId, 'es');
    const futureOnly = applyChannelLanguageChange(overridden, channelId, 'es', false);
    expect(projectLibrary(futureOnly)[0]).toMatchObject({ language: 'es', status: 'evidence-only' });
  });

  test('formatDayInTimeZone agrees across UTC aliases for rolled-over and unusual calendar dates', () => {
    for (const timestamp of [
      '2023-02-29T12:00:00Z',
      '2024-01-01T24:00:00Z',
      '0000-01-01T00:00:00Z',
      '-000001-01-01T00:00:00Z',
      '+010000-01-01T00:00:00Z',
    ]) {
      expect(formatDayInTimeZone(timestamp, 'UTC')).toBe(formatDayInTimeZone(timestamp, 'Etc/UTC'));
    }
  });

  test('Filtered Takeout watch history requires tracked channels or imported playlists and enriches playlist videos', () => {
    const emptyState = createInitialState();
    const emptyFilter = buildTakeoutHistoryFilter(emptyState);
    const rejected = parseTakeoutHistoryJson('[]', 'watch-history.json', emptyFilter);
    expect(rejected.errorMessage).toContain('Set up at least one tracked channel');
    expect(previewImport(emptyState, rejected).outcome).toBe('failed');

    // Seed one unassigned subscription channel, one tracked channel, and one playlist video
    let state = emptyState;
    const subs = parseTakeoutSubscriptionsCsv(
      'Channel Id,Channel Url,Channel Title\nUCunassigned,https://www.youtube.com/channel/UCunassigned,English News\nUCspanish,https://www.youtube.com/channel/UCspanish,Canal ES\n',
    );
    state = applyTakeoutSubscriptionsWithOps(state, subs, (p) => ({
      opId: `op-${Math.random()}`,
      deviceId: 'dev',
      hlc: new HlcClock('dev').tick(),
      payload: p,
    })).state;
    state = applyChannelLanguageChange(state, 'UCspanish', 'es', true);

    const playlist = parseTakeoutPlaylistCsv(
      'Video ID,Playlist Video Creation Timestamp\nplVid000001,2026-11-05T12:00:00Z\n',
    );
    state = applyImport(state, playlist).state;

    const filter = buildTakeoutHistoryFilter(state);
    expect([...filter.channelIds]).toEqual(['UCspanish']);
    expect([...filter.videoIds]).toEqual(['plVid000001']);

    const historyJson = JSON.stringify([
      {
        title: 'Watched Spanish Lesson',
        titleUrl: 'https://www.youtube.com/watch?v=esVid000001',
        subtitles: [{ name: 'Canal ES', url: 'https://www.youtube.com/channel/UCspanish' }],
        time: '2026-11-06T10:00:00Z',
        durationSeconds: 600,
      },
      {
        title: 'Watched Playlist Video With Real Title',
        titleUrl: 'https://www.youtube.com/watch?v=plVid000001',
        subtitles: [{ name: 'Other Channel', url: 'https://www.youtube.com/channel/UCother' }],
        time: '2026-11-05T11:00:00Z',
        durationSeconds: 900,
      },
      {
        title: 'Watched Unassigned Subscription Video',
        titleUrl: 'https://www.youtube.com/watch?v=unVid000001',
        subtitles: [{ name: 'English News', url: 'https://www.youtube.com/channel/UCunassigned' }],
        time: '2026-11-06T11:00:00Z',
      },
      {
        title: 'Watched a video that has been removed',
        time: '2026-11-06T12:00:00Z',
      },
    ]);

    const payload = parseTakeoutHistoryJson(historyJson, 'watch-history.json', filter);
    expect(payload.rows.map((r) => r.videoId)).toEqual(['esVid000001', 'plVid000001']);
    expect(payload.filterSummary).toEqual({
      totalEntries: 4,
      matchedByChannel: 1,
      matchedByKnownVideo: 1,
      skippedOutsideScope: 2,
      skippedMissingChannel: 1,
    });

    const preview = previewImport(state, payload);
    expect(preview.filterSummary).toEqual(payload.filterSummary);
    state = applyImport(state, payload).state;

    const byId = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
    expect(byId.size).toBe(2);
    expect(byId.get('esVid000001')!.language).toBe('es');
    expect(byId.get('plVid000001')!.title).toBe('Playlist Video With Real Title');
    expect(byId.get('plVid000001')!.dateLabel).toBe('recorded_watch');
  });

  test('extractYouTubeChannelId accepts channel URLs and raw IDs and rejects handles or non-YouTube URLs', () => {
    const channelId = 'UC1234567890abcdefgh-_kw';
    expect(extractYouTubeChannelId(`https://www.youtube.com/channel/${channelId}`)).toBe(channelId);
    expect(extractYouTubeChannelId(`https://m.youtube.com/channel/${channelId}/videos`)).toBe(channelId);
    expect(extractYouTubeChannelId(`youtube.com/channel/${channelId}?sub_confirmation=1`)).toBe(channelId);
    expect(extractYouTubeChannelId(`  ${channelId}  `)).toBe(channelId);
    expect(extractYouTubeChannelId('https://www.youtube.com/@somehandle')).toBeNull();
    expect(extractYouTubeChannelId('@somehandle')).toBeNull();
    expect(extractYouTubeChannelId('somehandle')).toBeNull();
    expect(extractYouTubeChannelId('UCshort')).toBeNull();
    expect(extractYouTubeChannelId(`https://www.youtube.com/channel/${channelId}extra`)).toBeNull();
    expect(extractYouTubeChannelId(`https://example.com/channel/${channelId}`)).toBeNull();
  });

  test('Adding a channel with an optional title sets the title, replays cleanly, and removes it on undo', () => {
    const clock = new HlcClock('dev-add');
    const initial = createInitialState('dev-add');
    const added = applyChannelLanguageChange(initial, 'UCmanual1', 'es', true, 'Canal Manual');
    expect(added.channels['UCmanual1']).toMatchObject({
      channelId: 'UCmanual1',
      channelTitle: 'Canal Manual',
      language: 'es',
    });

    const addOp: OpEnvelope = {
      opId: 'op-add-manual',
      deviceId: 'dev-add',
      hlc: clock.tick(),
      payload: {
        type: 'set_channel_language',
        channel: added.channels['UCmanual1']!,
        applyToExisting: true,
      },
    };
    const replayed = materializeOpLog([addOp], 'dev-add');
    expect(replayed.channels['UCmanual1']).toMatchObject({
      channelId: 'UCmanual1',
      channelTitle: 'Canal Manual',
      language: 'es',
    });

    const undone = undoLastChange(added, clock, [addOp]);
    expect(undone.state.channels['UCmanual1']).toBeUndefined();
    expect(materializeOpLog([addOp, ...undone.compensatingOps], 'dev-add').channels['UCmanual1']).toBeUndefined();
  });

  test('Undo restores a manually replaced channel title unless a subscription refresh superseded it', () => {
    const channelId = 'UCmanual1';
    const clock = new HlcClock('dev-add');
    const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick();
      return { opId: hlc, deviceId: clock.deviceId, hlc, payload };
    };
    const initialOp = makeOp({
      type: 'set_channel_language',
      channel: { channelId, channelTitle: 'Original', language: 'es', updatedAt: '2026-11-01T00:00:00Z' },
      applyToExisting: true,
    });
    const renamed = applyChannelLanguageChange(materializeOpLog([initialOp], clock.deviceId), channelId, 'fr', true, 'Manual');
    const renameOp = makeOp({ type: 'set_channel_language', channel: renamed.channels[channelId]!, applyToExisting: true });
    const ops = [initialOp, renameOp];
    const undone = undoLastChange(renamed, clock, ops);
    expect(undone.state.channels[channelId]).toMatchObject({ channelTitle: 'Original', language: 'es' });
    expect(materializeOpLog([...ops, ...undone.compensatingOps], clock.deviceId).channels).toEqual(undone.state.channels);

    const refreshed = applyTakeoutSubscriptionsWithOps(
      renamed,
      parseTakeoutSubscriptionsCsv(`Channel ID,Channel Title\n${channelId},Refreshed`),
      makeOp,
    );
    const refreshedOps = [...ops, ...refreshed.ops];
    const undoneAfterRefresh = undoLastChange(refreshed.state, clock, refreshedOps);
    expect(undoneAfterRefresh.state.channels[channelId]).toMatchObject({ channelTitle: 'Refreshed', language: 'es' });
    expect(materializeOpLog([...refreshedOps, ...undoneAfterRefresh.compensatingOps], clock.deviceId).channels)
      .toEqual(undoneAfterRefresh.state.channels);
  });

  test('Boolean qualification expressions support AND, OR, NOT, grouping, and positive-only date eligibility', () => {
    // Parsing, precedence, formatting, and error handling
    const grouped = parseQualificationRule('watched and liked or playlist');
    expect(grouped.expression).toBe('(watched AND liked) OR playlist');
    expect(formatQualificationRule(grouped)).toBe('(watched AND liked) OR playlist');

    const negated = parseQualificationRule('watched AND NOT disliked');
    expect(negated.expression).toBe('watched AND NOT disliked');
    expect(isDateKindEligible('assumed_completion_dislike', negated)).toBe(false);
    expect(isDateKindEligible('recorded_watch', negated)).toBe(true);

    const doubleNeg = parseQualificationRule('NOT (NOT liked)');
    expect(isDateKindEligible('assumed_completion_like', doubleNeg)).toBe(true);

    expect(() => parseQualificationRule('watched AND')).toThrow(/Unexpected end/);
    expect(() => parseQualificationRule('(watched AND liked')).toThrow(/Unclosed/);
    expect(() => parseQualificationRule('watched )')).toThrow(/without a matching/);
    expect(() => parseQualificationRule('watched liked')).toThrow(/combine conditions/);
    expect(() => parseQualificationRule('watched AND unknown_atom')).toThrow(/Unknown condition/);

    // Evaluation & date attribution: watched AND NOT disliked
    let state = createInitialState();
    state = applyImport(
      state,
      parseExtensionScrape('history', [
        { videoId: 'okVid000001', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z', audioLanguage: 'es' },
        { videoId: 'badVid00002', durationSeconds: 600, timestamp: '2026-11-01T11:00:00Z', audioLanguage: 'es' },
      ]),
    ).state;
    state = applyImport(
      state,
      parseYouTubeApiRatings({
        rating: 'dislike',
        items: [{ id: 'badVid00002', snippet: { defaultAudioLanguage: 'es' }, contentDetails: { duration: 'PT10M' } }],
      }),
    ).state;

    const preview = previewQualificationChange(state, negated);
    expect(preview.noLongerCounted).toBe(1);
    state = applyQualificationChange(state, negated);
    const byId = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
    expect(byId.get('okVid000001')!.status).toBe('counted');
    expect(byId.get('badVid00002')!.status).toBe('evidence-only');

    // (watched AND liked) OR playlist: playlist+like only uses playlist date, not like date
    let state2 = createInitialState();
    state2 = applyImport(
      state2,
      parsePublicPlaylist('PL1', [
        { videoId: 'plLike00001', addedAt: '2026-11-02T10:00:00Z', durationSeconds: 600, audioLanguage: 'es' },
      ]),
    ).state;
    state2 = applyImport(
      state2,
      parseYouTubeApiRatings({
        rating: 'like',
        items: [
          {
            id: 'plLike00001',
            snippet: { defaultAudioLanguage: 'es' },
            contentDetails: { duration: 'PT10M' },
            ratingTimestamp: '2026-11-20T10:00:00Z',
          },
          {
            id: 'likeOnly002',
            snippet: { defaultAudioLanguage: 'es' },
            contentDetails: { duration: 'PT10M' },
            ratingTimestamp: '2026-11-20T10:00:00Z',
          },
        ],
      }),
    ).state;
    state2 = applyQualificationChange(state2, grouped);
    const byId2 = new Map(projectLibrary(state2).map((i) => [i.videoId, i]));
    expect(byId2.get('plLike00001')!.status).toBe('counted');
    expect(byId2.get('plLike00001')!.attributedDay).toBe('2026-11-02');
    expect(byId2.get('likeOnly002')!.status).toBe('evidence-only');
  });

  test('Clearing the qualification rule preserves the count-none setting', () => {
    const state = applyImport(createInitialState(), parseExtensionScrape('history', [
      { videoId: 'blankRule01', durationSeconds: 600, timestamp: '2026-11-01T10:00:00Z', audioLanguage: 'es' },
    ])).state;
    const rule = parseQualificationRule('  ');

    expect(rule).toEqual({ clauses: [] });
    expect(formatQualificationRule(rule)).toBe('');
    expect(previewQualificationChange(state, rule).noLongerCounted).toBe(1);
    expect(projectLibrary(applyQualificationChange(state, rule))[0]!.status).toBe('evidence-only');
  });

  test('Repeated positive groups produce only distinct legacy clauses', () => {
    const expression = Array<string>(14).fill('(watched OR liked)').join(' AND ');

    expect(parseQualificationRule(expression).clauses).toEqual([
      ['watch_history'], ['watch_history', 'like'], ['like'],
    ]);
  });

  test('Qualification rules report excessive nesting before saving the formatted expression', () => {
    const grouped = '(liked OR watched AND playlist)';
    const valid = parseQualificationRule('NOT '.repeat(254) + grouped);

    expect(parseQualificationRule(valid.expression!)).toEqual(valid);
    expect(() => parseQualificationRule('NOT '.repeat(255) + grouped)).toThrow(/Rule nesting exceeds/);
    expect(() => parseQualificationRule('('.repeat(257) + 'liked' + ')'.repeat(257))).toThrow(/Rule nesting exceeds/);
  });

  test('Selective Takeout subscriptions import adds only chosen channels with languages and replays cleanly', () => {
    const clock = new HlcClock('dev-sub-sel');
    const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick();
      return { opId: `op-${hlc}`, deviceId: clock.deviceId, hlc, payload };
    };

    const existingOp = makeOp({
      type: 'set_channel_language',
      channel: {
        channelId: 'UCexisting01',
        channelTitle: 'Old Title',
        language: 'es',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      applyToExisting: true,
    });
    const baseState = materializeOpLog([existingOp], clock.deviceId);

    const csv = [
      'Channel Id,Channel Url,Channel Title',
      'UCexisting01,https://www.youtube.com/channel/UCexisting01,New Title',
      'UCwanted0002,https://www.youtube.com/channel/UCwanted0002,Japanese Comprehensible',
      'UCignored003,https://www.youtube.com/channel/UCignored003,Unrelated Tech Channel',
      'UCunlabeled4,https://www.youtube.com/channel/UCunlabeled4,Maybe Later Channel',
    ].join('\n');

    const payload = parseTakeoutSubscriptionsCsv(csv, 'subscriptions.csv');
    const applied = applyTakeoutSubscriptionsWithOps(baseState, payload, makeOp, {
      selections: [
        { channelId: 'UCexisting01', language: 'es' }, // title refresh only, same language
        { channelId: 'UCwanted0002', language: 'ja' }, // new channel with language
        { channelId: 'UCunlabeled4' }, // new channel without language
        { channelId: 'UCnotInCsv99', language: 'fr' }, // ignored: not in payload
      ],
      existingOps: [existingOp],
      nowIso: '2026-11-28T11:40:00.000Z',
    });

    expect(applied.addedCount).toBe(2);
    expect(applied.updatedCount).toBe(1);
    expect(Object.keys(applied.state.channels).sort()).toEqual([
      'UCexisting01',
      'UCunlabeled4',
      'UCwanted0002',
    ]);
    expect(applied.state.channels['UCignored003']).toBeUndefined();
    expect(applied.state.channels['UCnotInCsv99']).toBeUndefined();
    expect(applied.state.channels['UCexisting01']).toMatchObject({
      channelTitle: 'New Title',
      language: 'es',
    });
    expect(applied.state.channels['UCwanted0002']).toMatchObject({
      channelTitle: 'Japanese Comprehensible',
      language: 'ja',
    });
    expect(applied.state.channels['UCunlabeled4']).toMatchObject({
      channelTitle: 'Maybe Later Channel',
      language: '',
    });

    // Op-log replay matches applied state exactly
    const replayed = materializeOpLog([existingOp, ...applied.ops], 'dev-peer');
    expect(replayed.channels).toEqual(applied.state.channels);
    expect(applied.ops.map((o) => o.payload.type)).toEqual([
      'upsert_channel_subscription',
      'set_channel_language',
      'upsert_channel_subscription',
    ]);
  });

  test('Subscription language changes preview scope, preserve concurrent titles, and undo as a group', () => {
    const local = new HlcClock('local');
    const peer = new HlcClock('peer');
    function makeOp(clock: HlcClock, time: number, payload: OpEnvelope['payload']): OpEnvelope {
      const hlc = clock.tick(time);
      return { opId: hlc, deviceId: clock.deviceId, hlc, payload };
    }
    const existing = makeOp(peer, 1000, {
      type: 'set_channel_language',
      channel: { channelId: 'UCstudy', channelTitle: 'Original', language: 'es', updatedAt: '2026-11-01T00:00:00Z' },
      applyToExisting: true,
    });
    const history = applyImportWithOps(materializeOpLog([existing], local.deviceId), parseExtensionScrape('history', [
      { videoId: 'esStudy0001', channelId: 'UCstudy', durationSeconds: 600 },
      { videoId: 'jaStudy0001', channelId: 'UCnew', audioLanguage: 'en', durationSeconds: 1200 },
    ]), (payload) => makeOp(local, 2000, payload));
    const previousOps = [existing, ...history.ops];
    const before = materializeOpLog(previousOps, local.deviceId);
    const csv = parseTakeoutSubscriptionsCsv('Channel ID,Channel Title\nUCstudy,Original\nUCnew,Japanese');
    const selections = [{ channelId: 'UCstudy', language: 'fr' }, { channelId: 'UCnew', language: 'ja' }];

    for (const applyLanguageToExisting of [true, false]) {
      const imported = applyTakeoutSubscriptionsWithOps(before, csv, (payload) => makeOp(local, 4000, payload), {
        selections,
        applyLanguageToExisting,
        existingOps: previousOps,
      });
      const impact = previewChannelLanguageImpact(before, imported.state, new Set(['UCstudy', 'UCnew']));
      expect(impact.affectedVideoCount).toBe(applyLanguageToExisting ? 2 : 0);
      expect(impact.totalsAfter.byLanguage.fr?.lifetimeMinutes).toBe(applyLanguageToExisting ? 10 : undefined);
      expect(impact.totalsAfter.byLanguage.es?.lifetimeMinutes).toBe(applyLanguageToExisting ? undefined : 10);

      const refresh = makeOp(peer, 3000, {
        type: 'upsert_channel_subscription',
        subscription: { channelId: 'UCstudy', channelTitle: 'Refreshed by peer', updatedAt: '2026-11-02T00:00:00Z' },
      });
      const merged = [...previousOps, refresh, ...imported.ops];
      const replayed = materializeOpLog(merged, local.deviceId);
      expect(replayed.channels.UCstudy).toMatchObject({ channelTitle: 'Refreshed by peer', language: 'fr' });
      expect(replayed.deviceConflicts).toHaveLength(0);
      expect(projectLibrary(replayed)).toEqual(projectLibrary(imported.state));

      replayed.undoStack = JSON.parse(JSON.stringify(imported.state.undoStack));
      const undone = undoLastChange(replayed, local, merged);
      expect(undone.compensatingOps).toHaveLength(2);
      expect(undone.state.channels.UCstudy).toMatchObject({ channelTitle: 'Refreshed by peer', language: 'es' });
      expect(undone.state.channels.UCnew).toBeUndefined();
      expect(projectLibrary(undone.state)).toEqual(projectLibrary(before));
      expect(materializeOpLog([...merged, ...undone.compensatingOps], local.deviceId).channels)
        .toEqual(undone.state.channels);
    }
  });
});
