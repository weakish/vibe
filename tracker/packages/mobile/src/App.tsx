import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { getRandomValues } from 'expo-crypto';
import {
  advanceClockFromOps,
  applyImportWithOps,
  assignVideoDate,
  checkMetadataInstanceHealth,
  checkPublicMetadataInstancesHealth,
  computeTotals,
  createHttpEncryptedRelayClient,
  createInitialState,
  enrichLibraryMetadata,
  estimateMetadataFetchMs,
  exportEncryptedBackup,
  findVideosNeedingMetadata,
  getLatestFieldHlc,
  getPublicMetadataInstances,
  HlcClock,
  loadTracker,
  materializeOpLog,
  metadataInstanceHealthKey,
  normalizeMetadataProviderConfig,
  parseTakeoutHistoryJson,
  previewImport,
  projectLibrary,
  restoreBackupAndMerge,
  syncWithEncryptedRelay,
  syncWithDirectPeer,
  checkPairingOffer,
  createPairingOffer,
  createPairingRequest,
  createEncryptedKeyTransfer,
  openEncryptedKeyTransfer,
  createWebSocketSignalingTransport,
  undoLastChange,
  type DeviceIdentity,
  type ImportPayload,
  type ImportPreview,
  type MetadataInstanceHealthResult,
  type MetadataProviderConfig,
  type MetadataProviderKind,
  type OpEnvelope,
  type PairingOffer,
  type PairingRequest,
  type EncryptedKeyTransfer,
  type PublicMetadataProviderKind,
  type TrackerState,
  type VaultKeyBundle,
} from '@tracker/core';
import { MobileSqliteSecureStorage } from './storage.ts';

const storage = new MobileSqliteSecureStorage();
const secureRandomBytes = (length: number) => getRandomValues(new Uint8Array(length));
let initialization: ReturnType<typeof loadTracker> | undefined;

export function App() {
  const [ops, setOps] = useState<OpEnvelope[]>([]);
  const [state, setState] = useState<TrackerState>(() => createInitialState('mobile-device'));
  const [identity, setIdentity] = useState<DeviceIdentity | null>(null);
  const [vault, setVault] = useState<VaultKeyBundle | null>(null);
  const [rawJson, setRawJson] = useState('');
  const [pendingPayload, setPendingPayload] = useState<ImportPayload | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [relayUrl, setRelayUrl] = useState('http://127.0.0.1:8787');
  const [metadataEdits, setMetadataDraft] = useState<MetadataProviderConfig | null>(null);
  const [instanceHealth, setInstanceHealth] = useState<Record<string, MetadataInstanceHealthResult>>({});
  const [checkingHealth, setCheckingHealth] = useState<Partial<Record<PublicMetadataProviderKind, string>>>({});
  const [backupJson, setBackupJson] = useState('');
  const [backupPass, setBackupPass] = useState('');
  const [pairingRequestJson, setPairingRequestJson] = useState('');
  const [pairingOfferJson, setPairingOfferJson] = useState('');
  const [keyTransferJson, setKeyTransferJson] = useState('');
  const [sasConfirmInput, setSasConfirmInput] = useState('');
  const [dateEdits, setDateEdits] = useState<Record<string, string>>({});
  const [status, setStatus] = useState('Opening tracker data…');
  const [busy, setBusy] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const busyRef = useRef(false);
  const enrichAbortRef = useRef<AbortController | null>(null);
  const healthChecksInFlight = useRef(new Set<PublicMetadataProviderKind>());
  const clockRef = useRef<HlcClock>(new HlcClock('mobile-device'));

  useEffect(() => {
    let active = true;
    initialization ??= loadTracker(storage, secureRandomBytes).finally(() => { initialization = undefined; });
    void initialization.then(({ identity, vault, ops, clock, state }) => {
      if (active) {
        clockRef.current = clock;
        setIdentity(identity);
        setVault(vault);
        setOps(ops);
        setState(state);
        setStatus('Tracker data is ready.');
      }
    }).catch((error: Error) => {
      if (active) setStatus(`Could not open tracker data: ${error.message}`);
    });
    return () => { active = false; };
  }, []);

  const canEdit = Boolean(identity) && !busy;
  const runMutation = (action: () => Promise<void>) => {
    if (!identity || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void action().catch((error: Error) => setStatus(error.message)).finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };

  const clearImportPreview = () => {
    setPendingPayload(null);
    setImportPreview(null);
  };

  const persistOps = async (nextOps: OpEnvelope[], nextState: TrackerState, nextVault?: VaultKeyBundle) => {
    const stateToSave = nextVault
      ? nextState
      : {
          ...nextState,
          syncStatus: {
            ...nextState.syncStatus,
            pendingChanges: nextState.syncStatus.pendingChanges + Math.max(0, nextOps.length - ops.length),
          },
        };
    await storage.replaceOps(nextOps, stateToSave, nextVault);
    if (nextVault) setVault(nextVault);
    setOps(nextOps);
    setState(stateToSave);
    clearImportPreview();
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
  const library = useMemo(() => projectLibrary(state), [state]);
  const pending = useMemo(() => library.filter((i) => i.status === 'pending_review'), [library]);
  const lastImport = state.importBatches.at(-1);
  const activeMetadataConfig = useMemo(
    () => normalizeMetadataProviderConfig(state.settings.metadataProvider, { defaultYouTubeJsMode: 'direct' }),
    [state.settings.metadataProvider],
  );
  const metadataDraft = metadataEdits ?? activeMetadataConfig;
  const missingMetadataIds = useMemo(() => findVideosNeedingMetadata(state), [state]);

  const handleCheckInstanceHealth = async (provider: PublicMetadataProviderKind, url?: string) => {
    if (healthChecksInFlight.current.has(provider)) return;
    const key = url === undefined ? 'public' : metadataInstanceHealthKey(provider, url);
    healthChecksInFlight.current.add(provider);
    setCheckingHealth((prev) => ({ ...prev, [provider]: key }));
    try {
      const results = url === undefined
        ? await checkPublicMetadataInstancesHealth(provider)
        : [await checkMetadataInstanceHealth(provider, url)];
      setInstanceHealth((prev) => {
        const next = { ...prev };
        for (const result of results) {
          next[metadataInstanceHealthKey(provider, result.url)] = result;
        }
        return next;
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      healthChecksInFlight.current.delete(provider);
      setCheckingHealth((prev) => ({ ...prev, [provider]: undefined }));
    }
  };

  const handleSaveMetadataProvider = async () => {
    const normalized = normalizeMetadataProviderConfig(metadataDraft, { defaultYouTubeJsMode: 'direct' });
    const nextState: TrackerState = {
      ...state,
      settings: { ...state.settings, metadataProvider: normalized },
    };
    const op = makeOp({ type: 'update_settings', patch: { metadataProvider: normalized } });
    await persistOps([...ops, op], nextState);
    setMetadataDraft(null);
    setStatus(`Saved metadata provider: ${normalized.provider}.`);
  };

  const handleEnrichMetadata = async () => {
    const controller = new AbortController();
    enrichAbortRef.current = controller;
    setEnriching(true);
    const baseOps = ops;
    let savedOpCount = 0;
    const estimatedMs = estimateMetadataFetchMs(activeMetadataConfig.provider, missingMetadataIds.length);
    const estMin = estimatedMs >= 60_000 ? `~${Math.round(estimatedMs / 60_000)}m` : estimatedMs > 0 ? `~${Math.round(estimatedMs / 1000)}s` : '';
    setStatus(
      `Fetching metadata (${activeMetadataConfig.provider}): 0/${missingMetadataIds.length}${estMin ? ` (${estMin} paced)` : ''}…`,
    );
    try {
      const res = await enrichLibraryMetadata(state, activeMetadataConfig, {
        makeOp,
        signal: controller.signal,
        onProgress: async (progress) => {
          setStatus(
            `Fetching metadata (${activeMetadataConfig.provider}): ${progress.completed}/${progress.total} (${progress.updatedCount} updated)…`,
          );
          const changedCount = progress.updatedCount + progress.unavailableCount;
          if (changedCount - savedOpCount >= 10) {
            await persistOps([...baseOps, ...progress.ops], progress.state);
            savedOpCount = changedCount;
          }
        },
      });
      if (res.ops.length > savedOpCount) {
        await persistOps([...baseOps, ...res.ops], res.state);
      }
      setStatus(
        `Metadata (${res.provider}):${res.cancelled ? ' cancelled,' : ''} updated ${res.updatedVideoIds.length}, unavailable ${res.unavailableVideoIds.length}${res.remainingCount > 0 ? `, remaining ${res.remainingCount}` : ''}, errors ${res.errors.length}.${res.errors[0] ? ` ${res.errors[0].message}` : ''}`,
      );
    } finally {
      enrichAbortRef.current = null;
      setEnriching(false);
    }
  };

  const handlePreview = () => {
    clearImportPreview();
    const payload = parseTakeoutHistoryJson(rawJson);
    setPendingPayload(payload);
    setImportPreview(previewImport(state, payload));
  };

  const handleApplyImport = async () => {
    if (!pendingPayload) return;
    const imported = applyImportWithOps(state, pendingPayload, makeOp);
    await persistOps([...ops, ...imported.ops], imported.state);
    setRawJson('');
    setStatus(`Imported ${imported.batch.addedCount} records (${imported.batch.outcome})`);
  };

  const handleSync = async () => {
    if (!vault || !identity) return;
    const client = createHttpEncryptedRelayClient(relayUrl, vault);
    const res = await syncWithEncryptedRelay(ops, vault, identity, client, undefined, secureRandomBytes);
    advanceClockFromOps(clockRef.current, res.mergedOps);
    const nextState = materializeOpLog(res.mergedOps, identity.deviceId);
    nextState.syncStatus = {
      ...res.status,
      lastSuccessAt: res.status.lastSuccessAt ?? state.syncStatus.lastSuccessAt,
    };
    nextState.undoStack = state.undoStack;
    await persistOps(res.mergedOps, nextState, res.updatedVault);
    setStatus(res.status.lastError ?? `Synced: +${res.receivedCount} ops`);
  };

  const handleExportBackup = () => {
    if (!vault) return;
    try {
      const backup = exportEncryptedBackup({ vault, ops }, backupPass, undefined, secureRandomBytes);
      setBackupJson(JSON.stringify(backup));
      setStatus(`Exported encrypted backup with ${ops.length} operations.`);
    } catch (error) {
      setStatus((error as Error).message);
    }
  };

  const handleRestoreMerge = async () => {
    if (!identity) return;
    try {
      const restored = restoreBackupAndMerge(
        ops,
        vault,
        identity,
        JSON.parse(backupJson),
        backupPass,
        clockRef.current,
      );
      const nextState = materializeOpLog(restored.mergedOps, identity.deviceId);
      nextState.undoStack = state.undoStack;
      nextState.syncStatus = {
        ...state.syncStatus,
        pendingChanges: restored.mergedOps.length,
      };
      await persistOps(restored.mergedOps, nextState, restored.vault);
      setStatus(
        `Restored & rejoined vault ${restored.vault.vaultId} (${restored.restoredOpCount} backup ops -> ${restored.mergedOps.length} total).`,
      );
    } catch (err) {
      setStatus(`Restore failed: ${(err as Error).message}`);
    }
  };

  const handleCreatePairingRequest = async () => {
    if (!identity) return;
    setPairingRequestJson(JSON.stringify(createPairingRequest(identity), null, 2));
    setStatus('Copy the pairing request to the device sharing its vault.');
  };

  const handleCreatePairingOffer = async () => {
    if (!vault || !identity) return;
    const request = JSON.parse(pairingRequestJson) as PairingRequest;
    const offer = createPairingOffer(identity, request, vault.vaultId);
    setPairingOfferJson(JSON.stringify(offer, null, 2));
    setStatus(`Copy the offer to the joining device and compare code ${offer.comparisonCode}.`);
  };

  const handleCheckPairingOffer = async () => {
    if (!identity) return;
    const offer = JSON.parse(pairingOfferJson) as PairingOffer;
    const code = checkPairingOffer(offer, createPairingRequest(identity));
    setStatus(`Confirm that the sharing device displays code ${code}.`);
  };

  const handleCreateKeyTransfer = async () => {
    if (!vault || !identity) return;
    const request = JSON.parse(pairingRequestJson) as PairingRequest;
    const { transfer, updatedVault } = createEncryptedKeyTransfer(
      identity,
      request,
      sasConfirmInput,
      vault,
      secureRandomBytes,
    );
    await persistOps(ops, state, updatedVault);
    setKeyTransferJson(JSON.stringify(transfer, null, 2));
    setStatus('Copy the encrypted key transfer to the joining device.');
  };

  const handleAcceptKeyTransfer = async () => {
    if (!identity) return;
    const offer = JSON.parse(pairingOfferJson) as PairingOffer;
    const transfer = JSON.parse(keyTransferJson) as EncryptedKeyTransfer;
    const newVault = openEncryptedKeyTransfer(identity, offer, sasConfirmInput, transfer);
    await persistOps(ops, state, newVault);
    setStatus(`Paired with vault ${newVault.vaultId}.`);
  };

  const handleDirectSync = async () => {
    if (!vault || !identity) return;
    const transport = createWebSocketSignalingTransport(relayUrl, vault, identity, { random: secureRandomBytes });
    const res = await syncWithDirectPeer(ops, vault, identity, transport, undefined, secureRandomBytes);
    advanceClockFromOps(clockRef.current, res.mergedOps);
    const nextState = materializeOpLog(res.mergedOps, identity.deviceId);
    nextState.syncStatus = {
      ...res.status,
      lastSuccessAt: res.status.lastSuccessAt ?? state.syncStatus.lastSuccessAt,
    };
    nextState.undoStack = state.undoStack;
    await persistOps(res.mergedOps, nextState, res.updatedVault);
    setStatus(
      res.status.lastError ?? `Direct synced with peer: sent ${res.sentCount}, received ${res.receivedCount}.`,
    );
  };

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>Language Time Tracker</Text>
        <Text style={styles.subtitle}>
          Time zone: {state.settings.timeZone} | Sync: {state.syncStatus.mode} | Ops: {ops.length}
        </Text>
        <Text style={styles.subtitle}>
          Pending changes: {state.syncStatus.pendingChanges} · Last sync attempt: {state.syncStatus.lastAttemptAt ?? 'Never'} · Last successful sync: {state.syncStatus.lastSuccessAt ?? 'Never'}
        </Text>
        {state.syncStatus.lastError && state.syncStatus.lastError !== status && <Text>{state.syncStatus.lastError}</Text>}
        <Text style={styles.status}>{status}</Text>

        <Button
          title={`Undo (${state.undoStack.length})`}
          disabled={!canEdit || state.undoStack.length === 0}
          onPress={() => runMutation(async () => {
            const res = undoLastChange(state, clockRef.current, ops);
            if (!res.undoneLabel) return;
            await persistOps([...ops, ...res.compensatingOps], res.state);
            setStatus(`Undid: ${res.undoneLabel}`);
          })}
        />

        <View style={styles.section}>
          <Text style={styles.heading}>Totals by Language</Text>
          {Object.values(totals.byLanguage).length === 0 ? (
            <Text>No videos tracked yet.</Text>
          ) : (
            Object.values(totals.byLanguage).map((lang) => (
              <Text key={lang.language} style={styles.card}>
                {lang.language}: {lang.lifetimeMinutes.toFixed(1)} min (undated:{' '}
                {lang.undatedMinutes.toFixed(1)} min) | counted: {lang.countedVideos} | pending:{' '}
                {lang.pendingReviewVideos}
              </Text>
            ))
          )}
        </View>

        {pending.length > 0 && (
          <View style={styles.section}>
            <Text style={styles.heading}>Pending Date Review ({pending.length})</Text>
            {pending.map((item) => (
              <View key={item.videoId} style={styles.card}>
                <Text style={styles.bold}>{item.title}</Text>
                {item.dateConflict?.candidates.map((c) => (
                  <Button
                    key={c.evidenceId}
                    title={`Use ${c.day} (${c.eventType})`}
                    disabled={!canEdit}
                    onPress={() => runMutation(async () => {
                      const next = assignVideoDate(state, item.videoId, c.day, 'manual');
                      const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'dateResolution');
                      const op = makeOp({
                        type: 'set_video_date_resolution',
                        videoId: item.videoId,
                        resolution: next.videoOverrides[item.videoId]?.dateResolution ?? null,
                        baseHlc,
                      });
                      await persistOps([...ops, op], next);
                    })}
                  />
                ))}
              </View>
            ))}
          </View>
        )}

        <View style={styles.section}>
          <Text style={styles.heading}>Library &amp; Date Corrections</Text>
          {projectLibrary(state).slice(0, 10).map((item) => (
            <View key={item.videoId} style={styles.card}>
              <Text style={styles.bold}>{item.title} ({item.language ?? 'uncertain'})</Text>
              <Text>Day: {item.attributedDay ?? 'undated'}{item.dateUncertain ? ' (uncertain)' : ''} | {item.durationLabel}</Text>
              <TextInput
                style={styles.inputSmall}
                value={dateEdits[item.videoId] ?? ''}
                onChangeText={(val) => setDateEdits({ ...dateEdits, [item.videoId]: val })}
                placeholder="Assign YYYY-MM-DD"
              />
              <Button
                title="Assign Date"
                disabled={!canEdit}
                onPress={() => runMutation(async () => {
                  const day = (dateEdits[item.videoId] ?? '').trim();
                  if (!day) return;
                  const next = assignVideoDate(state, item.videoId, day, 'manual');
                  const baseHlc = getLatestFieldHlc(ops, 'video', item.videoId, 'dateResolution');
                  const op = makeOp({
                    type: 'set_video_date_resolution',
                    videoId: item.videoId,
                    resolution: next.videoOverrides[item.videoId]?.dateResolution ?? null,
                    baseHlc,
                  });
                  await persistOps([...ops, op], next);
                  setDateEdits({ ...dateEdits, [item.videoId]: '' });
                })}
              />
            </View>
          ))}
        </View>

        <View style={styles.section}>
          <Text style={styles.heading}>Import &amp; Preview Takeout JSON</Text>
          {lastImport && <Text>Last import {lastImport.startedAt} · {lastImport.outcome}</Text>}
          <TextInput
            multiline
            style={styles.input}
            value={rawJson}
            editable={canEdit}
            onChangeText={(value) => {
              setRawJson(value);
              clearImportPreview();
            }}
            placeholder="Paste watch-history.json..."
          />
          <Button title="Preview Import" disabled={!canEdit} onPress={handlePreview} />
          {importPreview && (
            <View style={styles.card}>
              <Text>
                Preview ({importPreview.outcome}): +{importPreview.proposedAdditions.length} new,{' '}
                {importPreview.matches.length} matched, {importPreview.potentialConflictVideoIds.length} conflicts,{' '}
                {importPreview.excludedVideoIds.length} excluded, {importPreview.problems.length} problems
              </Text>
              {importPreview.problems.map((problem, index) => <Text key={index}>{problem.message}</Text>)}
              <Button title="Apply Import" disabled={!canEdit} onPress={() => runMutation(handleApplyImport)} />
            </View>
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.heading}>Video Metadata Provider</Text>
          <Text>Active: {activeMetadataConfig.provider} · Missing metadata: {missingMetadataIds.length}</Text>
          <Text>Fetching metadata sends video IDs to the saved provider or proxy.</Text>
          {(['none', 'youtube_api', 'piped', 'invidious', 'youtube_js'] as MetadataProviderKind[]).map((kind) => (
            <Button
              key={kind}
              title={metadataDraft.provider === kind ? `[Selected] ${kind}` : `Select ${kind}`}
              disabled={!canEdit}
              onPress={() => setMetadataDraft({ ...metadataDraft, provider: kind })}
            />
          ))}
          {metadataDraft.provider === 'youtube_api' && (
            <>
              <Button
                title={`Mode: ${metadataDraft.youtubeApi.mode} (tap to switch)`}
                disabled={!canEdit}
                onPress={() =>
                  setMetadataDraft({
                    ...metadataDraft,
                    youtubeApi: {
                      ...metadataDraft.youtubeApi,
                      mode: metadataDraft.youtubeApi.mode === 'proxy' ? 'api_key' : 'proxy',
                    },
                  })
                }
              />
              {metadataDraft.youtubeApi.mode === 'proxy' ? (
                <TextInput
                  style={styles.inputSmall}
                  editable={canEdit}
                  value={metadataDraft.youtubeApi.proxyUrl ?? ''}
                  onChangeText={(proxyUrl) =>
                    setMetadataDraft({
                      ...metadataDraft,
                      youtubeApi: { ...metadataDraft.youtubeApi, proxyUrl },
                    })
                  }
                  placeholder="Proxy URL (e.g. http://127.0.0.1:8787)"
                />
              ) : (
                <TextInput
                  style={styles.inputSmall}
                  editable={canEdit}
                  secureTextEntry
                  value={metadataDraft.youtubeApi.apiKey ?? ''}
                  onChangeText={(apiKey) =>
                    setMetadataDraft({
                      ...metadataDraft,
                      youtubeApi: { ...metadataDraft.youtubeApi, apiKey },
                    })
                  }
                  placeholder="YouTube Data API key"
                />
              )}
            </>
          )}
          {(metadataDraft.provider === 'piped' || metadataDraft.provider === 'invidious') && (() => {
            const provider = metadataDraft.provider;
            const currentUrl = metadataDraft[provider].instanceUrl;
            const setInstanceUrl = (instanceUrl: string) => {
              setMetadataDraft({ ...metadataDraft, [provider]: { instanceUrl } });
            };
            const currentKey = metadataInstanceHealthKey(provider, currentUrl);
            const currentHealth = instanceHealth[currentKey];
            const checking = checkingHealth[provider];
            const checkingCurrent = checking === currentKey;
            const checkingList = checking === 'public';
            const publicInstances = getPublicMetadataInstances(provider);

            return (
              <View style={styles.card}>
                <TextInput
                  style={styles.inputSmall}
                  editable={canEdit}
                  value={currentUrl}
                  onChangeText={setInstanceUrl}
                  placeholder={provider === 'piped' ? 'Piped instance URL' : 'Invidious instance URL'}
                />
                <Button
                  title={checkingCurrent ? 'Checking URL…' : 'Test Current URL'}
                  disabled={!canEdit || Boolean(checking) || !currentUrl.trim()}
                  onPress={() => void handleCheckInstanceHealth(provider, currentUrl)}
                />
                {currentHealth && (
                  <Text>
                    Status:{' '}
                    {currentHealth.status === 'working'
                      ? `Working (${currentHealth.latencyMs}ms)`
                      : `Not working${currentHealth.error ? ` (${currentHealth.error})` : ''}`}
                  </Text>
                )}
                <Button
                  title={checkingList ? 'Checking Public Instances…' : 'Check Public Instances'}
                  disabled={!canEdit || Boolean(checking)}
                  onPress={() => void handleCheckInstanceHealth(provider)}
                />
                {publicInstances.map((instance) => {
                  const key = metadataInstanceHealthKey(provider, instance.url);
                  const health = instanceHealth[key];
                  const isSelected = currentKey === key;
                  const statusLabel = checkingList
                    ? 'Checking…'
                    : health
                      ? health.status === 'working'
                        ? `Working (${health.latencyMs}ms)`
                        : `Not working${health.error ? `: ${health.error}` : ''}`
                      : 'Unchecked';
                  return (
                    <View key={instance.url} style={styles.card}>
                      <Text style={styles.bold}>
                        {instance.name}{instance.region ? ` · ${instance.region}` : ''}
                      </Text>
                      <Text>{instance.url}</Text>
                      <Text>{statusLabel}</Text>
                      <Button
                        title={isSelected ? '[Selected]' : 'Use'}
                        disabled={!canEdit || isSelected}
                        onPress={() => setInstanceUrl(instance.url)}
                      />
                    </View>
                  );
                })}
              </View>
            );
          })()}
          {metadataDraft.provider === 'youtube_js' && (
            <>
              <Button
                title={`Mode: ${metadataDraft.youtubeJs.mode} (tap to switch)`}
                disabled={!canEdit}
                onPress={() =>
                  setMetadataDraft({
                    ...metadataDraft,
                    youtubeJs: {
                      ...metadataDraft.youtubeJs,
                      mode: metadataDraft.youtubeJs.mode === 'direct' ? 'proxy' : 'direct',
                    },
                  })
                }
              />
              {metadataDraft.youtubeJs.mode === 'proxy' && (
                <TextInput
                  style={styles.inputSmall}
                  editable={canEdit}
                  value={metadataDraft.youtubeJs.proxyUrl ?? ''}
                  onChangeText={(proxyUrl) =>
                    setMetadataDraft({
                      ...metadataDraft,
                      youtubeJs: { ...metadataDraft.youtubeJs, proxyUrl },
                    })
                  }
                  placeholder="Proxy URL (e.g. http://127.0.0.1:8787)"
                />
              )}
            </>
          )}
          <Button
            title="Save Metadata Provider"
            disabled={!canEdit}
            onPress={() => runMutation(handleSaveMetadataProvider)}
          />
          <Button
            title={`Fetch Missing Metadata (${missingMetadataIds.length})`}
            disabled={!canEdit || activeMetadataConfig.provider === 'none' || missingMetadataIds.length === 0}
            onPress={() => runMutation(handleEnrichMetadata)}
          />
          {enriching && (
            <Button
              title="Cancel Metadata Fetch"
              onPress={() => enrichAbortRef.current?.abort()}
            />
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.heading}>E2EE Relay Sync &amp; Merge Restore</Text>
          <TextInput style={styles.inputSmall} editable={canEdit} value={relayUrl} onChangeText={setRelayUrl} />
          <Button title="Sync via E2EE Relay" disabled={!canEdit} onPress={() => runMutation(handleSync)} />
          <TextInput
            style={styles.inputSmall}
            value={backupPass}
            editable={canEdit}
            onChangeText={setBackupPass}
            secureTextEntry
            placeholder="Backup passphrase"
          />
          <TextInput
            multiline
            style={styles.input}
            value={backupJson}
            editable={canEdit}
            onChangeText={setBackupJson}
            placeholder="Paste encrypted backup JSON to merge..."
          />
          <Button title="Export Encrypted Backup" disabled={!canEdit} onPress={handleExportBackup} />
          <Button title="Restore & Merge Backup" disabled={!canEdit} onPress={() => runMutation(handleRestoreMerge)} />
        </View>

        <View style={styles.section}>
          <Text style={styles.heading}>Device Pairing and Live Relay Sync</Text>
          <Button title="Sync While Both Devices Are Online" disabled={!canEdit} onPress={() => runMutation(handleDirectSync)} />
          <Text>On the joining device, create a pairing request. Copy it to the device sharing its vault.</Text>
          <Button title="Create Pairing Request" disabled={!canEdit} onPress={() => runMutation(handleCreatePairingRequest)} />
          <TextInput
            multiline
            style={styles.input}
            editable={canEdit}
            value={pairingRequestJson}
            onChangeText={setPairingRequestJson}
            placeholder="Pairing request JSON"
          />
          <Text>Create an offer on the sharing device. Copy it to the joining device and check the code.</Text>
          <Button title="Create Pairing Offer" disabled={!canEdit} onPress={() => runMutation(handleCreatePairingOffer)} />
          <Button title="Check Pairing Code" disabled={!canEdit} onPress={() => runMutation(handleCheckPairingOffer)} />
          <TextInput
            multiline
            style={styles.input}
            editable={canEdit}
            value={pairingOfferJson}
            onChangeText={setPairingOfferJson}
            placeholder="Pairing offer JSON"
          />
          <Text>Compare and confirm the code on both devices. Create the key transfer on the sharing device, then copy and accept it on the joining device.</Text>
          <TextInput
            style={styles.inputSmall}
            editable={canEdit}
            value={sasConfirmInput}
            onChangeText={setSasConfirmInput}
            placeholder="Confirm six-digit code"
          />
          <Button title="Create Key Transfer" disabled={!canEdit} onPress={() => runMutation(handleCreateKeyTransfer)} />
          <Button title="Accept Key Transfer" disabled={!canEdit} onPress={() => runMutation(handleAcceptKeyTransfer)} />
          <TextInput
            multiline
            style={styles.input}
            editable={canEdit}
            value={keyTransferJson}
            onChangeText={setKeyTransferJson}
            placeholder="Encrypted key transfer JSON"
          />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fff' },
  container: { padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: '700' },
  subtitle: { color: '#555' },
  status: { backgroundColor: '#eef', padding: 8 },
  section: { marginTop: 12, gap: 8 },
  heading: { fontSize: 16, fontWeight: '600' },
  card: { borderWidth: 1, borderColor: '#ddd', padding: 8, borderRadius: 6, gap: 6 },
  bold: { fontWeight: '600' },
  input: { borderWidth: 1, borderColor: '#ccc', padding: 8, minHeight: 70 },
  inputSmall: { borderWidth: 1, borderColor: '#ccc', padding: 8 },
});
