import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  advanceClockFromOps,
  applyBulkConflictResolution,
  applyImportWithOps,
  applyQualificationChange,
  applyTimeZoneChange,
  assignVideoDate,
  computeTotals,
  createHttpEncryptedRelayClient,
  createInitialState,
  exportEncryptedBackup,
  getLatestFieldHlc,
  HlcClock,
  materializeOpLog,
  parseExtensionScrape,
  parsePublicPlaylist,
  parseTakeoutHistoryJson,
  parseYouTubeApiRatings,
  previewBulkConflictResolution,
  previewImport,
  previewQualificationChange,
  previewTimeZoneChange,
  restoreBackupAndMerge,
  searchLibrary,
  setVideoCreditedDuration,
  setVideoExcluded,
  setVideoLanguageOverride,
  syncWithEncryptedRelay,
  syncWithDirectPeer,
  checkPairingOffer,
  createPairingOffer,
  createPairingRequest,
  createEncryptedKeyTransfer,
  openEncryptedKeyTransfer,
  createWebSocketSignalingTransport,
  undoLastChange,
  type BulkResolutionPreview,
  type DeviceIdentity,
  type ExtensionScrapedVideo,
  type ImportPayload,
  type ImportPreview,
  type OpEnvelope,
  type PairingOffer,
  type PairingRequest,
  type EncryptedKeyTransfer,
  type PublicPlaylistItem,
  type QualificationRule,
  type RuleChangePreview,
  type TimeZoneChangePreview,
  type TrackerState,
  type VaultKeyBundle,
  type YouTubeApiVideoItem,
} from '@tracker/core';
import { IndexedDbStorage, StaleTrackerError } from './storage.ts';

const storage = new IndexedDbStorage();
type LoadedTracker = Awaited<ReturnType<IndexedDbStorage['load']>>;

type ImportSourceUi = 'takeout_history' | 'youtube_api_likes' | 'youtube_api_dislikes' | 'public_playlist' | 'extension_history';

function parseItemsEnvelope(
  rawJson: string,
  idField: 'id' | 'videoId',
  label: string,
): { parsed: Record<string, unknown> | null; items: unknown[] } {
  const parsed = JSON.parse(rawJson);
  const isObject = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  const items = Array.isArray(parsed) ? parsed : isObject ? (parsed as Record<string, unknown>).items : null;
  if (!Array.isArray(items)) {
    throw new Error(`${label} JSON must be an array or an object with an items array.`);
  }
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Each ${label} item must be a JSON object.`);
    }
    const id = (item as Record<string, unknown>)[idField];
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error(`Each ${label} item must include a non-empty string "${idField}".`);
    }
  }
  return { parsed: isObject ? (parsed as Record<string, unknown>) : null, items };
}

export function App() {
  const [ops, setOps] = useState<OpEnvelope[]>([]);
  const [state, setState] = useState<TrackerState>(() => createInitialState('web-device'));
  const [identity, setIdentity] = useState<DeviceIdentity | null>(null);
  const [vault, setVault] = useState<VaultKeyBundle | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const [search, setSearch] = useState('');
  const [importSource, setImportSource] = useState<ImportSourceUi>('takeout_history');
  const [rawImport, setRawImport] = useState('');
  const [pendingPayload, setPendingPayload] = useState<ImportPayload | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);

  const [tzDraft, setTzDraft] = useState('UTC');
  const [tzPreview, setTzPreview] = useState<TimeZoneChangePreview | null>(null);
  const [ruleDraft, setRuleDraft] = useState<QualificationRule | null>(null);
  const [rulePreview, setRulePreview] = useState<RuleChangePreview | null>(null);
  const [bulkPreview, setBulkPreview] = useState<BulkResolutionPreview | null>(null);

  const [langEdits, setLangEdits] = useState<Record<string, string>>({});
  const [durEdits, setDurEdits] = useState<Record<string, string>>({});
  const [dateEdits, setDateEdits] = useState<Record<string, string>>({});

  const [relayUrl, setRelayUrl] = useState('http://127.0.0.1:8787');
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [backupJson, setBackupJson] = useState('');
  const [pairingRequestJson, setPairingRequestJson] = useState('');
  const [pairingOfferJson, setPairingOfferJson] = useState('');
  const [keyTransferJson, setKeyTransferJson] = useState('');
  const [sasConfirmInput, setSasConfirmInput] = useState('');
  const [statusMsg, setStatusMsg] = useState('');

  const clockRef = useRef<HlcClock>(new HlcClock('web-device'));
  const revisionRef = useRef(0);
  const busyRef = useRef(false);

  const showLoadedTracker = ({ identity, vault, ops, clock, state, revision }: LoadedTracker) => {
    clockRef.current = clock;
    revisionRef.current = revision;
    setIdentity(identity);
    setVault(vault);
    setOps(ops);
    setState(state);
    setTzDraft(state.settings.timeZone);
    setLoaded(true);
  };

  useEffect(() => {
    let active = true;
    void storage.load().then((tracker) => {
      if (active) showLoadedTracker(tracker);
    }).catch((error: Error) => {
      if (active) setStatusMsg(`Could not open tracker data: ${error.message}`);
    });
    return () => { active = false; };
  }, []);

  const runMutation = (action: () => Promise<void>) => {
    if (!loaded || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void action().catch(async (error: Error) => {
      if (error instanceof StaleTrackerError) {
        try {
          showLoadedTracker(await storage.load());
          clearEditPreviews();
        } catch (loadError) {
          setStatusMsg(`Could not reload tracker data: ${(loadError as Error).message}`);
          return;
        }
      }
      setStatusMsg(error.message);
    }).finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };

  const clearImportPreview = () => {
    setPendingPayload(null);
    setImportPreview(null);
  };

  const clearEditPreviews = () => {
    clearImportPreview();
    setTzPreview(null);
    setRulePreview(null);
    setRuleDraft(null);
    setBulkPreview(null);
  };

  const persistOps = async (
    nextOps: OpEnvelope[],
    nextState: TrackerState,
    nextVault?: VaultKeyBundle,
  ) => {
    const stateToSave = nextVault
      ? nextState
      : {
          ...nextState,
          syncStatus: {
            ...nextState.syncStatus,
            pendingChanges: nextState.syncStatus.pendingChanges + Math.max(0, nextOps.length - ops.length),
          },
        };
    revisionRef.current = await storage.replaceOps(revisionRef.current, nextOps, stateToSave, nextVault);
    if (nextVault) setVault(nextVault);
    setOps(nextOps);
    setState(stateToSave);
    clearEditPreviews();
    setLangEdits({});
    setDurEdits({});
  };

  const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
    const hlc = clockRef.current.tick();
    return {
      opId: `op-${hlc}-${Math.random().toString(36).slice(2, 8)}`,
      deviceId: clockRef.current.deviceId,
      hlc,
      payload,
    };
  };

  const totals = useMemo(() => computeTotals(state), [state]);
  const library = useMemo(() => searchLibrary(state, { search }), [state, search]);
  const pendingReview = useMemo(
    () => library.filter((item) => item.status === 'pending_review'),
    [library],
  );
  const lastImport = state.importBatches.at(-1);

  const handlePreviewImport = () => {
    clearImportPreview();
    try {
      let payload: ImportPayload;
      if (importSource === 'takeout_history') {
        payload = parseTakeoutHistoryJson(rawImport);
      } else if (importSource === 'youtube_api_likes' || importSource === 'youtube_api_dislikes') {
        const { parsed, items } = parseItemsEnvelope(rawImport, 'id', 'Ratings');
        const pageInfo = parsed?.pageInfo && typeof parsed.pageInfo === 'object'
          ? (parsed.pageInfo as Record<string, unknown>)
          : undefined;
        payload = parseYouTubeApiRatings({
          rating: importSource === 'youtube_api_likes' ? 'like' : 'dislike',
          items: items as YouTubeApiVideoItem[],
          totalResults:
            typeof pageInfo?.totalResults === 'number'
              ? pageInfo.totalResults
              : typeof parsed?.totalResults === 'number'
                ? parsed.totalResults
                : undefined,
          nextPageToken: typeof parsed?.nextPageToken === 'string' ? parsed.nextPageToken : undefined,
        });
      } else if (importSource === 'public_playlist') {
        const { parsed, items } = parseItemsEnvelope(rawImport, 'videoId', 'Public playlist');
        const playlistId = typeof parsed?.playlistId === 'string' && parsed.playlistId.trim()
          ? parsed.playlistId.trim()
          : 'PL_USER';
        payload = parsePublicPlaylist(playlistId, items as PublicPlaylistItem[]);
      } else {
        const { items } = parseItemsEnvelope(rawImport, 'videoId', 'Extension scrape');
        payload = parseExtensionScrape('history', items as ExtensionScrapedVideo[]);
      }
      const preview = previewImport(state, payload);
      setPendingPayload(payload);
      setImportPreview(preview);
      setStatusMsg('');
    } catch (err) {
      setStatusMsg(`Parse error: ${(err as Error).message}`);
      return;
    }
  };

  const handleApplyImport = async () => {
    if (!pendingPayload) return;
    const imported = applyImportWithOps(state, pendingPayload, makeOp);
    await persistOps([...ops, ...imported.ops], imported.state);
    setRawImport('');
    setStatusMsg(`Imported ${imported.batch.addedCount} evidence records (${imported.batch.outcome}).`);
  };

  const handlePreviewTimeZone = () => {
    try {
      setTzPreview(previewTimeZoneChange(state, tzDraft));
    } catch (err) {
      setTzPreview(null);
      setStatusMsg((err as Error).message);
    }
  };

  const handleConfirmTimeZone = async () => {
    if (!tzPreview) return;
    const nextState = applyTimeZoneChange(state, tzPreview.nextTimeZone);
    const op = makeOp({ type: 'update_settings', patch: { timeZone: tzPreview.nextTimeZone } });
    await persistOps([...ops, op], nextState);
    setStatusMsg(`Applied time zone ${tzPreview.nextTimeZone}.`);
  };

  const handlePreviewToggleDislike = () => {
    const hasDislike = state.settings.qualificationRule.clauses.some(
      (c) => c.length === 1 && c[0] === 'dislike',
    );
    const nextRule: QualificationRule = {
      clauses: hasDislike
        ? state.settings.qualificationRule.clauses.filter((c) => !(c.length === 1 && c[0] === 'dislike'))
        : [...state.settings.qualificationRule.clauses, ['dislike']],
    };
    setRuleDraft(nextRule);
    setRulePreview(previewQualificationChange(state, nextRule));
  };

  const handleConfirmRule = async () => {
    if (!ruleDraft) return;
    const nextState = applyQualificationChange(state, ruleDraft);
    const op = makeOp({ type: 'update_settings', patch: { qualificationRule: ruleDraft } });
    await persistOps([...ops, op], nextState);
    setStatusMsg('Updated qualification rule.');
  };

  const handleConfirmBulkResolution = async () => {
    if (!bulkPreview?.affectedCount) return;
    const res = applyBulkConflictResolution(
      state,
      bulkPreview.resolvedVideoIds,
      'earliest_eligible_date',
      'manual',
    );
    const newOps = res.preview.resolvedVideoIds.map((videoId) =>
      makeOp({
        type: 'set_video_date_resolution',
        videoId,
        resolution: res.state.videoOverrides[videoId]?.dateResolution ?? null,
        baseHlc: getLatestFieldHlc(ops, 'video', videoId, 'dateResolution'),
      }),
    );
    await persistOps([...ops, ...newOps], res.state);
    setStatusMsg(`Bulk resolved ${res.preview.affectedCount} items.`);
  };

  const handleUndo = async () => {
    const res = undoLastChange(state, clockRef.current, ops);
    if (!res.undoneLabel) return;
    await persistOps([...ops, ...res.compensatingOps], res.state);
    setStatusMsg(`Undid: ${res.undoneLabel} (emitted ${res.compensatingOps.length} sync edit(s)).`);
  };

  const handleExportBackup = () => {
    if (!vault) return;
    try {
      const file = exportEncryptedBackup({ vault, ops }, backupPassphrase);
      setBackupJson(JSON.stringify(file, null, 2));
      setStatusMsg(`Exported encrypted backup (${ops.length} ops). Store file & passphrase separately.`);
    } catch (err) {
      setStatusMsg((err as Error).message);
    }
  };

  const handleRestoreMergeBackup = async () => {
    if (!identity) return;
    try {
      const parsed = JSON.parse(backupJson);
      const restored = restoreBackupAndMerge(
        ops,
        vault,
        identity,
        parsed,
        backupPassphrase,
        clockRef.current,
      );
      const mergedState = materializeOpLog(restored.mergedOps, identity.deviceId);
      mergedState.undoStack = state.undoStack;
      mergedState.syncStatus = {
        ...state.syncStatus,
        pendingChanges: restored.mergedOps.length,
      };
      await persistOps(restored.mergedOps, mergedState, restored.vault);
      setStatusMsg(
        `Restored and rejoined vault ${restored.vault.vaultId} (${restored.restoredOpCount} backup ops -> ${restored.mergedOps.length} total ops). Peers will be notified of restore/inherit.`,
      );
    } catch (err) {
      if (err instanceof StaleTrackerError) throw err;
      setStatusMsg(`Restore failed: ${(err as Error).message}`);
    }
  };

  const handleSyncRelay = async () => {
    if (!vault || !identity) return;
    const client = createHttpEncryptedRelayClient(relayUrl, vault);
    const res = await syncWithEncryptedRelay(ops, vault, identity, client);
    advanceClockFromOps(clockRef.current, res.mergedOps);
    const nextState = materializeOpLog(res.mergedOps, identity.deviceId);
    nextState.syncStatus = {
      ...res.status,
      lastSuccessAt: res.status.lastSuccessAt ?? state.syncStatus.lastSuccessAt,
    };
    nextState.undoStack = state.undoStack;
    await persistOps(res.mergedOps, nextState, res.updatedVault);
    setStatusMsg(
      res.status.lastError ?? `Synced via E2EE relay: sent ${res.sentCount}, received ${res.receivedCount}.`,
    );
  };

  const handleCreatePairingRequest = async () => {
    if (!identity) return;
    setPairingRequestJson(JSON.stringify(createPairingRequest(identity), null, 2));
    setStatusMsg('Copy the pairing request to the device sharing its vault.');
  };

  const handleCreatePairingOffer = async () => {
    if (!vault || !identity) return;
    const request = JSON.parse(pairingRequestJson) as PairingRequest;
    const offer = createPairingOffer(identity, request, vault.vaultId);
    setPairingOfferJson(JSON.stringify(offer, null, 2));
    setStatusMsg(`Copy the offer to the joining device and compare code ${offer.comparisonCode}.`);
  };

  const handleCheckPairingOffer = async () => {
    if (!identity) return;
    const offer = JSON.parse(pairingOfferJson) as PairingOffer;
    const code = checkPairingOffer(offer, createPairingRequest(identity));
    setStatusMsg(`Confirm that the sharing device displays code ${code}.`);
  };

  const handleCreateKeyTransfer = async () => {
    if (!vault || !identity) return;
    const request = JSON.parse(pairingRequestJson) as PairingRequest;
    const { transfer, updatedVault } = createEncryptedKeyTransfer(
      identity,
      request,
      sasConfirmInput,
      vault,
    );
    await persistOps(ops, state, updatedVault);
    setKeyTransferJson(JSON.stringify(transfer, null, 2));
    setStatusMsg('Copy the encrypted key transfer to the joining device.');
  };

  const handleAcceptKeyTransfer = async () => {
    if (!identity) return;
    const offer = JSON.parse(pairingOfferJson) as PairingOffer;
    const transfer = JSON.parse(keyTransferJson) as EncryptedKeyTransfer;
    const newVault = openEncryptedKeyTransfer(identity, offer, sasConfirmInput, transfer);
    await persistOps(ops, state, newVault);
    setStatusMsg(`Paired with vault ${newVault.vaultId}.`);
  };

  const handleDirectSync = async () => {
    if (!vault || !identity) return;
    const transport = createWebSocketSignalingTransport(relayUrl, vault, identity);
    const res = await syncWithDirectPeer(ops, vault, identity, transport);
    advanceClockFromOps(clockRef.current, res.mergedOps);
    const nextState = materializeOpLog(res.mergedOps, identity.deviceId);
    nextState.syncStatus = {
      ...res.status,
      lastSuccessAt: res.status.lastSuccessAt ?? state.syncStatus.lastSuccessAt,
    };
    nextState.undoStack = state.undoStack;
    await persistOps(res.mergedOps, nextState, res.updatedVault);
    setStatusMsg(
      res.status.lastError ?? `Direct synced with peer: sent ${res.sentCount}, received ${res.receivedCount}.`,
    );
  };

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 980, margin: '0 auto', padding: 24 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h1>Language Acquisition Time Tracker</h1>
        <button disabled={!loaded || busy || state.undoStack.length === 0} onClick={() => runMutation(handleUndo)}>
          Undo ({state.undoStack.length})
        </button>
      </header>

      <p style={{ color: '#555' }}>
        Sync mode: <strong>{state.syncStatus.mode}</strong> | Ops: {ops.length} | Active time zone:{' '}
        <strong>{state.settings.timeZone}</strong>. Full video durations are estimates unless user-adjusted.
      </p>
      <p>
        Pending changes: {state.syncStatus.pendingChanges} · Last sync attempt: {state.syncStatus.lastAttemptAt ?? 'Never'} · Last successful sync:{' '}
        {state.syncStatus.lastSuccessAt ?? 'Never'}
      </p>
      {state.syncStatus.lastError && state.syncStatus.lastError !== statusMsg && <p>{state.syncStatus.lastError}</p>}
      {statusMsg && <p role="status" style={{ background: '#eef', padding: 8 }}>{statusMsg}</p>}
      {state.notifications.length > 0 && (
        <div role="alert" style={{ background: '#fff3cd', border: '1px solid #f0ad4e', padding: 8, marginBottom: 12 }}>
          <strong>Vault Notifications:</strong>
          {state.notifications.map((n) => (
            <div key={n.id}>
              [{n.occurredAt}] {n.message}
            </div>
          ))}
        </div>
      )}

      <fieldset disabled={!loaded || busy} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <section style={{ marginTop: 20 }}>
        <h2>Totals by Language &amp; Settings</h2>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <input value={tzDraft} onChange={(e) => {
            setTzDraft(e.target.value);
            setTzPreview(null);
          }} placeholder="IANA Time Zone" />
          <button onClick={handlePreviewTimeZone}>Preview Time Zone</button>
          {tzPreview && (
            <button onClick={() => runMutation(handleConfirmTimeZone)}>
              Confirm {tzPreview.nextTimeZone} ({tzPreview.changedDayVideoIds.length} dates shift)
            </button>
          )}
          <button onClick={handlePreviewToggleDislike}>Preview Toggle Dislike Qualification</button>
          {rulePreview && (
            <button onClick={() => runMutation(handleConfirmRule)}>
              Confirm Rule (+{rulePreview.newlyCounted} / -{rulePreview.noLongerCounted})
            </button>
          )}
        </div>
        {Object.values(totals.byLanguage).length === 0 ? (
          <p>No videos imported yet.</p>
        ) : (
          Object.values(totals.byLanguage).map((lang) => (
            <div key={lang.language} style={{ border: '1px solid #ddd', padding: 10, marginBottom: 6 }}>
              <strong>{lang.language}</strong> — Lifetime: {lang.lifetimeMinutes.toFixed(1)} min
              (Undated: {lang.undatedMinutes.toFixed(1)} min) | Counted: {lang.countedVideos} |
              Pending review: {lang.pendingReviewVideos} | Evidence-only: {lang.evidenceOnlyVideos} |
              Excluded: {lang.excludedVideos}
            </div>
          ))
        )}
      </section>

      <section style={{ marginTop: 20 }}>
        <h2>Import &amp; Preview</h2>
        {lastImport && <p>Last import {lastImport.startedAt} · {lastImport.scope} · {lastImport.outcome}</p>}
        <select value={importSource} onChange={(e) => {
          setImportSource(e.target.value as ImportSourceUi);
          clearImportPreview();
        }}>
          <option value="takeout_history">Google Takeout Watch History JSON</option>
          <option value="youtube_api_likes">YouTube API Likes JSON (1,000-video cap aware)</option>
          <option value="youtube_api_dislikes">YouTube API Dislikes JSON (1,000-video cap aware)</option>
          <option value="public_playlist">Public Playlist JSON</option>
          <option value="extension_history">Extension Scrape JSON</option>
        </select>
        <textarea
          rows={4}
          style={{ width: '100%', marginTop: 6 }}
          value={rawImport}
          onChange={(e) => {
            setRawImport(e.target.value);
            clearImportPreview();
          }}
          placeholder="Paste JSON payload for selected import source..."
        />
        <div style={{ marginTop: 6 }}>
          <button onClick={handlePreviewImport}>Preview Import</button>
          {importPreview && (
            <button style={{ marginLeft: 8 }} onClick={() => runMutation(handleApplyImport)}>
              Apply Import ({importPreview.proposedAdditions.length} new, {importPreview.outcome})
            </button>
          )}
        </div>
        {importPreview && (
          <div style={{ background: '#f8f8f8', padding: 10, marginTop: 8 }}>
            {importPreview.scope} | Outcome: <strong>{importPreview.outcome}</strong> | Additions:{' '}
            {importPreview.proposedAdditions.length} | Matches: {importPreview.matches.length} |
            Conflicts: {importPreview.potentialConflictVideoIds.length} | Problems:{' '}
            {importPreview.problems.length} | Excluded: {importPreview.excludedVideoIds.length}
            {importPreview.problems.length > 0 && (
              <details>
                <summary>Import problems</summary>
                <ul>
                  {importPreview.problems.map((problem, index) => <li key={index}>{problem.message}</li>)}
                </ul>
              </details>
            )}
          </div>
        )}
      </section>

      {pendingReview.length > 0 && (
        <section style={{ marginTop: 20 }}>
          <h2>Conflict Review Queue ({pendingReview.length})</h2>
          <button onClick={() => {
            setBulkPreview(previewBulkConflictResolution(
              state,
              pendingReview.map((item) => item.videoId),
              'earliest_eligible_date',
            ));
          }}>
            Preview Bulk Resolution (Earliest Eligible Date)
          </button>
          {bulkPreview && (
            <div>
              <p>{bulkPreview.affectedCount} can be resolved. {bulkPreview.exceptions.length} will remain in review.</p>
              {bulkPreview.exceptions.map(({ videoId, reason }) => (
                <p key={videoId}>{videoId} · {reason}</p>
              ))}
              <button
                disabled={bulkPreview.affectedCount === 0}
                onClick={() => runMutation(handleConfirmBulkResolution)}
              >
                Confirm Bulk Resolution
              </button>
            </div>
          )}
          {pendingReview.map((item) => (
            <div key={item.videoId} style={{ border: '1px solid #f0ad4e', padding: 8, marginTop: 8 }}>
              <strong>{item.title}</strong>
              <div>
                {item.dateConflict?.candidates.map((c) => (
                  <button
                    key={c.evidenceId}
                    style={{ marginRight: 6 }}
                    onClick={() => runMutation(async () => {
                      const next = assignVideoDate(state, item.videoId, c.day, 'manual');
                      const op = makeOp({
                        type: 'set_video_date_resolution',
                        videoId: item.videoId,
                        resolution: next.videoOverrides[item.videoId]?.dateResolution ?? null,
                        baseHlc: getLatestFieldHlc(ops, 'video', item.videoId, 'dateResolution'),
                      });
                      await persistOps([...ops, op], next);
                    })}
                  >
                    Use {c.day} ({c.eventType}{c.isAssumed ? ', assumed' : ''})
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      <section style={{ marginTop: 20 }}>
        <h2>Library ({library.length})</h2>
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setBulkPreview(null);
          }}
          placeholder="Search title, channel, language, video ID..."
          style={{ width: '100%', marginBottom: 8 }}
        />
        {library.map((item) => (
          <div key={item.videoId} style={{ borderBottom: '1px solid #eee', padding: '8px 0' }}>
            <strong>{item.title}</strong> ({item.status}) — Lang: {item.language ?? 'unknown'}
            {item.languageUncertain ? ' (uncertain)' : ''} | Duration:{' '}
            {item.creditedDurationSeconds !== null ? `${Math.round(item.creditedDurationSeconds / 60)}m` : 'unavailable'}{' '}
            [{item.durationLabel}] | Day: {item.attributedDay ?? 'undated'} [{item.dateLabel}]
            {item.dateUncertain ? ' (uncertain)' : ''}
            <div style={{ marginTop: 4, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <input
                style={{ width: 64 }}
                placeholder="lang"
                value={langEdits[item.videoId] ?? item.language ?? ''}
                onChange={(e) => setLangEdits({ ...langEdits, [item.videoId]: e.target.value })}
              />
              <button
                onClick={() => runMutation(async () => {
                  const lang = (langEdits[item.videoId] ?? '').trim();
                  if (!lang) return;
                  const next = setVideoLanguageOverride(state, item.videoId, lang);
                  const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'language');
                  await persistOps(
                    [...ops, makeOp({ type: 'set_video_language', videoId: item.videoId, language: lang, baseHlc })],
                    next,
                  );
                })}
              >
                Save Lang
              </button>
              <input
                style={{ width: 72 }}
                type="number"
                placeholder="min"
                value={durEdits[item.videoId] ?? (item.creditedDurationSeconds !== null ? String(Math.round(item.creditedDurationSeconds / 60)) : '')}
                onChange={(e) => setDurEdits({ ...durEdits, [item.videoId]: e.target.value })}
              />
              <button
                onClick={() => runMutation(async () => {
                  const input = durEdits[item.videoId]?.trim();
                  if (!input) return;
                  const mins = Number(input);
                  if (!Number.isFinite(mins) || mins < 0) return;
                  const secs = Math.round(mins * 60);
                  const next = setVideoCreditedDuration(state, item.videoId, secs);
                  const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'creditedDurationSeconds');
                  await persistOps(
                    [...ops, makeOp({ type: 'set_video_duration', videoId: item.videoId, durationSeconds: secs, baseHlc })],
                    next,
                  );
                })}
              >
                Save Min
              </button>
              <button
                onClick={() => runMutation(async () => {
                  const excluded = !item.excluded;
                  const next = setVideoExcluded(state, item.videoId, excluded);
                  const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'excluded');
                  await persistOps(
                    [...ops, makeOp({ type: 'set_video_excluded', videoId: item.videoId, excluded, tombstone: true, baseHlc })],
                    next,
                  );
                })}
              >
                {item.excluded ? 'Restore' : 'Exclude'}
              </button>
              <input
                style={{ width: 100, marginLeft: 6 }}
                placeholder="YYYY-MM-DD"
                value={dateEdits[item.videoId] ?? ''}
                onChange={(e) => setDateEdits({ ...dateEdits, [item.videoId]: e.target.value })}
              />
              <button
                onClick={() => runMutation(async () => {
                  const day = (dateEdits[item.videoId] ?? '').trim();
                  if (!day) return;
                  const next = assignVideoDate(state, item.videoId, day, 'manual');
                  const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'dateResolution');
                  await persistOps(
                    [...ops, makeOp({
                      type: 'set_video_date_resolution',
                      videoId: item.videoId,
                      resolution: next.videoOverrides[item.videoId]?.dateResolution ?? null,
                      baseHlc,
                    })],
                    next,
                  );
                  setDateEdits({ ...dateEdits, [item.videoId]: '' });
                })}
              >
                Set Date
              </button>
            </div>
          </div>
        ))}
      </section>

      <section style={{ marginTop: 20 }}>
        <h2>E2EE Relay Sync &amp; Encrypted Backup (Merge Restore)</h2>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <input value={relayUrl} onChange={(e) => setRelayUrl(e.target.value)} placeholder="Relay URL" />
          <button onClick={() => runMutation(handleSyncRelay)}>Sync via E2EE Relay</button>
        </div>
        <input
          type="password"
          value={backupPassphrase}
          onChange={(e) => setBackupPassphrase(e.target.value)}
          placeholder="Backup passphrase (min 6 chars)"
        />
        <button style={{ marginLeft: 8 }} onClick={handleExportBackup}>
          Export Encrypted Backup
        </button>
        <button style={{ marginLeft: 8 }} onClick={() => runMutation(handleRestoreMergeBackup)}>
          Restore &amp; Merge Backup
        </button>
        <textarea
          rows={3}
          style={{ width: '100%', marginTop: 8 }}
          value={backupJson}
          onChange={(e) => setBackupJson(e.target.value)}
          placeholder="Encrypted backup JSON..."
        />
      </section>

      <section style={{ marginTop: 20 }}>
        <h2>Device Pairing and Live Relay Sync</h2>
        <button onClick={() => runMutation(handleDirectSync)}>Sync While Both Devices Are Online</button>
        <p>On the joining device, create a pairing request. Copy it to the device sharing its vault.</p>
        <button onClick={() => runMutation(handleCreatePairingRequest)}>Create Pairing Request</button>
        <textarea
          rows={2}
          style={{ width: '100%' }}
          aria-label="Pairing request JSON"
          value={pairingRequestJson}
          onChange={(e) => setPairingRequestJson(e.target.value)}
          placeholder="Pairing request JSON"
        />
        <p>Create an offer on the sharing device. Copy it to the joining device and check the code.</p>
        <button onClick={() => runMutation(handleCreatePairingOffer)}>Create Pairing Offer</button>
        <button onClick={() => runMutation(handleCheckPairingOffer)}>Check Pairing Code</button>
        <textarea
          rows={2}
          style={{ width: '100%' }}
          aria-label="Pairing offer JSON"
          value={pairingOfferJson}
          onChange={(e) => setPairingOfferJson(e.target.value)}
          placeholder="Pairing offer JSON"
        />
        <p>Compare and confirm the code on both devices. Create the key transfer on the sharing device, then copy and accept it on the joining device.</p>
        <input
          placeholder="Confirm six-digit code"
          aria-label="Confirm six-digit code"
          value={sasConfirmInput}
          onChange={(e) => setSasConfirmInput(e.target.value)}
        />
        <button onClick={() => runMutation(handleCreateKeyTransfer)}>Create Key Transfer</button>
        <button onClick={() => runMutation(handleAcceptKeyTransfer)}>Accept Key Transfer</button>
        <textarea
          rows={2}
          style={{ width: '100%' }}
          aria-label="Encrypted key transfer JSON"
          value={keyTransferJson}
          onChange={(e) => setKeyTransferJson(e.target.value)}
          placeholder="Encrypted key transfer JSON"
        />
      </section>
      </fieldset>
    </main>
  );
}
