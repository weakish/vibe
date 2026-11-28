import { applyChannelLanguageChanges, mergeChannelSubscription, projectLibrary } from './engine.ts';
import { mergeEvidenceMetadata } from './evidence.ts';
import { getLatestFieldHlc, type OpEnvelope, type OpPayload } from './oplog.ts';
import { parseTimestampInfo } from './time.ts';
import type {
  ChannelConfig,
  DateKind,
  DurationSource,
  EvidenceEventType,
  EvidenceRecord,
  ImportBatchRecord,
  ImportMethod,
  ImportOutcome,
  ImportProblem,
  TrackerState,
  VideoAvailability,
  VideoMetadataSnapshot,
} from './types.ts';

export interface NormalizedImportRow {
  videoId: string;
  eventType: EvidenceEventType;
  dateKind: DateKind;
  rawTimestamp?: string | null;
  sourceRef?: string;
  metadata?: VideoMetadataSnapshot;
}

export interface TakeoutHistoryFilter {
  channelIds: ReadonlySet<string>;
  videoIds: ReadonlySet<string>;
}

export interface TakeoutHistoryFilterSummary {
  totalEntries: number;
  matchedByChannel: number;
  matchedByKnownVideo: number;
  skippedOutsideScope: number;
  skippedMissingChannel: number;
}

export interface ImportPayload {
  method: ImportMethod;
  scope: string;
  rows: NormalizedImportRow[];
  filterSummary?: TakeoutHistoryFilterSummary;
  isCapped?: boolean;
  cappedReason?: string;
  missingPagesReason?: string;
  interrupted?: boolean;
  errorMessage?: string;
}

export interface ImportPreview {
  method: ImportMethod;
  scope: string;
  outcome: ImportOutcome;
  isCapped: boolean;
  filterSummary?: TakeoutHistoryFilterSummary;
  proposedAdditions: NormalizedImportRow[];
  matches: NormalizedImportRow[];
  potentialConflictVideoIds: string[];
  excludedVideoIds: string[];
  problems: ImportProblem[];
  errorMessage?: string;
}

function normalizePositiveDurationSeconds(value?: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Parse YouTube ISO-8601 duration (e.g. "PT1H2M30S", "PT15M", "PT45S") into seconds.
 */
export function parseIsoDurationSeconds(iso?: string | null): number | null {
  if (!iso) return null;
  const match = iso.match(/^P(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!match) return null;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  return normalizePositiveDurationSeconds(days * 86400 + hours * 3600 + minutes * 60 + seconds);
}

/**
 * Parse "MM:SS" or "H:MM:SS" duration strings from YouTube page DOM.
 */
export function parseClockDurationSeconds(text?: string | null): number | null {
  if (!text) return null;
  const duration = text.trim();
  if (!/^\d+(?::[0-5]\d)?:[0-5]\d$/.test(duration)) return null;
  const seconds = duration.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return normalizePositiveDurationSeconds(seconds);
}

const FAST_WATCH_URL_RE = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})(?:&|$)/;

export function extractYouTubeVideoId(urlOrId: string): string | null {
  const trimmed = urlOrId.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const fastMatch = trimmed.match(FAST_WATCH_URL_RE);
  if (fastMatch?.[1]) return fastMatch[1];
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname === 'youtu.be') {
      const seg = u.pathname.replace(/^\//, '').split('/')[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }
    if (u.hostname !== 'youtube.com' && !u.hostname.endsWith('.youtube.com')) return null;
    const v = u.searchParams.get('v');
    if (u.pathname === '/watch' && v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const shorts = u.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{11})\/?$/);
    if (shorts?.[1]) return shorts[1];
  } catch {
    // ignore invalid URL
  }
  return null;
}

export function makeEvidenceId(
  videoId: string,
  method: ImportMethod,
  eventType: EvidenceEventType,
  normalizedIso: string | undefined,
  sourceRef: string | undefined,
): string {
  return `ev:${videoId}:${method}:${eventType}:${normalizedIso ?? 'undated'}:${sourceRef ?? ''}`;
}

// --- Source 1: Google Takeout Watch History JSON ---

export interface TakeoutHistoryEntry {
  header?: string;
  title?: string;
  titleUrl?: string;
  subtitles?: Array<{ name?: string; url?: string }>;
  time?: string;
  durationSeconds?: number | null;
  audioLanguage?: string;
}

export function buildTakeoutHistoryFilter(state: TrackerState): TakeoutHistoryFilter {
  const channelIds = new Set<string>();
  for (const ch of Object.values(state.channels)) {
    if (ch.language.trim()) channelIds.add(ch.channelId);
  }
  const videoIds = new Set<string>();
  for (const ev of Object.values(state.evidenceById)) {
    videoIds.add(ev.videoId);
  }
  return { channelIds, videoIds };
}

export function parseTakeoutHistoryJson(
  rawJson: string,
  scope = 'Takeout watch-history.json',
  filter?: TakeoutHistoryFilter,
): ImportPayload {
  if (filter && filter.channelIds.size === 0 && filter.videoIds.size === 0) {
    return {
      method: 'takeout_history',
      scope,
      rows: [],
      errorMessage:
        'Set up at least one tracked channel (with a language) or import a playlist before importing watch history.',
    };
  }

  let entries: TakeoutHistoryEntry[];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) {
      return {
        method: 'takeout_history',
        scope,
        rows: [],
        errorMessage: 'Takeout history JSON must be an array.',
      };
    }
    entries = parsed;
  } catch (err) {
    return {
      method: 'takeout_history',
      scope,
      rows: [],
      errorMessage: `Failed to parse Takeout JSON: ${(err as Error).message}`,
    };
  }

  const rows: NormalizedImportRow[] = [];
  let invalidEntryCount = 0;
  let matchedByChannel = 0;
  let matchedByKnownVideo = 0;
  let skippedOutsideScope = 0;
  let skippedMissingChannel = 0;

  for (const entry of entries) {
    if (
      !entry || typeof entry !== 'object' || Array.isArray(entry) ||
      (entry.title != null && typeof entry.title !== 'string') ||
      (entry.titleUrl != null && typeof entry.titleUrl !== 'string') ||
      (entry.time != null && typeof entry.time !== 'string')
    ) {
      invalidEntryCount += 1;
      continue;
    }
    const url = entry.titleUrl ?? '';
    const videoId = extractYouTubeVideoId(url);
    const subtitle = entry.subtitles?.[0];
    const channelUrl = typeof subtitle?.url === 'string' ? subtitle.url : '';
    const channelId = extractChannelIdFromUrl(channelUrl) ?? undefined;

    if (filter) {
      const byChannel = Boolean(channelId && filter.channelIds.has(channelId));
      const byKnownVideo = Boolean(videoId && filter.videoIds.has(videoId));
      if (!byChannel && !byKnownVideo) {
        skippedOutsideScope += 1;
        if (!channelId) skippedMissingChannel += 1;
        continue;
      }
      if (byChannel) matchedByChannel += 1;
      else matchedByKnownVideo += 1;
    }

    const rawTitle = (entry.title ?? '').replace(/^Watched\s+/i, '').trim();
    const isDeleted =
      !videoId ||
      rawTitle === 'a video that has been removed' ||
      rawTitle === 'Deleted video' ||
      rawTitle === 'Private video';

    const resolvedId =
      videoId ?? `unresolvable:${rawTitle || 'unknown'}:${entry.time ?? 'undated'}:${rows.length}`;
    const durationSeconds = normalizePositiveDurationSeconds(entry.durationSeconds);
    const availability: VideoAvailability = isDeleted
      ? rawTitle.toLowerCase().includes('private')
        ? 'private'
        : 'deleted'
      : 'available';

    rows.push({
      videoId: resolvedId,
      eventType: 'watch_history',
      dateKind: entry.time ? 'recorded_watch' : 'unknown',
      rawTimestamp: entry.time ?? null,
      sourceRef: scope,
      metadata: {
        title: rawTitle || resolvedId,
        channelId,
        channelTitle: typeof subtitle?.name === 'string' ? subtitle.name : undefined,
        durationSeconds,
        durationSource: durationSeconds ? 'page_data' : 'unknown',
        audioLanguage: typeof entry.audioLanguage === 'string' ? entry.audioLanguage : undefined,
        languageUncertain: typeof entry.audioLanguage !== 'string' || !entry.audioLanguage,
        availability,
      },
    });
  }

  return {
    method: 'takeout_history',
    scope,
    rows,
    filterSummary: filter
      ? {
          totalEntries: entries.length,
          matchedByChannel,
          matchedByKnownVideo,
          skippedOutsideScope,
          skippedMissingChannel,
        }
      : undefined,
    errorMessage:
      invalidEntryCount > 0
        ? `Skipped ${invalidEntryCount} malformed/null Takeout history entr${invalidEntryCount === 1 ? 'y' : 'ies'}.`
        : undefined,
  };
}

// --- RFC-4180 CSV parser shared by Takeout CSV importers ---

function parseCsvRows(rawCsv: string): { rows: string[][]; errorMessage?: string } {
  const input = rawCsv.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let closedQuotedField = false;
  const malformed = () => ({
    rows: [],
    errorMessage: `Malformed quoted field in CSV record ${rows.length + 1}.`,
  });

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          closedQuotedField = true;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === ',') {
      row.push(field);
      field = '';
      closedQuotedField = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      closedQuotedField = false;
    } else if (closedQuotedField) {
      return malformed();
    } else if (ch === '"') {
      if (field.length > 0) return malformed();
      inQuotes = true;
    } else {
      field += ch;
    }
  }

  if (inQuotes) return malformed();
  if (field.length > 0 || row.length > 0 || closedQuotedField) {
    row.push(field);
    rows.push(row);
  }
  return { rows };
}

function normalizeCsvHeader(header: string): string {
  return header.trim().toLowerCase().replace(/\s+/g, ' ');
}

function isBlankCsvRow(row: string[]): boolean {
  return row.every((cell) => cell.trim() === '');
}

// --- Source 1b: Google Takeout Playlist / Liked Videos CSV ---

export interface TakeoutPlaylistCsvOptions {
  kind?: 'playlist' | 'likes';
  scope?: string;
}

const TAKEOUT_PLAYLIST_TIMESTAMP_HEADERS = new Set([
  'playlist video creation timestamp',
  'video creation timestamp',
  'time added',
  'timestamp',
]);

export function parseTakeoutPlaylistCsv(
  rawCsv: string,
  options: TakeoutPlaylistCsvOptions = {},
): ImportPayload {
  const kind = options.kind ?? 'playlist';
  const method: ImportMethod = kind === 'likes' ? 'takeout_likes' : 'takeout_playlist';
  const eventType: EvidenceEventType = kind === 'likes' ? 'like' : 'playlist_addition';
  const defaultDateKind: DateKind =
    kind === 'likes' ? 'assumed_completion_like' : 'assumed_completion_playlist';
  const defaultScope = kind === 'likes' ? 'Takeout Liked videos.csv' : 'Takeout playlist CSV';

  const { rows: parsedRows, errorMessage } = parseCsvRows(rawCsv);
  let headerIndex = -1;
  let videoIdCol = -1;
  let timestampCol = -1;
  let detectedPlaylistId: string | undefined;

  for (let i = 0; i < parsedRows.length; i += 1) {
    const row = parsedRows[i]!;
    if (isBlankCsvRow(row)) continue;
    const headers = row.map(normalizeCsvHeader);
    const idIdx = headers.indexOf('video id');
    if (idIdx !== -1) {
      headerIndex = i;
      videoIdCol = idIdx;
      timestampCol = headers.findIndex((h) => TAKEOUT_PLAYLIST_TIMESTAMP_HEADERS.has(h));
      break;
    }
    const playlistIdIdx = headers.indexOf('playlist id');
    if (playlistIdIdx !== -1 && i + 1 < parsedRows.length) {
      const nextRow = parsedRows[i + 1]!;
      const value = nextRow[playlistIdIdx]?.trim();
      if (value) detectedPlaylistId = value;
    }
  }

  const scope = options.scope?.trim() || (detectedPlaylistId ? `Takeout playlist ${detectedPlaylistId}` : defaultScope);
  if (errorMessage || headerIndex === -1) {
    return {
      method,
      scope,
      rows: [],
      errorMessage: errorMessage ?? 'Takeout playlist CSV must include a "Video ID" header column.',
    };
  }

  const rows: NormalizedImportRow[] = [];
  let invalidRowCount = 0;

  for (let i = headerIndex + 1; i < parsedRows.length; i += 1) {
    const row = parsedRows[i]!;
    if (isBlankCsvRow(row)) continue;
    const rawId = row[videoIdCol]?.trim() ?? '';
    const videoId = extractYouTubeVideoId(rawId);
    if (!videoId) {
      invalidRowCount += 1;
      continue;
    }
    const rawTimestamp = timestampCol !== -1 ? (row[timestampCol]?.trim() || null) : null;
    rows.push({
      videoId,
      eventType,
      dateKind: rawTimestamp ? defaultDateKind : 'unknown',
      rawTimestamp,
      sourceRef: detectedPlaylistId ?? scope,
    });
  }

  return {
    method,
    scope,
    rows,
    errorMessage:
      invalidRowCount > 0
        ? `Skipped ${invalidRowCount} malformed Takeout playlist row${invalidRowCount === 1 ? '' : 's'}.`
        : undefined,
  };
}

// --- Source 1c: Google Takeout Subscriptions CSV ---

export interface TakeoutSubscriptionChannel {
  channelId: string;
  channelTitle?: string;
  channelUrl?: string;
}

export interface TakeoutSubscriptionsPayload {
  scope: string;
  channels: TakeoutSubscriptionChannel[];
  skippedCount: number;
  errorMessage?: string;
}

export interface TakeoutSubscriptionsPreview {
  scope: string;
  newChannels: TakeoutSubscriptionChannel[];
  existingChannels: TakeoutSubscriptionChannel[];
  updatedTitleCount: number;
  skippedCount: number;
  errorMessage?: string;
}

export interface TakeoutSubscriptionSelection {
  channelId: string;
  language?: string;
}

export interface ApplyTakeoutSubscriptionsOptions {
  /**
   * When provided, only the selected channel IDs present in the payload are imported/updated.
   * Each selection may also provide a language code to assign to that channel.
   */
  selections?: TakeoutSubscriptionSelection[];
  /**
   * Whether a newly assigned/changed language applies to existing videos on that channel (default true).
   */
  applyLanguageToExisting?: boolean;
  /**
   * Existing op-log entries used to compute causal `baseHlc` for `set_channel_language` ops.
   */
  existingOps?: OpEnvelope[];
  nowIso?: string;
}

export function extractYouTubeChannelId(urlOrId?: string): string | null {
  if (!urlOrId) return null;
  const input = urlOrId.trim();
  let channelId = input;
  if (input.includes('/')) {
    try {
      const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
      if (url.hostname !== 'youtube.com' && !url.hostname.endsWith('.youtube.com')) return null;
      channelId = url.pathname.match(/^\/channel\/([^/]+)/)?.[1] ?? '';
    } catch {
      return null;
    }
  }
  return /^UC[a-zA-Z0-9_-]{22}$/.test(channelId) ? channelId : null;
}

function extractChannelIdFromUrl(url?: string): string | null {
  if (!url) return null;
  const match = url.trim().match(/\/channel\/([^/?#]+)/);
  return match?.[1] ?? null;
}

export function parseTakeoutSubscriptionsCsv(
  rawCsv: string,
  scope = 'Takeout subscriptions.csv',
): TakeoutSubscriptionsPayload {
  const { rows: parsedRows, errorMessage } = parseCsvRows(rawCsv);
  let headerIndex = -1;
  let idCol = -1;
  let urlCol = -1;
  let titleCol = -1;

  for (let i = 0; i < parsedRows.length; i += 1) {
    const row = parsedRows[i]!;
    if (isBlankCsvRow(row)) continue;
    const headers = row.map(normalizeCsvHeader);
    const foundId = headers.indexOf('channel id');
    const foundUrl = headers.indexOf('channel url');
    if (foundId !== -1 || foundUrl !== -1) {
      headerIndex = i;
      idCol = foundId;
      urlCol = foundUrl;
      titleCol = headers.indexOf('channel title');
      break;
    }
  }

  if (errorMessage || headerIndex === -1) {
    return {
      scope,
      channels: [],
      skippedCount: 0,
      errorMessage: errorMessage ?? 'Takeout subscriptions CSV must include a "Channel Id" or "Channel Url" header column.',
    };
  }

  const byId = new Map<string, TakeoutSubscriptionChannel>();
  let skippedCount = 0;

  for (let i = headerIndex + 1; i < parsedRows.length; i += 1) {
    const row = parsedRows[i]!;
    if (isBlankCsvRow(row)) continue;
    const rawUrl = urlCol !== -1 ? row[urlCol]?.trim() : undefined;
    const rawId = idCol !== -1 ? row[idCol]?.trim() : '';
    const channelId = rawId || extractChannelIdFromUrl(rawUrl) || '';
    if (!channelId) {
      skippedCount += 1;
      continue;
    }
    const rawTitle = titleCol !== -1 ? row[titleCol]?.trim() : undefined;
    const existing = byId.get(channelId);
    if (!existing) {
      byId.set(channelId, {
        channelId,
        channelTitle: rawTitle || undefined,
        channelUrl: rawUrl || undefined,
      });
    } else if (!existing.channelTitle && rawTitle) {
      existing.channelTitle = rawTitle;
    }
  }

  return {
    scope,
    channels: [...byId.values()],
    skippedCount,
    errorMessage:
      skippedCount > 0
        ? `Skipped ${skippedCount} malformed Takeout subscription row${skippedCount === 1 ? '' : 's'}.`
        : undefined,
  };
}

function inspectTakeoutSubscriptions(
  state: TrackerState,
  payload: TakeoutSubscriptionsPayload,
) {
  const newChannels: TakeoutSubscriptionChannel[] = [];
  const existingChannels: TakeoutSubscriptionChannel[] = [];
  let updatedTitleCount = 0;

  const inspected = payload.channels.map((subscription) => {
    const { channelId, channelTitle } = subscription;
    const existing = Object.hasOwn(state.channels, channelId) ? state.channels[channelId] : undefined;
    const titleChanged = Boolean(channelTitle && channelTitle !== existing?.channelTitle);
    if (existing) {
      existingChannels.push(subscription);
      if (titleChanged) updatedTitleCount += 1;
    } else {
      newChannels.push(subscription);
    }
    return { subscription, existing, titleChanged };
  });

  const preview: TakeoutSubscriptionsPreview = {
    scope: payload.scope,
    newChannels,
    existingChannels,
    updatedTitleCount,
    skippedCount: payload.skippedCount,
    errorMessage: payload.errorMessage,
  };
  return { preview, inspected };
}

export function previewTakeoutSubscriptions(
  state: TrackerState,
  payload: TakeoutSubscriptionsPayload,
): TakeoutSubscriptionsPreview {
  return inspectTakeoutSubscriptions(state, payload).preview;
}

type SubscriptionChange = Extract<OpPayload, { type: 'set_channel_language' | 'upsert_channel_subscription' }>;

function applyTakeoutSubscriptionsInternal(
  state: TrackerState,
  payload: TakeoutSubscriptionsPayload,
  nowIsoOrOptions?: string | ApplyTakeoutSubscriptionsOptions,
) {
  const options = typeof nowIsoOrOptions === 'string' ? { nowIso: nowIsoOrOptions } : (nowIsoOrOptions ?? {});
  const nowIso = options.nowIso ?? new Date().toISOString();
  const applyToExisting = options.applyLanguageToExisting ?? true;
  const { preview, inspected } = inspectTakeoutSubscriptions(state, payload);

  const candidates = inspected.map((entry) => ({ ...entry, language: '' }));
  let selected = candidates;
  if (options.selections !== undefined) {
    const byId = new Map(candidates.map((entry) => [entry.subscription.channelId, entry]));
    const selections = new Map(options.selections.map(({ channelId, language }) => [channelId, language?.trim() ?? '']));
    selected = [];
    for (const [channelId, language] of selections) {
      const candidate = byId.get(channelId);
      if (candidate) selected.push({ ...candidate, language });
    }
  }

  let addedCount = 0;
  let updatedCount = 0;
  const changes: SubscriptionChange[] = [];
  const changedChannels: ChannelConfig[] = [];
  const subscriptionUpdates: ChannelConfig[] = [];
  const languageUpdates: ChannelConfig[] = [];

  for (const { subscription, existing, titleChanged, language } of selected) {
    const { channelId, channelTitle } = subscription;
    const update = { channelId, channelTitle, updatedAt: nowIso };
    const merged = mergeChannelSubscription(update, existing);
    if (language && language !== existing?.language) {
      const channel = { ...update, channelTitle: titleChanged ? channelTitle : undefined, language };
      changes.push({ type: 'set_channel_language', channel, applyToExisting });
      languageUpdates.push(channel);
      changedChannels.push({ ...merged, channelTitle: channel.channelTitle ?? existing?.channelTitle, language });
    } else if (!existing || titleChanged) {
      changes.push({ type: 'upsert_channel_subscription', subscription: update });
      subscriptionUpdates.push(merged);
      changedChannels.push(merged);
    } else {
      continue;
    }
    if (existing) updatedCount += 1;
    else addedCount += 1;
  }

  const withSubscriptions = subscriptionUpdates.length === 0 ? state : {
    ...state,
    channels: {
      ...state.channels,
      ...Object.fromEntries(subscriptionUpdates.map((channel) => [channel.channelId, channel])),
    },
  };
  const nextState = applyChannelLanguageChanges(withSubscriptions, languageUpdates, applyToExisting);
  return {
    result: { state: nextState, preview, addedCount, updatedCount, changedChannels },
    changes,
    existingOps: options.existingOps ?? [],
  };
}

export function applyTakeoutSubscriptions(
  state: TrackerState,
  payload: TakeoutSubscriptionsPayload,
  nowIsoOrOptions?: string | ApplyTakeoutSubscriptionsOptions,
) {
  return applyTakeoutSubscriptionsInternal(state, payload, nowIsoOrOptions).result;
}

export function applyTakeoutSubscriptionsWithOps(
  state: TrackerState,
  payload: TakeoutSubscriptionsPayload,
  makeOp: (payload: OpPayload) => OpEnvelope,
  nowIsoOrOptions?: string | ApplyTakeoutSubscriptionsOptions,
) {
  const { result, changes, existingOps } = applyTakeoutSubscriptionsInternal(state, payload, nowIsoOrOptions);
  const ops = changes.map((change) => makeOp(change.type === 'set_channel_language'
    ? { ...change, baseHlc: getLatestFieldHlc(existingOps, 'channel', change.channel.channelId, 'language') }
    : change));
  return { ...result, ops };
}

// --- Source 2: YouTube Data API (videos.list myRating=like|dislike) ---

export interface YouTubeApiVideoItem {
  id: string;
  snippet?: {
    title?: string;
    channelId?: string;
    channelTitle?: string;
    publishedAt?: string;
    defaultAudioLanguage?: string;
    defaultLanguage?: string;
  };
  contentDetails?: {
    duration?: string;
  };
  /** Optional verified rating timestamp (e.g. from playlistItems.list snippet.publishedAt for likes). */
  ratingTimestamp?: string | null;
}

export interface YouTubeApiRatingsResponse {
  rating: 'like' | 'dislike';
  items: YouTubeApiVideoItem[];
  totalResults?: number;
  nextPageToken?: string;
  interrupted?: boolean;
  errorMessage?: string;
}

export const YOUTUBE_MY_RATING_CAP = 1000;

export function parseYouTubeApiRatings(
  response: YouTubeApiRatingsResponse,
  scope?: string,
): ImportPayload {
  const isLike = response.rating === 'like';
  const method: ImportMethod = isLike ? 'youtube_api_likes' : 'youtube_api_dislikes';
  const eventType: EvidenceEventType = isLike ? 'like' : 'dislike';
  const isCapped =
    (typeof response.totalResults === 'number' && response.totalResults > YOUTUBE_MY_RATING_CAP) ||
    response.items.length >= YOUTUBE_MY_RATING_CAP;
  const missingPages = response.items.length < YOUTUBE_MY_RATING_CAP && (
    Boolean(response.nextPageToken) ||
    (typeof response.totalResults === 'number' && response.items.length < response.totalResults)
  );

  const rows: NormalizedImportRow[] = response.items.map((item) => {
    const durationSeconds = parseIsoDurationSeconds(item.contentDetails?.duration);
    const audioLang = item.snippet?.defaultAudioLanguage ?? item.snippet?.defaultLanguage;
    // Never treat snippet.publishedAt as a watch/like/dislike date!
    const hasVerifiedRatingDate = Boolean(item.ratingTimestamp);
    const dateKind: DateKind = hasVerifiedRatingDate
      ? isLike
        ? 'assumed_completion_like'
        : 'assumed_completion_dislike'
      : 'unknown';

    return {
      videoId: item.id,
      eventType,
      dateKind,
      rawTimestamp: item.ratingTimestamp ?? null,
      sourceRef: scope ?? `youtube_api:${response.rating}`,
      metadata: {
        title: item.snippet?.title ?? item.id,
        channelId: item.snippet?.channelId,
        channelTitle: item.snippet?.channelTitle,
        durationSeconds,
        durationSource: durationSeconds ? 'api' : 'unknown',
        audioLanguage: audioLang,
        languageUncertain: !item.snippet?.defaultAudioLanguage,
        availability: 'available',
        publishedAt: item.snippet?.publishedAt,
      },
    };
  });

  return {
    method,
    scope: scope ?? `YouTube API (${response.rating}s)`,
    rows,
    isCapped,
    cappedReason: isCapped
      ? `YouTube videos.list myRating=${response.rating} is capped at the most recent ${YOUTUBE_MY_RATING_CAP} videos.`
      : undefined,
    missingPagesReason: missingPages
      ? 'This ratings export is missing pages. Include the remaining API pages to import all available ratings.'
      : undefined,
    interrupted: response.interrupted,
    errorMessage: response.errorMessage,
  };
}

// --- Source 3: Browser Extension DOM Scrape (History or Likes) ---

export interface ExtensionScrapedVideo {
  videoId: string;
  title?: string;
  channelId?: string;
  channelTitle?: string;
  durationText?: string;
  durationSeconds?: number | null;
  timestamp?: string | null;
  audioLanguage?: string;
  unavailable?: boolean;
}

export function parseExtensionScrape(
  kind: 'history' | 'likes',
  items: ExtensionScrapedVideo[],
  scope = `Browser extension (${kind})`,
): ImportPayload {
  const method: ImportMethod = kind === 'history' ? 'extension_history' : 'extension_likes';
  const eventType: EvidenceEventType = kind === 'history' ? 'watch_history' : 'like';
  const rows: NormalizedImportRow[] = items.map((item) => {
    const durationSeconds =
      normalizePositiveDurationSeconds(item.durationSeconds) ??
      parseClockDurationSeconds(item.durationText);
    const dateKind: DateKind = item.timestamp
      ? kind === 'history'
        ? 'recorded_watch'
        : 'assumed_completion_like'
      : 'unknown';
    return {
      videoId: item.videoId,
      eventType,
      dateKind,
      rawTimestamp: item.timestamp ?? null,
      sourceRef: scope,
      metadata: {
        title: item.title ?? item.videoId,
        channelId: item.channelId,
        channelTitle: item.channelTitle,
        durationSeconds,
        durationSource: (durationSeconds ? 'page_data' : 'unknown') as DurationSource,
        audioLanguage: item.audioLanguage,
        languageUncertain: !item.audioLanguage,
        availability: item.unavailable ? 'unavailable' : 'available',
      },
    };
  });

  return { method, scope, rows };
}

// --- Source 4: Dedicated Public Playlist ---

export interface PublicPlaylistItem {
  videoId: string;
  title?: string;
  channelId?: string;
  channelTitle?: string;
  addedAt?: string | null;
  durationSeconds?: number | null;
  audioLanguage?: string;
  availability?: VideoAvailability;
}

export function parsePublicPlaylist(
  playlistId: string,
  items: PublicPlaylistItem[],
): ImportPayload {
  const scope = `Public playlist ${playlistId}`;
  const rows: NormalizedImportRow[] = items.map((item) => {
    const durationSeconds = normalizePositiveDurationSeconds(item.durationSeconds);
    return {
      videoId: item.videoId,
      eventType: 'playlist_addition',
      dateKind: item.addedAt ? 'assumed_completion_playlist' : 'unknown',
      rawTimestamp: item.addedAt ?? null,
      sourceRef: playlistId,
      metadata: {
        title: item.title ?? item.videoId,
        channelId: item.channelId,
        channelTitle: item.channelTitle,
        durationSeconds,
        durationSource: durationSeconds ? 'playlist' : 'unknown',
        audioLanguage: item.audioLanguage,
        languageUncertain: !item.audioLanguage,
        availability: item.availability ?? 'available',
      },
    };
  });
  return { method: 'public_playlist', scope, rows };
}

// --- Preview & Apply ---

function prepareImport(state: TrackerState, payload: ImportPayload, batchId: string, nowIso: string) {
  const problems: ImportProblem[] = [];
  if (payload.errorMessage) {
    problems.push({ code: 'parse_error', message: payload.errorMessage });
  }
  if (payload.interrupted) {
    problems.push({ code: 'interrupted', message: 'Import was interrupted before completion.' });
  }
  if (payload.isCapped) {
    problems.push({
      code: 'api_limit_capped',
      message: payload.cappedReason ?? 'Source result count is capped and may be incomplete.',
    });
  }
  if (payload.missingPagesReason) {
    problems.push({ code: 'api_pages_missing', message: payload.missingPagesReason });
  }

  const proposedAdditions: NormalizedImportRow[] = [];
  const matches: NormalizedImportRow[] = [];
  const excludedVideoIds = new Set<string>();
  const nextEvidence: Record<string, EvidenceRecord> = { ...state.evidenceById };
  const addedVideoIds = new Set<string>();
  let nextOrder = state.nextImportOrder;

  const timedRows = payload.rows.map((row) => ({ row, parsedTs: parseTimestampInfo(row.rawTimestamp) }));
  for (const { row, parsedTs } of timedRows) {
    const evId = makeEvidenceId(
      row.videoId,
      payload.method,
      row.eventType,
      parsedTs?.iso,
      row.sourceRef,
    );

    if (state.videoOverrides[row.videoId]?.excluded) {
      excludedVideoIds.add(row.videoId);
    }

    if (nextEvidence[evId]) {
      matches.push(row);
      nextEvidence[evId] = mergeEvidenceMetadata(nextEvidence[evId]!, row.metadata);
    } else {
      proposedAdditions.push(row);
      addedVideoIds.add(row.videoId);
      nextEvidence[evId] = {
        id: evId,
        videoId: row.videoId,
        method: payload.method,
        eventType: row.eventType,
        dateKind: parsedTs ? row.dateKind : 'unknown',
        timestamp: parsedTs?.iso,
        rawDateText: row.rawTimestamp ?? undefined,
        hasTimeZone: parsedTs?.hasTimeZone ?? false,
        originalOffset: parsedTs?.originalOffset,
        importedAt: nowIso,
        importOrder: nextOrder++,
        importBatchId: batchId,
        sourceRef: row.sourceRef,
        metadata: row.metadata,
      };
    }
  }

  const projectedLibrary = new Map(
    projectLibrary({ ...state, evidenceById: nextEvidence }).map((item) => [item.videoId, item]),
  );
  for (const { row, parsedTs } of timedRows) {
    const projectedItem = projectedLibrary.get(row.videoId);
    // Check metadata / availability problems
    const avail = row.metadata?.availability ?? 'available';
    if (avail === 'deleted') {
      problems.push({
        code: 'deleted_video',
        videoId: row.videoId,
        message: `Video ${row.videoId} is deleted; metadata missing.`,
      });
    } else if (avail !== 'available') {
      problems.push({
        code: 'unavailable_video',
        videoId: row.videoId,
        message: `Video ${row.videoId} is ${avail}; not counted as zero.`,
      });
    }

    if (projectedItem?.creditedDurationSeconds == null) {
      problems.push({
        code: 'missing_duration',
        videoId: row.videoId,
        message: `Missing duration for ${row.videoId}.`,
      });
    }

    if (!parsedTs) {
      problems.push({
        code: 'missing_date',
        videoId: row.videoId,
        message: `Missing or invalid event date for ${row.videoId}.`,
      });
    } else if (!parsedTs.hasTimeZone) {
      problems.push({
        code: 'uncertain_timezone',
        videoId: row.videoId,
        message: `Timestamp for ${row.videoId} has no time zone offset.`,
      });
    }

    if (!projectedItem?.language) {
      problems.push({
        code: 'missing_language',
        videoId: row.videoId,
        message: `Missing language for ${row.videoId}.`,
      });
    }
  }

  const potentialConflictVideoIds = [...projectedLibrary.values()]
    .filter((item) => addedVideoIds.has(item.videoId) && item.status === 'pending_review')
    .map((item) => item.videoId);

  let outcome: ImportOutcome = 'complete';
  if (payload.errorMessage && payload.rows.length === 0) {
    outcome = 'failed';
  } else if (
    payload.errorMessage ||
    payload.interrupted ||
    payload.isCapped ||
    payload.missingPagesReason ||
    problems.some((p) => p.code === 'deleted_video' || p.code === 'unavailable_video' || p.code === 'missing_duration')
  ) {
    outcome = 'partial';
  }

  const preview: ImportPreview = {
    method: payload.method,
    scope: payload.scope,
    outcome,
    isCapped: Boolean(payload.isCapped),
    filterSummary: payload.filterSummary,
    proposedAdditions,
    matches,
    potentialConflictVideoIds,
    excludedVideoIds: [...excludedVideoIds],
    problems,
    errorMessage: payload.errorMessage,
  };
  return { preview, nextEvidence, nextOrder };
}

export function previewImport(state: TrackerState, payload: ImportPayload): ImportPreview {
  return prepareImport(state, payload, '', '').preview;
}

export function applyImport(
  state: TrackerState,
  payload: ImportPayload,
  nowIso = new Date().toISOString(),
): { state: TrackerState; batch: ImportBatchRecord; preview: ImportPreview } {
  const batchId = `batch-${state.deviceId}-${nowIso}-${state.importBatches.length + 1}`;
  const { preview, nextEvidence, nextOrder } = prepareImport(state, payload, batchId, nowIso);

  const batch: ImportBatchRecord = {
    id: batchId,
    method: payload.method,
    scope: payload.scope,
    startedAt: nowIso,
    completedAt: preview.outcome === 'failed' ? undefined : nowIso,
    outcome: preview.outcome,
    isCapped: preview.isCapped,
    addedCount: preview.proposedAdditions.length,
    matchedCount: preview.matches.length,
    problemCount: preview.problems.length,
    problems: preview.problems,
    errorMessage: preview.errorMessage,
  };

  const nextState: TrackerState = {
    ...state,
    nextImportOrder: nextOrder,
    evidenceById: nextEvidence,
    importBatches: [...state.importBatches, batch],
  };

  return { state: nextState, batch, preview };
}

export function applyImportWithOps(
  state: TrackerState,
  payload: ImportPayload,
  makeOp: (payload: OpPayload) => OpEnvelope,
) {
  const imported = applyImport(state, payload);
  const ops: OpEnvelope[] = [];
  for (const [id, evidence] of Object.entries(imported.state.evidenceById)) {
    if (state.evidenceById[id] !== evidence) ops.push(makeOp({ type: 'add_evidence', evidence }));
  }
  ops.push(makeOp({ type: 'record_import_batch', batch: imported.batch }));
  return { ...imported, ops };
}
