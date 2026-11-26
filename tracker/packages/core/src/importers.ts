import { projectLibrary } from './engine.ts';
import { mergeEvidenceMetadata } from './evidence.ts';
import type { OpEnvelope, OpPayload } from './oplog.ts';
import { parseTimestampInfo } from './time.ts';
import type {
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

export interface ImportPayload {
  method: ImportMethod;
  scope: string;
  rows: NormalizedImportRow[];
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
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2] ?? 0);
  const seconds = Number(match[3] ?? 0);
  return normalizePositiveDurationSeconds(hours * 3600 + minutes * 60 + seconds);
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

export function extractYouTubeVideoId(urlOrId: string): string | null {
  const trimmed = urlOrId.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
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

export function parseTakeoutHistoryJson(rawJson: string, scope = 'Takeout watch-history.json'): ImportPayload {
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
    const rawTitle = (entry.title ?? '').replace(/^Watched\s+/i, '').trim();
    const isDeleted =
      !videoId ||
      rawTitle === 'a video that has been removed' ||
      rawTitle === 'Deleted video' ||
      rawTitle === 'Private video';

    const resolvedId =
      videoId ?? `unresolvable:${rawTitle || 'unknown'}:${entry.time ?? 'undated'}:${rows.length}`;
    const subtitle = entry.subtitles?.[0];
    const durationSeconds = normalizePositiveDurationSeconds(entry.durationSeconds);
    const channelUrl = typeof subtitle?.url === 'string' ? subtitle.url : '';
    const channelIdMatch = channelUrl.match(/\/channel\/([^/?#]+)/);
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
        channelId: channelIdMatch?.[1],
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
    errorMessage:
      invalidEntryCount > 0
        ? `Skipped ${invalidEntryCount} malformed/null Takeout history entr${invalidEntryCount === 1 ? 'y' : 'ies'}.`
        : undefined,
  };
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

  const existingLibrary = new Map(projectLibrary(state).map((i) => [i.videoId, i]));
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

    const existingItem = existingLibrary.get(row.videoId);

    if (existingItem?.excluded) {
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
