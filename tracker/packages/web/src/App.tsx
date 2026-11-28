import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  advanceClockFromOps,
  applyBulkConflictResolution,
  applyChannelLanguageChange,
  applyImportWithOps,
  applyQualificationChange,
  applyTakeoutSubscriptions,
  applyTakeoutSubscriptionsWithOps,
  applyTimeZoneChange,
  assignVideoDate,
  buildTakeoutHistoryFilter,
  checkMetadataInstanceHealth,
  checkPublicMetadataInstancesHealth,
  computeTotals,
  createHttpEncryptedRelayClient,
  createInitialState,
  DEFAULT_QUALIFICATION_RULE,
  enrichLibraryMetadata,
  estimateMetadataFetchMs,
  exportEncryptedBackup,
  extractYouTubeChannelId,
  findVideosNeedingMetadata,
  formatQualificationRule,
  getLatestFieldHlc,
  getPublicMetadataInstances,
  HlcClock,
  materializeOpLog,
  metadataInstanceHealthKey,
  normalizeMetadataProviderConfig,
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
  type ChannelLanguageChangePreview,
  type ChannelLanguageImpact,
  type DeviceIdentity,
  type ExtensionScrapedVideo,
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
  type PublicPlaylistItem,
  type QualificationRule,
  type RuleChangePreview,
  type TakeoutSubscriptionsPayload,
  type TakeoutSubscriptionsPreview,
  type TimeZoneChangePreview,
  type TotalsReport,
  type TrackerState,
  type VaultKeyBundle,
  type YouTubeApiVideoItem,
} from '@tracker/core';
import { IndexedDbStorage, StaleTrackerError } from './storage.ts';
import { TrackerGuide } from './Guide.tsx';
import { VideoPreview } from './VideoPreview.tsx';
import './tracker.css';

const SKIP_WATCH_WARNING_KEY = 'tracker:skip-youtube-watch-warning';

function loadSkipWatchWarning(): boolean {
  try {
    return window.localStorage.getItem(SKIP_WATCH_WARNING_KEY) === '1';
  } catch {
    return false;
  }
}

const storage = new IndexedDbStorage();
type LoadedTracker = Awaited<ReturnType<IndexedDbStorage['load']>>;

type ImportSourceUi =
  | 'takeout_history'
  | 'takeout_playlist'
  | 'takeout_likes'
  | 'takeout_subscriptions'
  | 'youtube_api_likes'
  | 'youtube_api_dislikes'
  | 'public_playlist'
  | 'extension_history';

function isCsvImportSource(source: ImportSourceUi): boolean {
  return source === 'takeout_playlist' || source === 'takeout_likes' || source === 'takeout_subscriptions';
}

function ChannelTotalsPreview({ totalsBefore, totalsAfter, affectedLanguages }: {
  totalsBefore: TotalsReport;
  totalsAfter: TotalsReport;
  affectedLanguages: string[];
}) {
  const before = totalsBefore.byLanguage;
  const after = totalsAfter.byLanguage;
  const changes = [...new Set([...affectedLanguages, ...Object.keys(before), ...Object.keys(after)])]
    .sort()
    .map((language) => ({
      language,
      previousMinutes: before[language]?.lifetimeMinutes ?? 0,
      nextMinutes: after[language]?.lifetimeMinutes ?? 0,
    }))
    .filter(({ language, previousMinutes, nextMinutes }) =>
      affectedLanguages.includes(language) || previousMinutes !== nextMinutes,
    );

  return (
    <ul>
      {changes.map(({ language, previousMinutes, nextMinutes }) => (
        <li key={language}>
          {language === 'unassigned' ? 'Unassigned language' : language}
          {' · '}{previousMinutes.toFixed(1)} → {nextMinutes.toFixed(1)} credited minutes
        </li>
      ))}
    </ul>
  );
}

const views = {
  overview: 'Overview',
  progress: 'Progress',
  library: 'Library',
  import: 'Import',
  settings: 'Settings',
  guide: 'Guide',
} as const;

function currentView(): keyof typeof views {
  const hash = window.location.hash.slice(1);
  return Object.hasOwn(views, hash) ? hash as keyof typeof views : 'overview';
}

const PREVIEW_PROBLEM_LIMIT = 100;
const LIBRARY_PAGE_SIZE = 100;
const REVIEW_PAGE_SIZE = 50;
const CHANNELS_PAGE_SIZE = 100;
const SUBS_PREVIEW_PAGE_SIZE = 50;

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDurationEstimate(ms: number): string {
  if (ms < 60_000) return `~${Math.max(1, Math.round(ms / 1000))}s`;
  const totalMinutes = Math.round(ms / 60_000);
  if (totalMinutes < 60) return `~${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `~${hours}h ${minutes}m` : `~${hours}h`;
}

function summarizeProblemCounts(problems: ImportPreview['problems']): Array<{ code: string; count: number }> {
  const counts = new Map<string, number>();
  for (const problem of problems) {
    counts.set(problem.code, (counts.get(problem.code) ?? 0) + 1);
  }
  return [...counts.entries()].map(([code, count]) => ({ code, count }));
}

const QUALIFICATION_PRESETS = [
  { label: 'Default', expression: formatQualificationRule(DEFAULT_QUALIFICATION_RULE) },
  { label: 'Watched + Liked', expression: 'watched AND liked' },
  { label: 'Watched unless disliked', expression: 'watched AND NOT disliked' },
  { label: '(Watched + Liked) or Playlist', expression: '(watched AND liked) OR playlist' },
];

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
  const [view, setView] = useState(currentView);
  const [ops, setOps] = useState<OpEnvelope[]>([]);
  const [state, setState] = useState<TrackerState>(() => createInitialState('web-device'));
  const [identity, setIdentity] = useState<DeviceIdentity | null>(null);
  const [vault, setVault] = useState<VaultKeyBundle | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [enriching, setEnriching] = useState(false);

  const [search, setSearch] = useState('');
  const [skipWatchWarning, setSkipWatchWarning] = useState(loadSkipWatchWarning);
  const [libraryLimit, setLibraryLimit] = useState(LIBRARY_PAGE_SIZE);
  const [reviewLimit, setReviewLimit] = useState(REVIEW_PAGE_SIZE);
  const [channelsLimit, setChannelsLimit] = useState(CHANNELS_PAGE_SIZE);
  const [importSource, setImportSource] = useState<ImportSourceUi>('takeout_history');
  const [rawImport, setRawImport] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewingImport, setPreviewingImport] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<ImportPayload | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [pendingSubsPayload, setPendingSubsPayload] = useState<TakeoutSubscriptionsPayload | null>(null);
  const [subsPreview, setSubsPreview] = useState<TakeoutSubscriptionsPreview | null>(null);
  const [subsSearch, setSubsSearch] = useState('');
  const [subsOnlySelected, setSubsOnlySelected] = useState(false);
  const [subsSelected, setSubsSelected] = useState(new Set<string>());
  const [subsLanguages, setSubsLanguages] = useState(new Map<string, string>());
  const [subsBulkLang, setSubsBulkLang] = useState('');
  const [subsLimit, setSubsLimit] = useState(SUBS_PREVIEW_PAGE_SIZE);
  const [subsApplyToExisting, setSubsApplyToExisting] = useState(true);
  const [subsReview, setSubsReview] = useState<{
    addedCount: number;
    updatedCount: number;
    impact: ChannelLanguageImpact | null;
    affectedLanguages: string[];
  } | null>(null);

  const [tzDraft, setTzDraft] = useState('UTC');
  const [tzPreview, setTzPreview] = useState<TimeZoneChangePreview | null>(null);
  const [metadataEdits, setMetadataDraft] = useState<MetadataProviderConfig | null>(null);
  const [instanceHealth, setInstanceHealth] = useState<Record<string, MetadataInstanceHealthResult>>({});
  const [checkingHealth, setCheckingHealth] = useState<Partial<Record<PublicMetadataProviderKind, string>>>({});
  const [ruleInput, setRuleInput] = useState<string | null>(null);
  const [ruleError, setRuleError] = useState('');
  const [ruleDraft, setRuleDraft] = useState<QualificationRule | null>(null);
  const [rulePreview, setRulePreview] = useState<RuleChangePreview | null>(null);
  const [bulkPreview, setBulkPreview] = useState<BulkResolutionPreview | null>(null);
  const [channelLangEdits, setChannelLangEdits] = useState<Record<string, string>>({});
  const [channelPreview, setChannelPreview] = useState<ChannelLanguageChangePreview | null>(null);
  const [newChannelInput, setNewChannelInput] = useState('');
  const [newChannelTitle, setNewChannelTitle] = useState('');
  const [newChannelLang, setNewChannelLang] = useState('');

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
  const enrichAbortRef = useRef<AbortController | null>(null);
  const healthChecksInFlight = useRef(new Set<PublicMetadataProviderKind>());
  const viewContainer = useRef<HTMLDivElement>(null);
  const prevView = useRef(view);

  useEffect(() => {
    const navigate = () => setView(currentView());
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, []);

  useEffect(() => {
    document.title = `${views[view]} | Tracker`;
    if (prevView.current !== view) {
      prevView.current = view;
      viewContainer.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }, [view]);

  const showLoadedTracker = ({ identity, vault, ops, clock, state, revision }: LoadedTracker) => {
    clockRef.current = clock;
    revisionRef.current = revision;
    setIdentity(identity);
    setVault(vault);
    setOps(ops);
    setState(state);
    setTzDraft(state.settings.timeZone);
    setMetadataDraft(null);
    setLoaded(true);
  };

  useEffect(() => {
    let active = true;
    void storage.load().then((tracker) => {
      if (active) showLoadedTracker(tracker);
    }).catch((error: Error) => {
      if (active) {
        setLoadFailed(true);
        setStatusMsg(`Could not open tracker data: ${error.message}`);
      }
    });
    return () => { active = false; };
  }, []);

  const runWorkspaceAction = (action: () => Promise<void>) => {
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
    setPendingSubsPayload(null);
    setSubsPreview(null);
    setSubsSearch('');
    setSubsOnlySelected(false);
    setSubsSelected(new Set());
    setSubsLanguages(new Map());
    setSubsBulkLang('');
    setSubsLimit(SUBS_PREVIEW_PAGE_SIZE);
    setSubsApplyToExisting(true);
    setSubsReview(null);
  };

  const clearEditPreviews = () => {
    clearImportPreview();
    setTzPreview(null);
    setRuleInput(null);
    setRuleError('');
    setRulePreview(null);
    setRuleDraft(null);
    setBulkPreview(null);
    setChannelPreview(null);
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
    setChannelLangEdits({});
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

  const totals = useMemo(() => (view === 'progress' ? computeTotals(state) : null), [state, view]);
  const library = useMemo(() => (view === 'library' ? searchLibrary(state, { search }) : []), [state, search, view]);
  const pendingReview = useMemo(
    () => library.filter((item) => item.status === 'pending_review'),
    [library],
  );
  const sortedChannels = useMemo(
    () =>
      view === 'settings'
        ? Object.values(state.channels).sort((a, b) =>
            (a.channelTitle ?? a.channelId).localeCompare(b.channelTitle ?? b.channelId),
          )
        : [],
    [state.channels, view],
  );
  const takeoutHistoryFilter = useMemo(() => buildTakeoutHistoryFilter(state), [state]);
  const hasWatchHistoryScope =
    takeoutHistoryFilter.channelIds.size > 0 || takeoutHistoryFilter.videoIds.size > 0;
  const activeMetadataConfig = useMemo(
    () => normalizeMetadataProviderConfig(state.settings.metadataProvider, { defaultYouTubeJsMode: 'proxy' }),
    [state.settings.metadataProvider],
  );
  const metadataDraft = metadataEdits ?? activeMetadataConfig;
  const videosNeedingMetadata = useMemo(
    () => (view === 'library' || view === 'settings' ? findVideosNeedingMetadata(state) : []),
    [state, view],
  );
  const lastImport = state.importBatches.at(-1);
  const savedRuleText = useMemo(
    () => formatQualificationRule(state.settings.qualificationRule),
    [state.settings.qualificationRule],
  );
  const activeRuleInput = ruleInput ?? savedRuleText;
  const hasRuleChanges = ruleInput !== null && ruleInput.trim() !== savedRuleText;

  const handleSkipWatchWarningChange = (skip: boolean) => {
    setSkipWatchWarning(skip);
    try {
      if (skip) window.localStorage.setItem(SKIP_WATCH_WARNING_KEY, '1');
      else window.localStorage.removeItem(SKIP_WATCH_WARNING_KEY);
    } catch {
      // Ignore storage failures (e.g. private mode).
    }
  };

  const handleSelectImportFile = (file: File) => {
    setSelectedFile(file);
    setRawImport('');
    clearImportPreview();
    setStatusMsg('');
  };

  const handlePreviewImport = async () => {
    if (importSource === 'takeout_history' && (!selectedFile || !hasWatchHistoryScope)) return;
    setPreviewingImport(true);
    clearImportPreview();
    setStatusMsg('');
    let readingFile = selectedFile !== null;
    try {
      // Give the browser a chance to render the progress indicator before parsing.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const importText = selectedFile ? await selectedFile.text() : rawImport;
      readingFile = false;
      if (importSource === 'takeout_subscriptions') {
        const payload = parseTakeoutSubscriptionsCsv(importText, selectedFile?.name || undefined);
        setSubsPreview(previewTakeoutSubscriptions(state, payload));
        setPendingSubsPayload(payload);
        return;
      }
      let payload: ImportPayload;
      if (importSource === 'takeout_history') {
        payload = parseTakeoutHistoryJson(
          importText,
          selectedFile?.name || undefined,
          takeoutHistoryFilter,
        );
      } else if (importSource === 'takeout_playlist' || importSource === 'takeout_likes') {
        payload = parseTakeoutPlaylistCsv(importText, {
          kind: importSource === 'takeout_likes' ? 'likes' : 'playlist',
          scope: selectedFile?.name || undefined,
        });
      } else if (importSource === 'youtube_api_likes' || importSource === 'youtube_api_dislikes') {
        const { parsed, items } = parseItemsEnvelope(importText, 'id', 'Ratings');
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
        const { parsed, items } = parseItemsEnvelope(importText, 'videoId', 'Public playlist');
        const playlistId = typeof parsed?.playlistId === 'string' && parsed.playlistId.trim()
          ? parsed.playlistId.trim()
          : 'PL_USER';
        payload = parsePublicPlaylist(playlistId, items as PublicPlaylistItem[]);
      } else {
        const { items } = parseItemsEnvelope(importText, 'videoId', 'Extension scrape');
        payload = parseExtensionScrape('history', items as ExtensionScrapedVideo[]);
      }
      const preview = previewImport(state, payload);
      setPendingPayload(payload);
      setImportPreview(preview);
    } catch (err) {
      const context = readingFile ? 'Could not read the import file' : 'Parse error';
      setStatusMsg(`${context}: ${(err as Error).message}`);
    } finally {
      setPreviewingImport(false);
    }
  };

  const handleApplyImport = async () => {
    if (!pendingPayload) return;
    const imported = applyImportWithOps(state, pendingPayload, makeOp);
    await persistOps([...ops, ...imported.ops], imported.state);
    setRawImport('');
    setSelectedFile(null);
    setStatusMsg(`Imported ${imported.batch.addedCount} evidence records (${imported.batch.outcome}).`);
  };

  const filteredSubsChannels = useMemo(() => {
    if (!pendingSubsPayload) return [];
    const needle = subsSearch.trim().toLowerCase();
    return [...pendingSubsPayload.channels]
      .filter((ch) => {
        if (subsOnlySelected && !subsSelected.has(ch.channelId)) return false;
        if (!needle) return true;
        const hay = `${ch.channelTitle ?? ''} ${ch.channelId}`.toLowerCase();
        return hay.includes(needle);
      })
      .sort((a, b) => (a.channelTitle ?? a.channelId).localeCompare(b.channelTitle ?? b.channelId));
  }, [pendingSubsPayload, subsSearch, subsOnlySelected, subsSelected]);

  const handleAssignBulkSubsLanguage = () => {
    const lang = subsBulkLang.trim();
    if (!lang || subsSelected.size === 0) return;
    setSubsLanguages((prev) => {
      const next = new Map(prev);
      for (const channelId of subsSelected) next.set(channelId, lang);
      return next;
    });
    setSubsReview(null);
  };

  const subscriptionOptions = () => ({
    selections: [...subsSelected].map((channelId) => ({
      channelId,
      language: subsLanguages.get(channelId),
    })),
    applyLanguageToExisting: subsApplyToExisting,
  });

  const handleReviewSubscriptions = () => {
    if (!pendingSubsPayload) return;
    const result = applyTakeoutSubscriptions(state, pendingSubsPayload, subscriptionOptions());
    if (result.changedChannels.length === 0) {
      setStatusMsg('No changes to apply for the selected channels.');
      return;
    }
    const changedLanguageChannels = result.changedChannels.filter(
      (channel) => channel.language && channel.language !== state.channels[channel.channelId]?.language,
    );
    setSubsReview({
      addedCount: result.addedCount,
      updatedCount: result.updatedCount,
      impact: changedLanguageChannels.length > 0
        ? previewChannelLanguageImpact(state, result.state, new Set(changedLanguageChannels.map(({ channelId }) => channelId)))
        : null,
      affectedLanguages: changedLanguageChannels.flatMap(
        ({ channelId, language }) => [state.channels[channelId]?.language || 'unassigned', language],
      ),
    });
    setStatusMsg('');
  };

  const handleApplySubscriptions = async () => {
    if (!pendingSubsPayload || !subsReview) return;
    const res = applyTakeoutSubscriptionsWithOps(state, pendingSubsPayload, makeOp, {
      ...subscriptionOptions(),
      existingOps: ops,
    });
    await persistOps([...ops, ...res.ops], res.state);
    setRawImport('');
    setSelectedFile(null);
    const unlabeled = res.changedChannels.filter((ch) => !ch.language.trim()).length;
    setStatusMsg(
      `Imported ${res.addedCount} new channel(s)${res.updatedCount ? `, updated ${res.updatedCount} channel(s)` : ''}.${unlabeled > 0 ? ` ${unlabeled} still need a language in Settings.` : ''}`,
    );
  };

  const saveChannelLanguage = async (
    channelId: string,
    language: string,
    applyToExisting: boolean,
    channelTitle?: string,
  ) => {
    const nextState = applyChannelLanguageChange(state, channelId, language, applyToExisting, channelTitle);
    const updatedChannel = nextState.channels[channelId]!;
    const op = makeOp({
      type: 'set_channel_language',
      channel: { ...updatedChannel, channelTitle },
      applyToExisting,
      baseHlc: getLatestFieldHlc(ops, 'channel', channelId, 'language'),
    });
    await persistOps([...ops, op], nextState);
    return updatedChannel;
  };

  const handleConfirmChannelLanguage = async () => {
    if (!channelPreview) return;
    const updatedChannel = await saveChannelLanguage(
      channelPreview.channelId,
      channelPreview.newLanguage,
      channelPreview.applyToExisting,
    );
    setStatusMsg(`Set language for ${updatedChannel.channelTitle ?? updatedChannel.channelId} to ${updatedChannel.language}.`);
  };

  const handleAddChannel = async () => {
    const rawInput = newChannelInput.trim();
    const lang = newChannelLang.trim();
    const title = newChannelTitle.trim();
    if (!rawInput) {
      setStatusMsg('Enter a YouTube channel ID (starts with UC…).');
      return;
    }
    const channelId = extractYouTubeChannelId(rawInput);
    if (!channelId) {
      const looksLikeHandle = rawInput.startsWith('@') || /\/@[^/?#]+/.test(rawInput);
      setStatusMsg(
        looksLikeHandle
          ? 'Channel @handles cannot be resolved offline. On YouTube, open the channel → More → Share channel → Copy channel ID (starts with UC…), or import subscriptions.csv.'
          : 'Enter a valid YouTube channel ID (starts with UC…).',
      );
      return;
    }
    if (!lang) {
      setStatusMsg('Enter a language code (for example, es or ja) for this channel.');
      return;
    }
    const existed = Object.hasOwn(state.channels, channelId);
    const updatedChannel = await saveChannelLanguage(channelId, lang, true, title || undefined);
    setNewChannelInput('');
    setNewChannelTitle('');
    setNewChannelLang('');
    setStatusMsg(`${existed ? 'Updated' : 'Added'} channel ${updatedChannel.channelTitle ?? updatedChannel.channelId} (${updatedChannel.language}).`);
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

  const handleRuleInputChange = (nextText: string) => {
    setRuleInput(nextText === savedRuleText ? null : nextText);
    setRuleError('');
    setRuleDraft(null);
    setRulePreview(null);
  };

  const handlePreviewRule = () => {
    try {
      const parsed = parseQualificationRule(activeRuleInput);
      if (formatQualificationRule(parsed) === savedRuleText) {
        handleRuleInputChange(savedRuleText);
        setStatusMsg('This is already the active rule.');
        return;
      }
      setRuleError('');
      setRuleDraft(parsed);
      setRulePreview(previewQualificationChange(state, parsed));
    } catch (err) {
      setRuleDraft(null);
      setRulePreview(null);
      setRuleError((err as Error).message);
    }
  };

  const handleConfirmRule = async () => {
    if (!ruleDraft) return;
    const nextState = applyQualificationChange(state, ruleDraft);
    const op = makeOp({ type: 'update_settings', patch: { qualificationRule: ruleDraft } });
    await persistOps([...ops, op], nextState);
    setStatusMsg('Updated qualification rule.');
  };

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
      setStatusMsg(error instanceof Error ? error.message : String(error));
    } finally {
      healthChecksInFlight.current.delete(provider);
      setCheckingHealth((prev) => ({ ...prev, [provider]: undefined }));
    }
  };

  const handleSaveMetadataProvider = async () => {
    const normalized = normalizeMetadataProviderConfig(metadataDraft, { defaultYouTubeJsMode: 'proxy' });
    const nextState: TrackerState = {
      ...state,
      settings: { ...state.settings, metadataProvider: normalized },
    };
    const op = makeOp({ type: 'update_settings', patch: { metadataProvider: normalized } });
    await persistOps([...ops, op], nextState);
    setMetadataDraft(null);
    setStatusMsg(
      normalized.provider === 'none'
        ? 'Disabled automatic metadata provider.'
        : `Saved metadata provider: ${normalized.provider}.`,
    );
  };

  const handleEnrichMetadata = async (videoIds?: string[]) => {
    const controller = new AbortController();
    enrichAbortRef.current = controller;
    setEnriching(true);
    const baseOps = ops;
    let savedOpCount = 0;
    const totalCount = videoIds?.length ?? videosNeedingMetadata.length;
    const estimatedMs = estimateMetadataFetchMs(activeMetadataConfig.provider, totalCount);
    setStatusMsg(
      `Fetching metadata (${activeMetadataConfig.provider}): 0/${totalCount}${estimatedMs > 0 ? ` (${formatDurationEstimate(estimatedMs)} paced — progress saves automatically)` : ''}…`,
    );
    try {
      const res = await enrichLibraryMetadata(state, activeMetadataConfig, {
        videoIds,
        makeOp,
        signal: controller.signal,
        onProgress: async (progress) => {
          setStatusMsg(
            `Fetching metadata (${activeMetadataConfig.provider}): ${progress.completed}/${progress.total} (${progress.updatedCount} updated${progress.estimatedRemainingMs > 0 ? `, ${formatDurationEstimate(progress.estimatedRemainingMs)} left` : ''})…`,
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
      const parts = [
        res.cancelled ? 'Cancelled' : null,
        `Updated ${res.updatedVideoIds.length}`,
        res.unavailableVideoIds.length > 0 ? `${res.unavailableVideoIds.length} unavailable` : null,
        res.remainingCount > 0 ? `${res.remainingCount} remaining` : null,
        res.errors.length > 0 ? `${res.errors.length} error(s): ${res.errors[0]!.message}` : null,
      ].filter(Boolean);
      setStatusMsg(`Metadata (${res.provider}): ${parts.join(' · ')}.`);
    } finally {
      enrichAbortRef.current = null;
      setEnriching(false);
    }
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

  const undoButton = (
    <button disabled={state.undoStack.length === 0} onClick={() => runWorkspaceAction(handleUndo)}>
      Undo ({state.undoStack.length})
    </button>
  );

  return (
    <>
      <header className="site-header">
        <div className="shell header-content">
          <a className="wordmark" href="#overview">Tracker</a>
          <nav aria-label="Tracker">
            {Object.entries(views).map(([key, label]) => (
              <a key={key} href={`#${key}`} aria-current={view === key ? 'page' : undefined}>{label}</a>
            ))}
          </nav>
        </div>
      </header>
      <main className="shell">
        <div role="status" className="feedback">
          {(statusMsg || !loaded) && <span>{statusMsg || 'Opening tracker data…'}</span>}
          {enriching && (
            <button type="button" onClick={() => enrichAbortRef.current?.abort()}>
              Cancel fetch
            </button>
          )}
        </div>
        {state.notifications.length > 0 && (
          <div role="alert" className="notice">
            <strong>Vault notifications</strong>
            {state.notifications.map((n) => (
              <div key={n.id}>
                [{n.occurredAt}] {n.message}
              </div>
            ))}
          </div>
        )}
        <div tabIndex={-1} ref={viewContainer} className="view">
          {view === 'overview' && (
            <>
              <div className="hero">
                <h1>Track your language immersion</h1>
                <p>Turn your YouTube viewing into a record of time spent listening. See how much input you’re getting in each language and correct estimates to reflect what you actually watched.</p>
                <div className="actions">
                  <a className="button primary" href="#progress">View progress</a>
                  <a className="button" href="#import">Import YouTube history</a>
                </div>
              </div>
              <section className="overview-section">
                <h2>Get started</h2>
                <div className="card-grid">
                  <article className="panel">
                    <h3><a href="#guide">Export your history</a></h3>
                    <p>Get your watch history from Google Takeout and preview the records before adding them.</p>
                  </article>
                  <article className="panel">
                    <h3><a href="#library">Review your videos</a></h3>
                    <p>Find videos, fill in missing languages or durations, and choose which videos to exclude.</p>
                  </article>
                  <article className="panel">
                    <h3><a href="#settings">Set your counting rules</a></h3>
                    <p>Choose the time zone for your daily log and which evidence makes a video count.</p>
                  </article>
                </div>
              </section>
              <p className="muted">Tracker stores your records in this browser. Encrypted sync and backups are available in Settings.</p>
            </>
          )}
          {view === 'guide' && <TrackerGuide />}

          <fieldset className="workspace" disabled={!loaded || busy}>
            {view === 'progress' && totals && (
              <section>
                <div className="page-intro">
                  <h1>Progress</h1>
                  <p>See your credited listening time by language. Full video durations are estimates until you adjust them.</p>
                </div>
                {Object.values(totals.byLanguage).length === 0 ? (
                  <div className="panel">
                    <h2>{loaded ? 'Your first import starts the log' : loadFailed ? 'Could not open tracker data' : 'Loading progress'}</h2>
                    {loaded && <p><a href="#import">Import your history</a> to start tracking listening time.</p>}
                  </div>
                ) : (
                  <div className="card-grid">
                    {Object.values(totals.byLanguage).map((lang) => (
                      <article key={lang.language} className="panel language-card">
                        <h2>{lang.language === 'unassigned' ? 'Unassigned language' : lang.language}</h2>
                        <p className="metric"><strong>{lang.lifetimeMinutes.toFixed(1)}</strong> min credited</p>
                        <dl>
                          <dt>Undated minutes</dt><dd>{lang.undatedMinutes.toFixed(1)}</dd>
                          <dt>Counted videos</dt><dd>{lang.countedVideos}</dd>
                          <dt>Missing durations</dt><dd>{lang.unknownDurationCountedVideos}</dd>
                          <dt>Pending review</dt><dd>{lang.pendingReviewVideos}</dd>
                          <dt>Evidence only</dt><dd>{lang.evidenceOnlyVideos}</dd>
                          <dt>Excluded</dt><dd>{lang.excludedVideos}</dd>
                        </dl>
                      </article>
                    ))}
                  </div>
                )}
                <p><a href="#library">Open the video library</a></p>
              </section>
            )}

            {view === 'import' && (
              <>
                <div className="page-intro">
                  <h1>Import</h1>
                  <p>Add records to your library and inspect the proposed changes before saving them. <a href="#guide">Find export instructions</a>.</p>
                </div>
                <section className="panel">
                  <h2>Choose a source</h2>
                  {lastImport && <p>Last import {lastImport.startedAt} · {lastImport.scope} · {lastImport.outcome}</p>}
                  <fieldset className="workspace import-form">
                    <label htmlFor="import-source">Source</label>
                    <select id="import-source" value={importSource} onChange={(e) => {
                      const nextSource = e.target.value as ImportSourceUi;
                      setImportSource(nextSource);
                      if (nextSource === 'takeout_history') setRawImport('');
                      clearImportPreview();
                    }}>
                      <option value="takeout_history">Google Takeout Watch History JSON</option>
                      <option value="takeout_playlist">Google Takeout Playlist CSV</option>
                      <option value="takeout_likes">Google Takeout Liked Videos CSV</option>
                      <option value="takeout_subscriptions">Google Takeout Subscriptions CSV</option>
                      <option value="youtube_api_likes">YouTube API Likes JSON (1,000-video cap aware)</option>
                      <option value="youtube_api_dislikes">YouTube API Dislikes JSON (1,000-video cap aware)</option>
                      <option value="public_playlist">Public Playlist JSON</option>
                      <option value="extension_history">Extension Scrape JSON</option>
                    </select>
                    {importSource === 'takeout_history' && (
                      hasWatchHistoryScope ? (
                        <p className="muted">
                          Only entries matching your{' '}
                          <strong>{takeoutHistoryFilter.channelIds.size}</strong> tracked channel(s) or{' '}
                          <strong>{takeoutHistoryFilter.videoIds.size}</strong> imported playlist/library video(s) will be imported.
                        </p>
                      ) : (
                        <div className="notice">
                          Add a channel with a language in <a href="#settings">Settings</a>, import <strong>Google Takeout Subscriptions CSV</strong> and assign a language, or import a playlist. Watch history is filtered to channels and playlists you track.
                        </div>
                      )
                    )}
                    <label htmlFor="import-file">Choose a {isCsvImportSource(importSource) ? 'CSV' : 'JSON'} file</label>
                    <input
                      id="import-file"
                      type="file"
                      disabled={importSource === 'takeout_history' && !hasWatchHistoryScope}
                      accept={isCsvImportSource(importSource) ? '.csv,text/csv' : '.json,application/json'}
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0];
                        e.currentTarget.value = '';
                        if (file) handleSelectImportFile(file);
                      }}
                    />
                    {selectedFile && (
                      <div className="actions">
                        <span>Selected file: <strong>{selectedFile.name}</strong> ({formatFileSize(selectedFile.size)})</span>
                        <button type="button" onClick={() => {
                          setSelectedFile(null);
                          clearImportPreview();
                        }}>
                          Clear file
                        </button>
                      </div>
                    )}
                    {importSource !== 'takeout_history' && (
                      <>
                        <label htmlFor="import-json">Or paste {isCsvImportSource(importSource) ? 'CSV' : 'JSON'} contents</label>
                        <textarea
                          id="import-json"
                          rows={6}
                          value={rawImport}
                          onChange={(e) => {
                            setRawImport(e.target.value);
                            setSelectedFile(null);
                            clearImportPreview();
                          }}
                          placeholder={`Paste small ${isCsvImportSource(importSource) ? 'CSV' : 'JSON'} snippets here, or use the file picker above for large exports`}
                        />
                      </>
                    )}
                    <div className="actions">
                      <button
                        disabled={
                          importSource === 'takeout_history'
                            ? (!selectedFile || !hasWatchHistoryScope)
                            : (!selectedFile && !rawImport.trim())
                        }
                        onClick={() => runWorkspaceAction(handlePreviewImport)}
                      >
                        Preview import
                      </button>
                      {importPreview && (
                        <button className="primary" onClick={() => runWorkspaceAction(handleApplyImport)}>
                          Apply Import ({importPreview.proposedAdditions.length} new, {importPreview.outcome})
                        </button>
                      )}
                    </div>
                  </fieldset>
                  {previewingImport && <p role="status">Previewing import…</p>}
                  {subsPreview && pendingSubsPayload && (
                    <div className="notice">
                      {subsPreview.scope} | New channels: <strong>{subsPreview.newChannels.length}</strong> | Already tracked:{' '}
                      {subsPreview.existingChannels.length} | Title updates: {subsPreview.updatedTitleCount} | Selected:{' '}
                      <strong>{subsSelected.size}</strong>
                      {subsPreview.skippedCount > 0 && <> | Skipped rows: {subsPreview.skippedCount}</>}
                      {subsPreview.errorMessage && <p>{subsPreview.errorMessage}</p>}
                      {pendingSubsPayload.channels.length > 0 && (
                        <div className="setting">
                          <p className="muted">
                            Select only the channels you study with and label their language (for example, <code>es</code> or <code>ja</code>). Typing a language selects the channel automatically.
                          </p>
                          <div className="actions">
                            <input
                              type="search"
                              aria-label="Filter subscription channels"
                              placeholder="Filter channels by name or ID…"
                              value={subsSearch}
                              onChange={(e) => {
                                setSubsSearch(e.target.value);
                                setSubsLimit(SUBS_PREVIEW_PAGE_SIZE);
                              }}
                            />
                            <label>
                              <input
                                type="checkbox"
                                checked={subsOnlySelected}
                                onChange={(e) => {
                                  setSubsOnlySelected(e.target.checked);
                                  setSubsLimit(SUBS_PREVIEW_PAGE_SIZE);
                                }}
                              />{' '}
                              Selected only
                            </label>
                          </div>
                          <div className="actions">
                            <input
                              aria-label="Language for selected channels"
                              placeholder="Bulk lang (e.g. es)"
                              value={subsBulkLang}
                              onChange={(e) => setSubsBulkLang(e.target.value)}
                            />
                            <button
                              type="button"
                              disabled={subsSelected.size === 0 || !subsBulkLang.trim()}
                              onClick={handleAssignBulkSubsLanguage}
                            >
                              Set language for selected ({subsSelected.size})
                            </button>
                            {subsSelected.size > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSubsSelected(new Set());
                                  setSubsReview(null);
                                }}
                              >
                                Clear selection
                              </button>
                            )}
                          </div>
                          {filteredSubsChannels.length === 0 ? (
                            <p className="muted">No channels match your filter.</p>
                          ) : (
                            <>
                              {filteredSubsChannels.slice(0, subsLimit).map((ch) => {
                                const existing = Object.hasOwn(state.channels, ch.channelId)
                                  ? state.channels[ch.channelId]
                                  : undefined;
                                const titleUpdated = Boolean(
                                  existing && ch.channelTitle && ch.channelTitle !== existing.channelTitle,
                                );
                                const checked = subsSelected.has(ch.channelId);
                                return (
                                  <div key={ch.channelId} className="video">
                                    <div className="actions">
                                      <label>
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={(e) => {
                                            const checked = e.target.checked;
                                            setSubsSelected((prev) => {
                                              const next = new Set(prev);
                                              if (checked) next.add(ch.channelId);
                                              else next.delete(ch.channelId);
                                              return next;
                                            });
                                            setSubsReview(null);
                                          }}
                                        />{' '}
                                        <strong>{ch.channelTitle ?? ch.channelId}</strong>
                                      </label>
                                      {ch.channelTitle && <span className="muted">({ch.channelId})</span>}
                                      {existing && (
                                        <span className="muted">
                                          · tracked{existing.language ? ` (${existing.language})` : ' (unassigned)'}
                                          {titleUpdated ? ' · title updated' : ''}
                                        </span>
                                      )}
                                      <input
                                        aria-label={`Language for ${ch.channelTitle ?? ch.channelId}`}
                                        placeholder="lang (e.g. es)"
                                        value={subsLanguages.get(ch.channelId) ?? existing?.language ?? ''}
                                        onChange={(e) => {
                                          const value = e.target.value;
                                          setSubsLanguages((prev) => new Map(prev).set(ch.channelId, value));
                                          if (value.trim()) {
                                            setSubsSelected((prev) =>
                                              prev.has(ch.channelId) ? prev : new Set(prev).add(ch.channelId),
                                            );
                                          }
                                          setSubsReview(null);
                                        }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                              {filteredSubsChannels.length > subsLimit && (
                                <div className="actions">
                                  <button
                                    type="button"
                                    onClick={() => setSubsLimit((limit) => limit + SUBS_PREVIEW_PAGE_SIZE)}
                                  >
                                    Show more channels ({filteredSubsChannels.length - subsLimit} remaining)
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                          <div className="actions">
                            <label htmlFor="subs-language-scope">Apply language changes to</label>
                            <select id="subs-language-scope" value={subsApplyToExisting ? 'all' : 'future'} onChange={(e) => {
                              setSubsApplyToExisting(e.target.value === 'all');
                              setSubsReview(null);
                            }}>
                              <option value="all">Existing videos and future imports</option>
                              <option value="future">Future imports only</option>
                            </select>
                            <button type="button" disabled={subsSelected.size === 0} onClick={handleReviewSubscriptions}>
                              Review selected channels
                            </button>
                          </div>
                          {subsReview && (
                            <div className="notice">
                              <p>{subsReview.addedCount} new, {subsReview.updatedCount} updated.</p>
                              {subsReview.impact && (
                                <>
                                  <p>{subsReview.impact.affectedVideoCount} existing videos affected, {subsReview.impact.preservedOverrideCount} language overrides preserved.</p>
                                  <ChannelTotalsPreview {...subsReview.impact} affectedLanguages={subsReview.affectedLanguages} />
                                </>
                              )}
                              <button type="button" className="primary" onClick={() => runWorkspaceAction(handleApplySubscriptions)}>
                                Import selected channels
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {importPreview && (
                    <div className="notice">
                      {importPreview.scope} | Outcome: <strong>{importPreview.outcome}</strong> | Additions:{' '}
                      {importPreview.proposedAdditions.length} | Matches: {importPreview.matches.length} |
                      Conflicts: {importPreview.potentialConflictVideoIds.length} | Problems:{' '}
                      {importPreview.problems.length} | Excluded: {importPreview.excludedVideoIds.length}
                      {importPreview.filterSummary && (
                        <p>
                          Filtered {importPreview.filterSummary.totalEntries} history entries:{' '}
                          <strong>{importPreview.filterSummary.matchedByChannel + importPreview.filterSummary.matchedByKnownVideo}</strong>{' '}
                          matched ({importPreview.filterSummary.matchedByChannel} by tracked channel,{' '}
                          {importPreview.filterSummary.matchedByKnownVideo} by imported playlist/video) ·{' '}
                          {importPreview.filterSummary.skippedOutsideScope} skipped outside scope
                          {importPreview.filterSummary.skippedMissingChannel > 0 &&
                            ` (${importPreview.filterSummary.skippedMissingChannel} had no channel info)`}
                        </p>
                      )}
                      {importPreview.problems.length > 0 && (
                        <details>
                          <summary>
                            Import problems ({summarizeProblemCounts(importPreview.problems).map(({ code, count }) => `${code}: ${count}`).join(', ')})
                          </summary>
                          <ul>
                            {importPreview.problems.slice(0, PREVIEW_PROBLEM_LIMIT).map((problem, index) => (
                              <li key={index}>{problem.message}</li>
                            ))}
                          </ul>
                          {importPreview.problems.length > PREVIEW_PROBLEM_LIMIT && (
                            <p className="muted">
                              Showing first {PREVIEW_PROBLEM_LIMIT} of {importPreview.problems.length} problems.
                            </p>
                          )}
                        </details>
                      )}
                    </div>
                  )}
                  <p><a href="#library">Open the video library</a></p>
                </section>
              </>
            )}

            {view === 'library' && (
              <>
                <div className="page-intro">
                  <h1>Library</h1>
                  <p>Search your imported videos, review conflicting dates, or edit how a video counts.</p>
                </div>
                {pendingReview.length > 0 && (
                  <section className="panel">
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
                          onClick={() => runWorkspaceAction(handleConfirmBulkResolution)}
                        >
                          Confirm Bulk Resolution
                        </button>
                      </div>
                    )}
                    {pendingReview.slice(0, reviewLimit).map((item) => (
                      <div key={item.videoId} className="review-item">
                        <VideoPreview
                          videoId={item.videoId}
                          title={item.title}
                          channelTitle={item.channelTitle}
                          skipWatchWarning={skipWatchWarning}
                          onSkipWatchWarningChange={handleSkipWatchWarningChange}
                        />
                        <div className="actions">
                          {item.dateConflict?.candidates.map((c) => (
                            <button
                              key={c.evidenceId}
                              onClick={() => runWorkspaceAction(async () => {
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
                    {pendingReview.length > reviewLimit && (
                      <div className="actions">
                        <button onClick={() => setReviewLimit((limit) => limit + REVIEW_PAGE_SIZE)}>
                          Show more conflicts ({pendingReview.length - reviewLimit} remaining)
                        </button>
                      </div>
                    )}
                  </section>
                )}

                <section className="panel">
                  <div className="section-heading">
                    <h2>Videos ({library.length})</h2>
                    <div className="actions">
                      {videosNeedingMetadata.length > 0 && (
                        <button
                          disabled={activeMetadataConfig.provider === 'none'}
                          title={
                            activeMetadataConfig.provider === 'none'
                              ? 'Configure a metadata provider in Settings first'
                              : `Fetch missing metadata using ${activeMetadataConfig.provider}`
                          }
                          onClick={() => runWorkspaceAction(() => handleEnrichMetadata())}
                        >
                          Fetch missing metadata ({videosNeedingMetadata.length})
                        </button>
                      )}
                      {undoButton}
                    </div>
                  </div>
                  {videosNeedingMetadata.length > 0 && activeMetadataConfig.provider === 'none' && (
                    <p className="muted">
                      {videosNeedingMetadata.length} video(s) are missing duration, language, or title.{' '}
                      <a href="#settings">Configure a metadata provider in Settings</a> to fetch them.
                    </p>
                  )}
                  {activeMetadataConfig.provider !== 'none' && (
                    <p className="muted">Fetching metadata sends video IDs to the saved provider or proxy.</p>
                  )}
                  <label htmlFor="library-search">Search videos</label>
                  <input
                    id="library-search"
                    type="search"
                    className="full-width"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setLibraryLimit(LIBRARY_PAGE_SIZE);
                      setReviewLimit(REVIEW_PAGE_SIZE);
                      setBulkPreview(null);
                    }}
                    placeholder="Search title, channel, language, video ID..."
                  />
                  {loaded && library.length === 0 && (
                    search.trim()
                      ? <p>No videos match your search.</p>
                      : <p><a href="#import">Import videos</a> to build your library.</p>
                  )}
                  {library.slice(0, libraryLimit).map((item) => (
                    <article key={item.videoId} className="video">
                      <VideoPreview
                        videoId={item.videoId}
                        title={item.title}
                        channelTitle={item.channelTitle}
                        skipWatchWarning={skipWatchWarning}
                        onSkipWatchWarningChange={handleSkipWatchWarningChange}
                        meta={(
                          <div>
                            ({item.status}) — Lang: {item.language ?? 'unknown'}
                            {item.languageUncertain ? ' (uncertain)' : ''} | Duration:{' '}
                            {item.creditedDurationSeconds !== null ? `${Math.round(item.creditedDurationSeconds / 60)}m` : 'unavailable'}{' '}
                            [{item.durationLabel}] | Day: {item.attributedDay ?? 'undated'} [{item.dateLabel}]
                            {item.dateUncertain ? ' (uncertain)' : ''}
                            {item.metadataSource ? ` | Metadata: ${item.metadataSource}` : ''}
                          </div>
                        )}
                      />
                      <details>
                        <summary>Edit video</summary>
                        <div className="actions">
                          <input
                            aria-label="Language"
                            placeholder="lang"
                            value={langEdits[item.videoId] ?? item.language ?? ''}
                            onChange={(e) => setLangEdits({ ...langEdits, [item.videoId]: e.target.value })}
                          />
                          <button
                            onClick={() => runWorkspaceAction(async () => {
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
                            Save language
                          </button>
                          <input
                            type="number"
                            aria-label="Credited minutes"
                            placeholder="min"
                            value={durEdits[item.videoId] ?? (item.creditedDurationSeconds !== null ? String(Math.round(item.creditedDurationSeconds / 60)) : '')}
                            onChange={(e) => setDurEdits({ ...durEdits, [item.videoId]: e.target.value })}
                          />
                          <button
                            onClick={() => runWorkspaceAction(async () => {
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
                            Save minutes
                          </button>
                          <button
                            onClick={() => runWorkspaceAction(async () => {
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
                            aria-label="Credited date (YYYY-MM-DD)"
                            placeholder="YYYY-MM-DD"
                            value={dateEdits[item.videoId] ?? ''}
                            onChange={(e) => setDateEdits({ ...dateEdits, [item.videoId]: e.target.value })}
                          />
                          <button
                            onClick={() => runWorkspaceAction(async () => {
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
                          {activeMetadataConfig.provider !== 'none' && (
                            <button
                              type="button"
                              onClick={() => runWorkspaceAction(() => handleEnrichMetadata([item.videoId]))}
                            >
                              Fetch metadata
                            </button>
                          )}
                        </div>
                      </details>
                    </article>
                  ))}
                  {library.length > libraryLimit && (
                    <div className="actions">
                      <button onClick={() => setLibraryLimit((limit) => limit + LIBRARY_PAGE_SIZE)}>
                        Show more videos ({library.length - libraryLimit} remaining)
                      </button>
                    </div>
                  )}
                </section>
              </>
            )}

            {view === 'settings' && (
              <>
                <div className="page-intro">
                  <h1>Settings</h1>
                  <p>Set how Tracker counts your listening and manage data on other devices.</p>
                </div>
                <section className="panel">
                  <h2>Counting rules</h2>
                  <div className="setting">
                    <label htmlFor="time-zone">Time zone</label>
                    <p>Tracker uses <strong>{state.settings.timeZone}</strong> to group activity by day. Enter an IANA time zone such as <code>America/Toronto</code>.</p>
                    <div className="actions">
                      <input id="time-zone" value={tzDraft} onChange={(e) => {
                        setTzDraft(e.target.value);
                        setTzPreview(null);
                      }} />
                      <button onClick={handlePreviewTimeZone}>Preview time zone change</button>
                      {tzPreview && (
                        <button className="primary" onClick={() => runWorkspaceAction(handleConfirmTimeZone)}>
                          Apply {tzPreview.nextTimeZone} ({tzPreview.changedDayVideoIds.length} dates shift)
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="setting">
                    <label htmlFor="qualification-rule">Which videos count</label>
                    <p>Active rule <code>{savedRuleText || '(none)'}</code></p>
                    <p id="qualification-rule-help">
                      Combine <code>watched</code>, <code>liked</code>, <code>disliked</code>, and <code>playlist</code> with <code>AND</code>, <code>OR</code>, <code>NOT</code>, and parentheses. <code>NOT disliked</code> matches when Tracker has no imported dislike for the video. Clear the rule to count no videos.
                    </p>
                    <div className="actions">
                      {QUALIFICATION_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => handleRuleInputChange(preset.expression)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <input
                      id="qualification-rule"
                      aria-describedby={ruleError ? 'qualification-rule-help qualification-rule-error' : 'qualification-rule-help'}
                      aria-invalid={Boolean(ruleError)}
                      className="full-width"
                      value={activeRuleInput}
                      onChange={(e) => handleRuleInputChange(e.target.value)}
                      placeholder="e.g. (watched AND liked) OR playlist"
                    />
                    {ruleError && <p id="qualification-rule-error" role="alert" className="notice">{ruleError}</p>}
                    <p className="muted">
                      To import dislikes into Tracker, use a YouTube Data API export. The ratings endpoint returns up to the 1,000 most recent disliked videos, with no rating timestamps.
                    </p>
                    <div className="actions">
                      <button disabled={!hasRuleChanges} onClick={handlePreviewRule}>
                        Preview rule change
                      </button>
                      {rulePreview && ruleDraft && (
                        <button className="primary" onClick={() => runWorkspaceAction(handleConfirmRule)}>
                          Apply rule (+{rulePreview.newlyCounted} / −{rulePreview.noLongerCounted} counted)
                        </button>
                      )}
                      {ruleInput !== null && (
                        <button
                          type="button"
                          onClick={() => {
                            setRuleInput(null);
                            setRuleError('');
                            setRuleDraft(null);
                            setRulePreview(null);
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="setting">
                    <h3>Recent changes</h3>
                    {undoButton}
                  </div>
                </section>
                <section className="panel">
                  <h2>Channels ({Object.keys(state.channels).length})</h2>
                  <p>Add channels by their YouTube channel ID (starts with <code>UC…</code>), or <a href="#import">import Takeout subscriptions.csv</a> to seed them in bulk.</p>
                  <div className="setting">
                    <h3>Add a channel</h3>
                    <p className="muted">On YouTube, open the channel → <strong>More</strong> in the description → <strong>Share channel</strong> → <strong>Copy channel ID</strong> (<a href="#guide">guide</a>).</p>
                    <div className="actions">
                      <input
                        aria-label="Channel ID"
                        placeholder="Channel ID (e.g. UC…)"
                        value={newChannelInput}
                        onChange={(e) => setNewChannelInput(e.target.value)}
                      />
                      <input
                        aria-label="Channel name (optional)"
                        placeholder="Channel name (optional)"
                        value={newChannelTitle}
                        onChange={(e) => setNewChannelTitle(e.target.value)}
                      />
                      <input
                        aria-label="Channel language"
                        placeholder="lang (e.g. es)"
                        value={newChannelLang}
                        onChange={(e) => setNewChannelLang(e.target.value)}
                      />
                      <button
                        className="primary"
                        onClick={() => runWorkspaceAction(handleAddChannel)}
                      >
                        Add channel
                      </button>
                    </div>
                  </div>
                  {Object.keys(state.channels).length > 0 && (
                    <div className="setting">
                      <h3>Tracked &amp; imported channels</h3>
                      <p>Assign a default language to channels you study with. Per-video overrides are preserved.</p>
                      {channelPreview && (
                        <div className="notice">
                          Channel <strong>{state.channels[channelPreview.channelId]?.channelTitle ?? channelPreview.channelId}</strong>:{' '}
                          {channelPreview.previousLanguage || 'unassigned'} → <strong>{channelPreview.newLanguage}</strong> (
                          {channelPreview.applyToExisting
                            ? `${channelPreview.affectedVideoCount} existing video(s) updated`
                            : 'future imports only'}
                          , {channelPreview.preservedOverrideCount} override(s) preserved)
                          <ChannelTotalsPreview
                            {...channelPreview}
                            affectedLanguages={[channelPreview.previousLanguage || 'unassigned', channelPreview.newLanguage]}
                          />
                          <div className="actions">
                            <button className="primary" onClick={() => runWorkspaceAction(handleConfirmChannelLanguage)}>
                              Apply channel language
                            </button>
                            <button onClick={() => setChannelPreview(null)}>Cancel</button>
                          </div>
                        </div>
                      )}
                      {sortedChannels.slice(0, channelsLimit).map((ch) => (
                          <div key={ch.channelId} className="video">
                            <strong>{ch.channelTitle ?? ch.channelId}</strong>{' '}
                            {ch.channelTitle && <span className="muted">({ch.channelId})</span>} — Lang:{' '}
                            {ch.language || 'unassigned'}
                            <div className="actions">
                              <input
                                aria-label={`Language for ${ch.channelTitle ?? ch.channelId}`}
                                placeholder="lang (e.g. es)"
                                value={channelLangEdits[ch.channelId] ?? ch.language}
                                onChange={(e) => {
                                  setChannelLangEdits({ ...channelLangEdits, [ch.channelId]: e.target.value });
                                  if (channelPreview?.channelId === ch.channelId) setChannelPreview(null);
                                }}
                              />
                              <button
                                onClick={() => {
                                  const lang = (channelLangEdits[ch.channelId] ?? ch.language).trim();
                                  if (!lang) return;
                                  setChannelPreview(previewChannelLanguageChange(state, ch.channelId, lang, true));
                                }}
                              >
                                Preview (existing + future)
                              </button>
                              <button
                                onClick={() => {
                                  const lang = (channelLangEdits[ch.channelId] ?? ch.language).trim();
                                  if (!lang) return;
                                  setChannelPreview(previewChannelLanguageChange(state, ch.channelId, lang, false));
                                }}
                              >
                                Preview (future only)
                              </button>
                            </div>
                          </div>
                        ))}
                      {sortedChannels.length > channelsLimit && (
                        <div className="actions">
                          <button onClick={() => setChannelsLimit((limit) => limit + CHANNELS_PAGE_SIZE)}>
                            Show more channels ({sortedChannels.length - channelsLimit} remaining)
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
                <section className="panel">
                  <h2>Video metadata provider</h2>
                  <p>
                    Fetching metadata sends video IDs to the saved provider or proxy. Your language and duration overrides take precedence.
                  </p>
                  <div className="setting">
                    <label htmlFor="metadata-provider">Provider</label>
                    <select
                      id="metadata-provider"
                      value={metadataDraft.provider}
                      onChange={(e) =>
                        setMetadataDraft({
                          ...metadataDraft,
                          provider: e.target.value as MetadataProviderKind,
                        })
                      }
                    >
                      <option value="none">None (manual &amp; imported metadata only)</option>
                      <option value="youtube_api">Official YouTube Data API v3</option>
                      <option value="piped">Piped API</option>
                      <option value="invidious">Invidious API</option>
                      <option value="youtube_js">YouTube.js (InnerTube)</option>
                    </select>
                  </div>

                  {metadataDraft.provider === 'youtube_api' && (
                    <div className="setting">
                      <label htmlFor="yt-api-mode">Authentication mode</label>
                      <select
                        id="yt-api-mode"
                        value={metadataDraft.youtubeApi.mode}
                        onChange={(e) =>
                          setMetadataDraft({
                            ...metadataDraft,
                            youtubeApi: {
                              ...metadataDraft.youtubeApi,
                              mode: e.target.value as 'api_key' | 'proxy',
                            },
                          })
                        }
                      >
                        <option value="proxy">Server-managed proxy URL</option>
                        <option value="api_key">Direct with user API key</option>
                      </select>
                      {metadataDraft.youtubeApi.mode === 'proxy' ? (
                        <>
                          <label htmlFor="yt-api-proxy">Proxy URL</label>
                          <input
                            id="yt-api-proxy"
                            className="full-width"
                            value={metadataDraft.youtubeApi.proxyUrl ?? ''}
                            onChange={(e) =>
                              setMetadataDraft({
                                ...metadataDraft,
                                youtubeApi: { ...metadataDraft.youtubeApi, proxyUrl: e.target.value },
                              })
                            }
                            placeholder="http://127.0.0.1:8787"
                          />
                        </>
                      ) : (
                        <>
                          <label htmlFor="yt-api-key">YouTube Data API key</label>
                          <input
                            id="yt-api-key"
                            type="password"
                            className="full-width"
                            value={metadataDraft.youtubeApi.apiKey ?? ''}
                            onChange={(e) =>
                              setMetadataDraft({
                                ...metadataDraft,
                                youtubeApi: { ...metadataDraft.youtubeApi, apiKey: e.target.value },
                              })
                            }
                            placeholder="AIza..."
                          />
                        </>
                      )}
                    </div>
                  )}

                  {(metadataDraft.provider === 'piped' || metadataDraft.provider === 'invidious') && (() => {
                    const provider = metadataDraft.provider;
                    const label = provider === 'piped' ? 'Piped API' : 'Invidious API';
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
                      <div className="setting">
                        <label htmlFor={`${provider}-instance`}>{label} instance URL</label>
                        <p className="muted">
                          Choose a known public endpoint below or enter your own self-hosted or custom URL.
                        </p>
                        <div className="actions">
                          <input
                            id={`${provider}-instance`}
                            className="instance-url-input"
                            value={currentUrl}
                            onChange={(e) => setInstanceUrl(e.target.value)}
                            placeholder={publicInstances[0]?.url}
                          />
                          <button
                            type="button"
                            disabled={Boolean(checking) || !currentUrl.trim()}
                            onClick={() => void handleCheckInstanceHealth(provider, currentUrl)}
                          >
                            {checkingCurrent ? 'Checking…' : 'Test URL'}
                          </button>
                        </div>
                        {currentHealth && (
                          <p className="instance-health-inline">
                            <span
                              className={`health-badge ${currentHealth.status === 'working' ? 'health-ok' : 'health-fail'}`}
                            >
                              {currentHealth.status === 'working'
                                ? `Working · ${currentHealth.latencyMs}ms`
                                : `Not working${currentHealth.error ? ` · ${currentHealth.error}` : ''}`}
                            </span>
                          </p>
                        )}
                        <div className="public-instances">
                          <div className="section-heading">
                            <h3>Public {label} instances</h3>
                            <button
                              type="button"
                              disabled={Boolean(checking)}
                              onClick={() => void handleCheckInstanceHealth(provider)}
                            >
                              {checkingList ? 'Checking…' : 'Check health'}
                            </button>
                          </div>
                          <ul className="instance-list">
                            {publicInstances.map((instance) => {
                              const key = metadataInstanceHealthKey(provider, instance.url);
                              const health = instanceHealth[key];
                              const isSelected = currentKey === key;
                              return (
                                <li key={instance.url} className="instance-row">
                                  <div className="instance-info">
                                    <strong>{instance.name}</strong>
                                    {instance.region && <span className="muted"> · {instance.region}</span>}
                                    <div><code>{instance.url}</code></div>
                                  </div>
                                  <div className="actions">
                                    {checkingList ? (
                                      <span className="health-badge health-pending">Checking…</span>
                                    ) : health ? (
                                      <span
                                        className={`health-badge ${health.status === 'working' ? 'health-ok' : 'health-fail'}`}
                                        title={health.error}
                                      >
                                        {health.status === 'working'
                                          ? `Working · ${health.latencyMs}ms`
                                          : `Not working${health.httpStatus ? ` (${health.httpStatus})` : ''}`}
                                      </span>
                                    ) : (
                                      <span className="health-badge health-pending">Unchecked</span>
                                    )}
                                    <button
                                      type="button"
                                      disabled={isSelected}
                                      onClick={() => setInstanceUrl(instance.url)}
                                    >
                                      {isSelected ? 'Selected' : 'Use'}
                                    </button>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      </div>
                    );
                  })()}

                  {metadataDraft.provider === 'youtube_js' && (
                    <div className="setting">
                      <label htmlFor="yt-js-mode">Transport mode</label>
                      <select
                        id="yt-js-mode"
                        value={metadataDraft.youtubeJs.mode}
                        onChange={(e) =>
                          setMetadataDraft({
                            ...metadataDraft,
                            youtubeJs: {
                              ...metadataDraft.youtubeJs,
                              mode: e.target.value as 'direct' | 'proxy',
                            },
                          })
                        }
                      >
                        <option value="proxy">Server proxy (recommended in browser for CORS)</option>
                        <option value="direct">Direct InnerTube (non-CORS environments)</option>
                      </select>
                      {metadataDraft.youtubeJs.mode === 'proxy' && (
                        <>
                          <label htmlFor="yt-js-proxy">Proxy URL</label>
                          <input
                            id="yt-js-proxy"
                            className="full-width"
                            value={metadataDraft.youtubeJs.proxyUrl ?? ''}
                            onChange={(e) =>
                              setMetadataDraft({
                                ...metadataDraft,
                                youtubeJs: { ...metadataDraft.youtubeJs, proxyUrl: e.target.value },
                              })
                            }
                            placeholder="http://127.0.0.1:8787"
                          />
                        </>
                      )}
                    </div>
                  )}

                  {(activeMetadataConfig.provider === 'piped' || activeMetadataConfig.provider === 'invidious') &&
                    videosNeedingMetadata.length > 1 && (
                      <p className="muted">
                        Requests to public {activeMetadataConfig.provider === 'piped' ? 'Piped' : 'Invidious'} instances are paced (~3s apart,{' '}
                        {formatDurationEstimate(estimateMetadataFetchMs(activeMetadataConfig.provider, videosNeedingMetadata.length))} for{' '}
                        {videosNeedingMetadata.length} videos) to avoid overloading them. Progress is saved as it goes and you can cancel anytime.
                      </p>
                    )}

                  <div className="actions">
                    <button className="primary" onClick={() => runWorkspaceAction(handleSaveMetadataProvider)}>
                      Save metadata provider
                    </button>
                    {videosNeedingMetadata.length > 0 && activeMetadataConfig.provider !== 'none' && (
                      <button onClick={() => runWorkspaceAction(() => handleEnrichMetadata())}>
                        Fetch missing metadata ({videosNeedingMetadata.length})
                      </button>
                    )}
                  </div>
                </section>
                <section className="panel">
                  <h2>Sync and backups</h2>
                  <details>
                    <summary>Encrypted relay sync</summary>
                    <p>Use the same relay URL on each paired device. The relay can hold encrypted changes while other devices are offline.</p>
                    <p>Sync mode: {state.syncStatus.mode} · Operations: {ops.length} · Pending changes: {state.syncStatus.pendingChanges}</p>
                    <p>Last attempt: {state.syncStatus.lastAttemptAt ?? 'Never'} · Last successful sync: {state.syncStatus.lastSuccessAt ?? 'Never'}</p>
                    {state.syncStatus.lastError && state.syncStatus.lastError !== statusMsg && <p>{state.syncStatus.lastError}</p>}
                    <label htmlFor="relay-url">Relay URL</label>
                    <div className="actions">
                      <input id="relay-url" value={relayUrl} onChange={(e) => setRelayUrl(e.target.value)} />
                      <button onClick={() => runWorkspaceAction(handleSyncRelay)}>Sync via E2EE Relay</button>
                      <button onClick={() => runWorkspaceAction(handleDirectSync)}>Sync While Both Devices Are Online</button>
                    </div>
                  </details>
                  <details>
                    <summary>Encrypted backup</summary>
                    <p>Export an encrypted copy of the tracker or restore a previously exported backup and merge it with this browser’s data.</p>
                    <label htmlFor="backup-passphrase">Backup passphrase (at least six characters)</label>
                    <input
                      id="backup-passphrase"
                      type="password"
                      value={backupPassphrase}
                      onChange={(e) => setBackupPassphrase(e.target.value)}
                    />
                    <div className="actions">
                      <button onClick={handleExportBackup}>
                        Export Encrypted Backup
                      </button>
                      <button onClick={() => runWorkspaceAction(handleRestoreMergeBackup)}>
                        Restore &amp; Merge Backup
                      </button>
                    </div>
                    <label htmlFor="backup-json">Encrypted backup JSON</label>
                    <textarea
                      id="backup-json"
                      rows={3}
                      value={backupJson}
                      onChange={(e) => setBackupJson(e.target.value)}
                    />
                  </details>
                  <details>
                    <summary>Pair another device</summary>
                    <p>On the joining device, create a pairing request. Copy it to the device sharing its vault.</p>
                    <div className="actions">
                      <button onClick={() => runWorkspaceAction(handleCreatePairingRequest)}>Create Pairing Request</button>
                    </div>
                    <textarea
                      rows={2}
                      aria-label="Pairing request JSON"
                      value={pairingRequestJson}
                      onChange={(e) => setPairingRequestJson(e.target.value)}
                      placeholder="Pairing request JSON"
                    />
                    <p>Create an offer on the sharing device. Copy it to the joining device and check the code.</p>
                    <div className="actions">
                      <button onClick={() => runWorkspaceAction(handleCreatePairingOffer)}>Create Pairing Offer</button>
                      <button onClick={() => runWorkspaceAction(handleCheckPairingOffer)}>Check Pairing Code</button>
                    </div>
                    <textarea
                      rows={2}
                      aria-label="Pairing offer JSON"
                      value={pairingOfferJson}
                      onChange={(e) => setPairingOfferJson(e.target.value)}
                      placeholder="Pairing offer JSON"
                    />
                    <p>Compare and confirm the code on both devices. Create the key transfer on the sharing device, then copy and accept it on the joining device.</p>
                    <div className="actions">
                      <input
                        placeholder="Confirm six-digit code"
                        aria-label="Confirm six-digit code"
                        value={sasConfirmInput}
                        onChange={(e) => setSasConfirmInput(e.target.value)}
                      />
                      <button onClick={() => runWorkspaceAction(handleCreateKeyTransfer)}>Create Key Transfer</button>
                      <button onClick={() => runWorkspaceAction(handleAcceptKeyTransfer)}>Accept Key Transfer</button>
                    </div>
                    <textarea
                      rows={2}
                      aria-label="Encrypted key transfer JSON"
                      value={keyTransferJson}
                      onChange={(e) => setKeyTransferJson(e.target.value)}
                      placeholder="Encrypted key transfer JSON"
                    />
                  </details>
                </section>
              </>
            )}
          </fieldset>
        </div>
      </main>
    </>
  );
}
