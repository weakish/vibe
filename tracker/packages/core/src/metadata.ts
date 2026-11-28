import { projectLibrary } from './engine.ts';
import { extractYouTubeChannelId, parseIsoDurationSeconds } from './importers.ts';
import type { OpEnvelope, OpPayload } from './oplog.ts';
import type {
  ActiveMetadataProviderKind,
  MetadataProviderConfig,
  MetadataProviderKind,
  TrackerState,
  VideoAvailability,
  VideoMetadataSnapshot,
  YouTubeJsMode,
} from './types.ts';

export type PublicMetadataProviderKind = 'piped' | 'invidious';

export interface PublicMetadataInstance {
  url: string;
  name: string;
  region?: string;
}

export const DEFAULT_PIPED_INSTANCE_URL = 'https://pipedapi.kavin.rocks';
export const DEFAULT_INVIDIOUS_INSTANCE_URL = 'https://inv.nadeko.net';

// https://github.com/TeamPiped/documentation/blob/main/content/docs/public-instances/index.md
export const PUBLIC_PIPED_INSTANCES: readonly PublicMetadataInstance[] = [
  { url: DEFAULT_PIPED_INSTANCE_URL, name: 'kavin.rocks (Official)', region: 'Global' },
  { url: 'https://pipedapi.ducks.party', name: 'ducks.party', region: 'NL' },
  { url: 'https://api.piped.private.coffee', name: 'private.coffee', region: 'AT' },
];

// https://docs.invidious.io/instances/ and https://www.chocolatemoo53.com/faq/
export const PUBLIC_INVIDIOUS_INSTANCES: readonly PublicMetadataInstance[] = [
  { url: DEFAULT_INVIDIOUS_INSTANCE_URL, name: 'inv.nadeko.net', region: 'CL' },
  { url: 'https://yt.chocolatemoo53.com', name: 'yt.chocolatemoo53.com', region: 'US' },
  { url: 'https://eu.yt.chocolatemoo53.com', name: 'eu.yt.chocolatemoo53.com', region: 'FR' },
];

export function getPublicMetadataInstances(
  provider: PublicMetadataProviderKind,
): readonly PublicMetadataInstance[] {
  return provider === 'piped' ? PUBLIC_PIPED_INSTANCES : PUBLIC_INVIDIOUS_INSTANCES;
}

export const DEFAULT_METADATA_PROXY_URL = 'http://127.0.0.1:8787';
export const YOUTUBE_DATA_API_VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
export const METADATA_PROXY_BATCH_SIZE = 100;
export const PUBLIC_INSTANCE_DEFAULT_CONCURRENCY = 1;
export const PUBLIC_INSTANCE_DEFAULT_DELAY_MS = 3000;
export const YOUTUBE_JS_DEFAULT_CONCURRENCY = 2;

export function estimateMetadataFetchMs(
  provider: MetadataProviderKind,
  videoCount: number,
  options?: { requestDelayMs?: number },
): number {
  if (videoCount <= 1) return 0;
  if (provider !== 'piped' && provider !== 'invidious') return 0;
  const delayMs = resolveNonNegativeMs(options?.requestDelayMs, PUBLIC_INSTANCE_DEFAULT_DELAY_MS);
  return (videoCount - 1) * delayMs;
}

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_API_BATCH_SIZE = 50;
const DEFAULT_CONCURRENCY = 4;
const CIRCUIT_BREAKER_CONSECUTIVE_ERRORS = 3;
const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 8000;
const HEALTH_CHECK_VIDEO_ID = 'jNQXAC9IVRw'; // Me at the zoo
const HARD_STOP_ERROR_RE = /\bbot\b|\bcaptcha\b|LOGIN_REQUIRED|rate.?limit|too many requests|temporarily blocked|\bstatus code 429\b/i;

export type MetadataFetch = (
  input: string | URL,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    cache?: 'no-store';
  },
) => Promise<Response>;

// React Native declares its own AbortSignal type on RequestInit.
const defaultMetadataFetch: MetadataFetch = (input, init) => fetch(input, init as RequestInit | undefined);

function readMetadataJson(response: Response): Promise<unknown> {
  return response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
}

async function fetchMetadataJson(
  fetchImpl: MetadataFetch,
  input: string,
  signal?: AbortSignal,
  init?: Parameters<MetadataFetch>[1],
): Promise<{ response: Response; body: unknown } | undefined> {
  if (signal?.aborted) return;
  try {
    const response = await fetchImpl(input, signal ? { ...init, signal } : init);
    const body = await readMetadataJson(response);
    if (!signal?.aborted) return { response, body };
  } catch (error) {
    if (!signal?.aborted) throw error;
  }
}

export type MetadataInstanceHealthStatus = 'working' | 'not_working';

export interface MetadataInstanceHealthResult {
  provider: PublicMetadataProviderKind;
  url: string;
  status: MetadataInstanceHealthStatus;
  httpStatus?: number;
  latencyMs: number;
  error?: string;
  checkedAt: string;
}

export interface MetadataHealthCheckOptions {
  fetchImpl?: MetadataFetch;
  timeoutMs?: number;
  concurrency?: number;
}

export interface MetadataLookupProgress {
  completed: number;
  total: number;
}

export interface MetadataLookupOptions {
  fetchImpl?: MetadataFetch;
  concurrency?: number;
  requestDelayMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  onResult?: (result: MetadataLookupResult, progress: MetadataLookupProgress) => void | Promise<void>;
}

export interface MetadataLookupResult {
  videoId: string;
  metadata?: VideoMetadataSnapshot;
  error?: string;
  // A proxy client must stop even when the breaker trips at the end of a batch.
  stoppedEarly?: true;
}

export interface MetadataProvider {
  readonly kind: ActiveMetadataProviderKind;
  readonly label: string;
  fetchVideos(
    videoIds: string[],
    options?: MetadataLookupOptions,
  ): Promise<MetadataLookupResult[]>;
}

export interface YouTubeJsFormatLike {
  has_audio?: boolean;
  has_text?: boolean;
  language?: string | null;
  is_original?: boolean;
  audio_track?: {
    id?: string;
    display_name?: string;
    audio_is_default?: boolean;
  };
}

export interface YouTubeJsBasicInfoLike {
  basic_info?: {
    title?: string;
    channel_id?: string;
    author?: string;
    duration?: number;
    is_live?: boolean;
    is_upcoming?: boolean;
  };
  playability_status?: {
    status?: string;
    reason?: string;
  };
  streaming_data?: {
    adaptive_formats?: YouTubeJsFormatLike[];
  };
}

export interface YouTubeJsClientLike {
  getBasicInfo(videoId: string): Promise<YouTubeJsBasicInfoLike>;
}

export type YouTubeJsClientLoader = (options?: {
  fetchImpl?: MetadataFetch;
  signal?: AbortSignal;
}) => Promise<YouTubeJsClientLike>;

export function createDefaultMetadataProviderConfig(options?: {
  defaultYouTubeJsMode?: YouTubeJsMode;
  proxyUrl?: string;
}): MetadataProviderConfig {
  const proxyUrl = options?.proxyUrl ?? DEFAULT_METADATA_PROXY_URL;
  return {
    provider: 'none',
    youtubeApi: {
      mode: 'proxy',
      apiKey: '',
      proxyUrl,
    },
    piped: {
      instanceUrl: DEFAULT_PIPED_INSTANCE_URL,
    },
    invidious: {
      instanceUrl: DEFAULT_INVIDIOUS_INSTANCE_URL,
    },
    youtubeJs: {
      mode: options?.defaultYouTubeJsMode ?? 'direct',
      proxyUrl,
    },
  };
}

export function normalizeMetadataProviderConfig(
  config?: Partial<MetadataProviderConfig>,
  options?: { defaultYouTubeJsMode?: YouTubeJsMode; proxyUrl?: string },
): MetadataProviderConfig {
  const defaults = createDefaultMetadataProviderConfig(options);
  return {
    provider: config?.provider ?? defaults.provider,
    youtubeApi: {
      mode: config?.youtubeApi?.mode ?? defaults.youtubeApi.mode,
      apiKey: config?.youtubeApi?.apiKey ?? defaults.youtubeApi.apiKey,
      proxyUrl: config?.youtubeApi?.proxyUrl ?? defaults.youtubeApi.proxyUrl,
    },
    piped: {
      instanceUrl: config?.piped?.instanceUrl ?? defaults.piped.instanceUrl,
    },
    invidious: {
      instanceUrl: config?.invidious?.instanceUrl ?? defaults.invidious.instanceUrl,
    },
    youtubeJs: {
      mode: config?.youtubeJs?.mode ?? defaults.youtubeJs.mode,
      proxyUrl: config?.youtubeJs?.proxyUrl ?? defaults.youtubeJs.proxyUrl,
    },
  };
}

export function isValidYouTubeVideoId(videoId: string): boolean {
  return YOUTUBE_VIDEO_ID_RE.test(videoId.trim());
}

function normalizeHttpBaseUrl(raw: string | undefined, label: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    throw new Error(`${label} URL is required.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label} URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} URL must use http:// or https://.`);
  }
  if (/[?#]/.test(parsed.href)) {
    throw new Error(`${label} base URL cannot include a query or fragment.`);
  }
  return parsed.href.replace(/\/+$/, '');
}

export function normalizeMetadataInstanceUrl(provider: PublicMetadataProviderKind, url: string): string {
  return normalizeHttpBaseUrl(url, provider === 'piped' ? 'Piped instance' : 'Invidious instance');
}

export function metadataInstanceHealthKey(provider: PublicMetadataProviderKind, url: string): string {
  try {
    return `${provider}:${normalizeMetadataInstanceUrl(provider, url)}`;
  } catch {
    return `${provider}:${url.trim()}`;
  }
}

function metadataVideoUrl(provider: PublicMetadataProviderKind, baseUrl: string, videoId: string): string {
  const path = provider === 'piped' ? 'streams' : 'api/v1/videos';
  return `${baseUrl}/${path}/${encodeURIComponent(videoId)}`;
}

function normalizePositiveDurationSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function normalizeLanguageCode(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed ? trimmed : undefined;
}

function classifyAvailabilityFromReason(reason?: string | null): Exclude<VideoAvailability, 'available'> {
  const lower = (reason ?? '').toLowerCase();
  if (lower.includes('private')) return 'private';
  if (lower.includes('deleted') || lower.includes('removed') || lower.includes('terminated')) {
    return 'deleted';
  }
  return 'unavailable';
}

function dedupeVideoIds(videoIds: string[]): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of videoIds) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (isValidYouTubeVideoId(id)) valid.push(id);
    else invalid.push(id);
  }
  return { valid, invalid };
}

function unresolvableResults(invalidIds: string[]): MetadataLookupResult[] {
  return invalidIds.map((videoId) => unavailableResult(videoId, 'unresolvable'));
}

function unavailableResult(
  videoId: string,
  availability: Exclude<VideoAvailability, 'available'>,
  metadataSource?: ActiveMetadataProviderKind,
  fetchedAt?: string,
): MetadataLookupResult {
  return {
    videoId,
    metadata: {
      availability,
      durationSeconds: null,
      durationSource: 'unknown',
      ...(metadataSource ? { metadataSource } : {}),
      ...(fetchedAt ? { fetchedAt } : {}),
    },
  };
}

function isUnavailableResponse(status: number, reason: string): boolean {
  return status === 404 || (
    status < 500 && status !== 429 && /unavailable|private|deleted|removed/i.test(reason)
  );
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function isHardStopLookupError(status?: number, reason?: string): boolean {
  return status === 429 || Boolean(reason && HARD_STOP_ERROR_RE.test(reason));
}

function readPublicInstanceError(body: unknown): string | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const record = body as Record<string, unknown>;
  const messages = [record.message, record.error].filter(
    (value): value is string => typeof value === 'string' && Boolean(value.trim()),
  );
  return (messages.find((message) => isHardStopLookupError(undefined, message)) ?? messages[0])?.trim();
}

function publicInstanceLabel(provider: PublicMetadataProviderKind): string {
  return provider === 'piped' ? 'Piped' : 'Invidious';
}

function publicLookupFailure(
  provider: PublicMetadataProviderKind,
  videoId: string,
  response: Response,
  body: unknown,
  fetchedAt: string,
): { result: MetadataLookupResult; hardStop?: boolean } | undefined {
  const error = readPublicInstanceError(body);
  if (response.ok && !error && body && typeof body === 'object' && !Array.isArray(body)) return;
  const label = publicInstanceLabel(provider);
  const reason = error ?? (response.ok ? `Invalid ${label} API response` : `HTTP ${response.status}`);
  const hardStop = isHardStopLookupError(response.status, reason);
  if (!hardStop && !response.ok && isUnavailableResponse(response.status, reason)) {
    return { result: unavailableResult(videoId, classifyAvailabilityFromReason(reason), provider, fetchedAt) };
  }
  return { result: { videoId, error: `${label} error: ${reason}` }, hardStop };
}

function publicLookupResult(
  provider: PublicMetadataProviderKind,
  videoId: string,
  metadata: VideoMetadataSnapshot,
  isLive: boolean | undefined,
): { result: MetadataLookupResult } {
  if (
    isLive === true || metadata.title || metadata.channelId || metadata.channelTitle ||
    metadata.durationSeconds || metadata.audioLanguage || metadata.publishedAt
  ) {
    return { result: { videoId, metadata } };
  }
  return { result: { videoId, error: `Invalid ${publicInstanceLabel(provider)} API response` } };
}

function resolvePositiveInt(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function resolveNonNegativeMs(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

async function runPacedLookups(
  videoIds: string[],
  options: {
    concurrency: number;
    requestDelayMs: number;
    sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
    signal?: AbortSignal;
    onResult?: (result: MetadataLookupResult, progress: MetadataLookupProgress) => void | Promise<void>;
  },
  worker: (videoId: string) => Promise<{ result: MetadataLookupResult; hardStop?: boolean } | undefined>,
): Promise<MetadataLookupResult[]> {
  if (videoIds.length === 0 || options.signal?.aborted) return [];
  const limit = Math.max(1, Math.min(options.concurrency, videoIds.length));
  const results: Array<MetadataLookupResult | undefined> = new Array(videoIds.length);
  let cursor = 0;
  let startedCount = 0;
  let completedCount = 0;
  let consecutiveErrors = 0;
  let stopped = false;
  let triggerIndex = -1;
  let paceGate = Promise.resolve();
  let resultGate = Promise.resolve();
  const onResult = options.onResult;

  const waitForPaceSlot = async (): Promise<boolean> => {
    const slot = paceGate.then(async () => {
      if (stopped || options.signal?.aborted) return false;
      const isFirst = startedCount === 0;
      startedCount += 1;
      if (!isFirst && options.requestDelayMs > 0) {
        await options.sleep(options.requestDelayMs, options.signal);
      }
      return !stopped && !options.signal?.aborted;
    });
    paceGate = slot.then(() => undefined, () => undefined);
    return slot;
  };

  async function next() {
    while (!stopped && !options.signal?.aborted) {
      const idx = cursor++;
      if (idx >= videoIds.length) return;
      if (!(await waitForPaceSlot())) return;
      const lookup = await worker(videoIds[idx]!);
      if (!lookup) return;
      const { result, hardStop } = lookup;
      results[idx] = result;
      completedCount += 1;
      if (result.error) {
        consecutiveErrors += 1;
        if (!stopped && (hardStop || consecutiveErrors >= CIRCUIT_BREAKER_CONSECUTIVE_ERRORS)) {
          stopped = true;
          triggerIndex = idx;
        }
      } else {
        consecutiveErrors = 0;
      }
      if (onResult) {
        const progress = { completed: completedCount, total: videoIds.length };
        resultGate = resultGate.then(() => onResult(result, progress));
        await resultGate;
      }
    }
  }

  const workers = await Promise.allSettled(Array.from({ length: limit }, async () => {
    try {
      await next();
    } catch (error) {
      stopped = true;
      throw error;
    }
  }));
  const failed = workers.find((worker) => worker.status === 'rejected');
  if (failed) throw failed.reason;
  const trigger = results[triggerIndex];
  if (trigger?.error) {
    const skippedCount = videoIds.length - completedCount;
    results[triggerIndex] = {
      ...trigger,
      error: skippedCount > 0 && !options.signal?.aborted
        ? `${trigger.error} (stopped remaining ${skippedCount} lookup(s) to avoid overloading the provider)`
        : trigger.error,
      stoppedEarly: true,
    };
  }
  return results.filter((item): item is MetadataLookupResult => item !== undefined);
}

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: limit }, () => next()));
  return results;
}

const PROXY_AVAILABILITIES = new Set<unknown>([
  'available', 'unavailable', 'deleted', 'private', 'unresolvable',
] satisfies VideoAvailability[]);

function isValidProxyMetadata(value: unknown, provider: 'youtube_api' | 'youtube_js'): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const metadata = value as Record<string, unknown>;
  const textFields = [
    'title', 'channelId', 'channelTitle', 'audioLanguage', 'publishedAt', 'fetchedAt',
  ] satisfies Array<keyof VideoMetadataSnapshot>;
  const durationSource = provider === 'youtube_api' ? 'api' : 'youtube_js';
  return textFields.every((field) => metadata[field] === undefined || typeof metadata[field] === 'string') &&
    (metadata.durationSeconds == null || normalizePositiveDurationSeconds(metadata.durationSeconds) !== null) &&
    (metadata.durationSource === undefined || metadata.durationSource === 'unknown' || metadata.durationSource === durationSource) &&
    (metadata.languageUncertain === undefined || typeof metadata.languageUncertain === 'boolean') &&
    (metadata.availability === undefined || PROXY_AVAILABILITIES.has(metadata.availability)) &&
    (metadata.metadataSource === undefined || metadata.metadataSource === provider);
}

async function fetchViaMetadataProxy(
  proxyUrl: string | undefined,
  provider: 'youtube_api' | 'youtube_js',
  videoIds: string[],
  options?: MetadataLookupOptions,
): Promise<MetadataLookupResult[]> {
  const baseUrl = normalizeHttpBaseUrl(proxyUrl, 'Metadata proxy');
  const { valid, invalid } = dedupeVideoIds(videoIds);
  if (valid.length === 0) return unresolvableResults(invalid);

  const fetchImpl: MetadataFetch = options?.fetchImpl ?? defaultMetadataFetch;
  const results: MetadataLookupResult[] = [];
  for (let i = 0; i < valid.length; i += METADATA_PROXY_BATCH_SIZE) {
    if (options?.signal?.aborted) break;
    const batch = valid.slice(i, i + METADATA_PROXY_BATCH_SIZE);
    const fetched = await fetchMetadataJson(fetchImpl, `${baseUrl}/api/metadata/lookup`, options?.signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, videoIds: batch }),
    });
    if (!fetched) break;
    const { response } = fetched;
    const body = fetched.body as {
      results?: MetadataLookupResult[];
      error?: string;
    } | null;
    if (!response.ok) {
      const detail = body?.error ?? `HTTP ${response.status}`;
      throw new Error(`Metadata proxy (${provider}) failed: ${detail}`);
    }
    if (!Array.isArray(body?.results) || body.results.length === 0 || body.results.length > batch.length) {
      throw new Error('Metadata proxy returned an invalid response.');
    }
    const pendingIds = new Set(batch);
    let stoppedEarly = false;
    for (const result of body.results) {
      if (!result || !pendingIds.delete(result.videoId)) {
        throw new Error('Metadata proxy returned an invalid result.');
      }
      const validPayload = result.error === undefined
        ? isValidProxyMetadata(result.metadata, provider)
        : typeof result.error === 'string' && result.error.length > 0 && result.metadata === undefined;
      if (!validPayload || (result.stoppedEarly !== undefined && (
        result.stoppedEarly !== true || !result.error || stoppedEarly || provider !== 'youtube_js'
      ))) {
        throw new Error('Metadata proxy returned an invalid result.');
      }
      if (result.stoppedEarly) stoppedEarly = true;
    }
    const incomplete = pendingIds.size > 0;
    if (incomplete && !stoppedEarly) {
      throw new Error('Metadata proxy returned an incomplete response.');
    }
    for (const result of body.results) {
      results.push(result);
      await options?.onResult?.(result, { completed: results.length, total: valid.length });
    }
    if (stoppedEarly) break;
  }
  return [...results, ...unresolvableResults(invalid)];
}

// --- 1. Official YouTube Data API v3 Provider ---

interface YouTubeDataApiVideosResponse {
  items?: Array<{
    id?: string;
    snippet?: {
      title?: string;
      channelId?: string;
      channelTitle?: string;
      publishedAt?: string;
      defaultAudioLanguage?: string;
      defaultLanguage?: string;
      liveBroadcastContent?: 'none' | 'live' | 'upcoming';
    };
    contentDetails?: {
      duration?: string;
    };
  }>;
  error?: { message?: string };
}

export function createYouTubeApiMetadataProvider(
  config: MetadataProviderConfig['youtubeApi'],
): MetadataProvider {
  return {
    kind: 'youtube_api',
    label: config.mode === 'proxy' ? 'YouTube Data API (Proxy)' : 'YouTube Data API (API Key)',
    async fetchVideos(videoIds, options) {
      if (config.mode === 'proxy') {
        return fetchViaMetadataProxy(config.proxyUrl, 'youtube_api', videoIds, options);
      }
      const apiKey = config.apiKey?.trim() ?? '';
      if (!apiKey) {
        throw new Error('YouTube Data API key is required in API Key mode.');
      }
      const { valid, invalid } = dedupeVideoIds(videoIds);
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? defaultMetadataFetch;
      const fetchedAt = new Date().toISOString();
      const results: MetadataLookupResult[] = [];

      for (let i = 0; i < valid.length; i += YOUTUBE_API_BATCH_SIZE) {
        if (options?.signal?.aborted) break;
        const batch = valid.slice(i, i + YOUTUBE_API_BATCH_SIZE);
        const url = new URL(YOUTUBE_DATA_API_VIDEOS_URL);
        url.searchParams.set('part', 'snippet,contentDetails');
        url.searchParams.set('id', batch.join(','));
        url.searchParams.set('key', apiKey);

        const fetched = await fetchMetadataJson(fetchImpl, url.toString(), options?.signal);
        if (!fetched) break;
        const { response: res } = fetched;
        const body = fetched.body as YouTubeDataApiVideosResponse | null;
        if (!res.ok) {
          const message = body?.error?.message ?? `YouTube Data API HTTP ${res.status}`;
          throw new Error(message);
        }
        if (!Array.isArray(body?.items)) {
          throw new Error('YouTube Data API returned an invalid video list.');
        }

        const byId = new Map<string, NonNullable<YouTubeDataApiVideosResponse['items']>[number]>();
        for (const item of body.items) {
          if (!item || typeof item.id !== 'string') {
            throw new Error('YouTube Data API returned an invalid video.');
          }
          byId.set(item.id, item);
        }

        for (const videoId of batch) {
          const item = byId.get(videoId);
          if (!item) {
            const resItem = unavailableResult(videoId, 'unavailable', 'youtube_api', fetchedAt);
            results.push(resItem);
            await options?.onResult?.(resItem, { completed: results.length, total: valid.length });
            continue;
          }
          const broadcast = item.snippet?.liveBroadcastContent;
          const durationSeconds = broadcast === 'live' || broadcast === 'upcoming'
            ? null
            : parseIsoDurationSeconds(item.contentDetails?.duration);
          const defaultAudioLang = normalizeLanguageCode(item.snippet?.defaultAudioLanguage);
          const fallbackLang = normalizeLanguageCode(item.snippet?.defaultLanguage);
          const audioLanguage = defaultAudioLang ?? fallbackLang;

          const resItem: MetadataLookupResult = {
            videoId,
            metadata: {
              title: item.snippet?.title?.trim() || undefined,
              channelId: item.snippet?.channelId?.trim() || undefined,
              channelTitle: item.snippet?.channelTitle?.trim() || undefined,
              durationSeconds,
              durationSource: durationSeconds ? 'api' : 'unknown',
              audioLanguage,
              languageUncertain: !defaultAudioLang,
              availability: 'available',
              publishedAt: item.snippet?.publishedAt,
              metadataSource: 'youtube_api',
              fetchedAt,
            },
          };
          results.push(resItem);
          await options?.onResult?.(resItem, { completed: results.length, total: valid.length });
        }
      }

      return [...results, ...unresolvableResults(invalid)];
    },
  };
}

// --- 2. Piped API Provider ---

interface PipedStreamResponse {
  title?: string;
  uploader?: string;
  uploaderUrl?: string;
  duration?: number;
  livestream?: boolean;
  uploadDate?: string;
  audioStreams?: Array<{
    audioTrackLocale?: string | null;
    audioTrackType?: string | null;
  }>;
}

function extractPipedAudioLanguage(streams?: PipedStreamResponse['audioStreams']): {
  audioLanguage?: string;
  languageUncertain: boolean;
} {
  if (!Array.isArray(streams) || streams.length === 0) {
    return { languageUncertain: true };
  }
  const original = streams.find(
    (s) => s.audioTrackType?.toUpperCase() === 'ORIGINAL' && normalizeLanguageCode(s.audioTrackLocale),
  );
  if (original) {
    return {
      audioLanguage: normalizeLanguageCode(original.audioTrackLocale),
      languageUncertain: false,
    };
  }
  const firstLocale = streams
    .map((s) => normalizeLanguageCode(s.audioTrackLocale))
    .find((lang): lang is string => Boolean(lang));
  return {
    audioLanguage: firstLocale,
    languageUncertain: true,
  };
}

export function createPipedMetadataProvider(
  config: MetadataProviderConfig['piped'],
): MetadataProvider {
  return {
    kind: 'piped',
    label: 'Piped API',
    async fetchVideos(videoIds, options) {
      const baseUrl = normalizeMetadataInstanceUrl('piped', config.instanceUrl);
      const { valid, invalid } = dedupeVideoIds(videoIds);
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? defaultMetadataFetch;
      const concurrency = resolvePositiveInt(options?.concurrency, PUBLIC_INSTANCE_DEFAULT_CONCURRENCY);
      const requestDelayMs = resolveNonNegativeMs(options?.requestDelayMs, PUBLIC_INSTANCE_DEFAULT_DELAY_MS);
      const sleep = options?.sleep ?? defaultSleep;
      const fetchedAt = new Date().toISOString();

      const results = await runPacedLookups(
        valid,
        {
          concurrency,
          requestDelayMs,
          sleep,
          signal: options?.signal,
          onResult: options?.onResult,
        },
        async (videoId) => {
          try {
            const fetched = await fetchMetadataJson(fetchImpl, metadataVideoUrl('piped', baseUrl, videoId), options?.signal);
            if (!fetched) return;
            const failure = publicLookupFailure('piped', videoId, fetched.response, fetched.body, fetchedAt);
            if (failure) return failure;
            const body = fetched.body as PipedStreamResponse;
            const durationSeconds = body.livestream ? null : normalizePositiveDurationSeconds(body.duration);
            const channelId = body.uploaderUrl
              ? extractYouTubeChannelId(
                  /^https?:\/\//i.test(body.uploaderUrl)
                    ? body.uploaderUrl
                    : `https://www.youtube.com${body.uploaderUrl.startsWith('/') ? '' : '/'}${body.uploaderUrl}`,
                ) ?? undefined
              : undefined;
            const { audioLanguage, languageUncertain } = extractPipedAudioLanguage(body.audioStreams);

            return publicLookupResult('piped', videoId, {
              title: body.title?.trim() || undefined,
              channelId,
              channelTitle: body.uploader?.trim() || undefined,
              durationSeconds,
              durationSource: durationSeconds ? 'piped' : 'unknown',
              audioLanguage,
              languageUncertain,
              availability: 'available',
              publishedAt: typeof body.uploadDate === 'string' ? body.uploadDate : undefined,
              metadataSource: 'piped',
              fetchedAt,
            }, body.livestream);
          } catch (err) {
            return { result: { videoId, error: `Piped request failed: ${(err as Error).message}` } };
          }
        },
      );

      return [...results, ...unresolvableResults(invalid)];
    },
  };
}

// --- 3. Invidious API Provider ---

interface InvidiousVideoResponse {
  title?: string;
  author?: string;
  authorId?: string;
  lengthSeconds?: number;
  liveNow?: boolean;
  published?: number;
  adaptiveFormats?: Array<{
    audioTrack?: {
      id?: string;
      audioIsDefault?: boolean;
    };
  }>;
}

function extractInvidiousAudioLanguage(formats?: InvidiousVideoResponse['adaptiveFormats']): {
  audioLanguage?: string;
  languageUncertain: boolean;
} {
  if (!Array.isArray(formats) || formats.length === 0) {
    return { languageUncertain: true };
  }
  const parseTrackLang = (id?: string) => normalizeLanguageCode(id?.split('.')[0]);
  const defaultTrack = formats.find((f) => f.audioTrack?.audioIsDefault && parseTrackLang(f.audioTrack.id));
  if (defaultTrack) {
    return {
      audioLanguage: parseTrackLang(defaultTrack.audioTrack?.id),
      languageUncertain: false,
    };
  }
  const firstTrack = formats
    .map((f) => parseTrackLang(f.audioTrack?.id))
    .find((lang): lang is string => Boolean(lang));
  return {
    audioLanguage: firstTrack,
    languageUncertain: true,
  };
}

export function createInvidiousMetadataProvider(
  config: MetadataProviderConfig['invidious'],
): MetadataProvider {
  return {
    kind: 'invidious',
    label: 'Invidious API',
    async fetchVideos(videoIds, options) {
      const baseUrl = normalizeMetadataInstanceUrl('invidious', config.instanceUrl);
      const { valid, invalid } = dedupeVideoIds(videoIds);
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? defaultMetadataFetch;
      const concurrency = resolvePositiveInt(options?.concurrency, PUBLIC_INSTANCE_DEFAULT_CONCURRENCY);
      const requestDelayMs = resolveNonNegativeMs(options?.requestDelayMs, PUBLIC_INSTANCE_DEFAULT_DELAY_MS);
      const sleep = options?.sleep ?? defaultSleep;
      const fetchedAt = new Date().toISOString();

      const results = await runPacedLookups(
        valid,
        {
          concurrency,
          requestDelayMs,
          sleep,
          signal: options?.signal,
          onResult: options?.onResult,
        },
        async (videoId) => {
          try {
            const fetched = await fetchMetadataJson(fetchImpl, metadataVideoUrl('invidious', baseUrl, videoId), options?.signal);
            if (!fetched) return;
            const failure = publicLookupFailure('invidious', videoId, fetched.response, fetched.body, fetchedAt);
            if (failure) return failure;
            const body = fetched.body as InvidiousVideoResponse;
            const durationSeconds = body.liveNow ? null : normalizePositiveDurationSeconds(body.lengthSeconds);
            const publishedAt =
              typeof body.published === 'number' && Number.isFinite(body.published) && body.published > 0
                ? new Date(body.published * 1000).toISOString()
                : undefined;
            const { audioLanguage, languageUncertain } = extractInvidiousAudioLanguage(body.adaptiveFormats);

            return publicLookupResult('invidious', videoId, {
              title: body.title?.trim() || undefined,
              channelId: body.authorId?.trim() || undefined,
              channelTitle: body.author?.trim() || undefined,
              durationSeconds,
              durationSource: durationSeconds ? 'invidious' : 'unknown',
              audioLanguage,
              languageUncertain,
              availability: 'available',
              publishedAt,
              metadataSource: 'invidious',
              fetchedAt,
            }, body.liveNow);
          } catch (err) {
            return { result: { videoId, error: `Invidious request failed: ${(err as Error).message}` } };
          }
        },
      );

      return [...results, ...unresolvableResults(invalid)];
    },
  };
}

// --- Public Instance Health Checks ---

async function probeMetadataInstance(
  provider: PublicMetadataProviderKind,
  baseUrl: string,
  fetchImpl: MetadataFetch,
  signal: AbortSignal | undefined,
): Promise<Pick<MetadataInstanceHealthResult, 'status' | 'httpStatus' | 'error'>> {
  const response = await fetchImpl(metadataVideoUrl(provider, baseUrl, HEALTH_CHECK_VIDEO_ID), {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    signal,
  });
  const body = await readMetadataJson(response);
  const record = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : undefined;
  const error = readPublicInstanceError(record);
  const httpStatus = response.status;
  if (!response.ok || error) {
    return { status: 'not_working', httpStatus, error: error ?? `HTTP ${httpStatus}` };
  }
  const duration = provider === 'piped' ? record?.duration : record?.lengthSeconds;
  if (typeof record?.title !== 'string' || !record.title.trim() || !normalizePositiveDurationSeconds(duration)) {
    const label = publicInstanceLabel(provider);
    return { status: 'not_working', httpStatus, error: `Invalid ${label} API response` };
  }
  return { status: 'working', httpStatus };
}

export async function checkMetadataInstanceHealth(
  provider: PublicMetadataProviderKind,
  instanceUrl: string,
  options?: MetadataHealthCheckOptions,
): Promise<MetadataInstanceHealthResult> {
  const checkedAt = new Date().toISOString();
  let baseUrl: string;
  try {
    baseUrl = normalizeMetadataInstanceUrl(provider, instanceUrl);
  } catch (err) {
    return {
      provider,
      url: instanceUrl.trim(),
      status: 'not_working',
      latencyMs: 0,
      error: (err as Error).message,
      checkedAt,
    };
  }

  const fetchImpl: MetadataFetch = options?.fetchImpl ?? defaultMetadataFetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS;
  const controller = timeoutMs > 0 && typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const startedAt = Date.now();

  try {
    const probe = probeMetadataInstance(provider, baseUrl, fetchImpl, controller?.signal);
    const result = timeoutMs > 0 ? await Promise.race([
      probe,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timed out after ${timeoutMs}ms`));
          controller?.abort();
        }, timeoutMs);
      }),
    ]) : await probe;
    return {
      ...result,
      provider,
      url: baseUrl,
      latencyMs: Math.max(0, Date.now() - startedAt),
      checkedAt,
    };
  } catch (err) {
    return {
      provider,
      url: baseUrl,
      status: 'not_working',
      latencyMs: Math.max(0, Date.now() - startedAt),
      error: err instanceof Error ? err.message : String(err ?? 'Request failed'),
      checkedAt,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function checkPublicMetadataInstancesHealth(
  provider: PublicMetadataProviderKind,
  options?: MetadataHealthCheckOptions & { instances?: readonly PublicMetadataInstance[] },
): Promise<MetadataInstanceHealthResult[]> {
  const instances = options?.instances ?? getPublicMetadataInstances(provider);
  const concurrency = resolvePositiveInt(options?.concurrency, DEFAULT_CONCURRENCY);
  return runWithConcurrency([...instances], concurrency, (instance) =>
    checkMetadataInstanceHealth(provider, instance.url, options),
  );
}

// --- 4. YouTube.js (InnerTube) Provider ---

function extractYouTubeJsAudioLanguage(formats?: YouTubeJsFormatLike[]): {
  audioLanguage?: string;
  languageUncertain: boolean;
} {
  const audioFormats = Array.isArray(formats)
    ? formats.filter((f) => f.has_audio !== false && !f.has_text)
    : [];
  if (audioFormats.length === 0) {
    return { languageUncertain: true };
  }
  const langOf = (f: YouTubeJsFormatLike) =>
    normalizeLanguageCode(f.language) ?? normalizeLanguageCode(f.audio_track?.id?.split('.')[0]);

  const original = audioFormats.find((f) => f.is_original && langOf(f));
  if (original) {
    return { audioLanguage: langOf(original), languageUncertain: false };
  }
  const defaultTrack = audioFormats.find((f) => f.audio_track?.audio_is_default && langOf(f));
  if (defaultTrack) {
    return { audioLanguage: langOf(defaultTrack), languageUncertain: false };
  }
  const firstLang = audioFormats.map(langOf).find((lang): lang is string => Boolean(lang));
  return { audioLanguage: firstLang, languageUncertain: true };
}

async function defaultLoadYouTubeJsClient(options?: {
  fetchImpl?: MetadataFetch;
  signal?: AbortSignal;
}): Promise<YouTubeJsClientLike> {
  const { Innertube, Utils } = await import('youtubei.js');
  const { fetchImpl, signal } = options ?? {};
  const fetchMetadata = async (input: string | URL | Request, init?: RequestInit) => {
    if (!fetchImpl) {
      return fetch(input, { ...init, ...(signal ? { signal } : {}), credentials: 'omit' } as RequestInit);
    }
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const body = await request.text();
    return fetchImpl(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: body || undefined,
      signal,
    });
  };
  const client = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: true,
    fetch: fetchMetadata as typeof fetch,
  });
  return {
    async getBasicInfo(videoId) {
      try {
        return await client.getBasicInfo(videoId);
      } catch (error) {
        // getBasicInfo throws for ERROR playability responses before returning VideoInfo.
        if (error instanceof Utils.InnertubeError && error.info?.status === 'ERROR') {
          return { playability_status: { status: 'ERROR', reason: error.info.reason } };
        }
        throw error;
      }
    },
  };
}

export function createYouTubeJsMetadataProvider(
  config: MetadataProviderConfig['youtubeJs'],
  deps?: { loadClient?: YouTubeJsClientLoader },
): MetadataProvider {
  return {
    kind: 'youtube_js',
    label: config.mode === 'proxy' ? 'YouTube.js (Proxy)' : 'YouTube.js (Direct)',
    async fetchVideos(videoIds, options) {
      if (config.mode === 'proxy') {
        return fetchViaMetadataProxy(config.proxyUrl, 'youtube_js', videoIds, options);
      }
      const { valid, invalid } = dedupeVideoIds(videoIds);
      if (valid.length === 0 || options?.signal?.aborted) return unresolvableResults(invalid);

      const loadClient = deps?.loadClient ?? defaultLoadYouTubeJsClient;
      const client = await loadClient({ fetchImpl: options?.fetchImpl, signal: options?.signal }).catch((error: unknown) => {
        if (!options?.signal?.aborted) throw error;
      });
      if (!client) return unresolvableResults(invalid);
      const concurrency = resolvePositiveInt(options?.concurrency, YOUTUBE_JS_DEFAULT_CONCURRENCY);
      const requestDelayMs = resolveNonNegativeMs(options?.requestDelayMs, 0);
      const sleep = options?.sleep ?? defaultSleep;
      const fetchedAt = new Date().toISOString();

      const results = await runPacedLookups(
        valid,
        {
          concurrency,
          requestDelayMs,
          sleep,
          signal: options?.signal,
          onResult: options?.onResult,
        },
        async (videoId) => {
          try {
            const info = await client.getBasicInfo(videoId);
            if (options?.signal?.aborted) return;
            const status = info.playability_status?.status;
            const reason = info.playability_status?.reason || status;
            const awaitingLivestream = status === 'LIVE_STREAM_OFFLINE';
            if (status && status !== 'OK' && !awaitingLivestream) {
              const availability = classifyAvailabilityFromReason(reason);
              if (
                /\bbot\b|\bcaptcha\b/i.test(reason ?? '') ||
                (status === 'LOGIN_REQUIRED' && availability === 'unavailable')
              ) {
                return {
                  result: { videoId, error: `YouTube.js lookup failed: ${reason}` },
                  hardStop: isHardStopLookupError(undefined, reason) || status === 'LOGIN_REQUIRED',
                };
              }
              return {
                result: unavailableResult(
                  videoId,
                  availability,
                  'youtube_js',
                  fetchedAt,
                ),
              };
            }
            const basic = info.basic_info;
            const durationSeconds = awaitingLivestream || basic?.is_live || basic?.is_upcoming
              ? null
              : normalizePositiveDurationSeconds(basic?.duration);
            const { audioLanguage, languageUncertain } = extractYouTubeJsAudioLanguage(
              info.streaming_data?.adaptive_formats,
            );
            return {
              result: {
                videoId,
                metadata: {
                  title: basic?.title?.trim() || undefined,
                  channelId: basic?.channel_id?.trim() || undefined,
                  channelTitle: basic?.author?.trim() || undefined,
                  durationSeconds,
                  durationSource: durationSeconds ? 'youtube_js' : 'unknown',
                  audioLanguage,
                  languageUncertain,
                  availability: 'available',
                  metadataSource: 'youtube_js',
                  fetchedAt,
                },
              },
            };
          } catch (err) {
            if (options?.signal?.aborted) return;
            const reason = err instanceof Error ? err.message : String(err);
            return {
              result: { videoId, error: `YouTube.js request failed: ${reason}` },
              hardStop: isHardStopLookupError(undefined, reason),
            };
          }
        },
      );

      return [...results, ...unresolvableResults(invalid)];
    },
  };
}

// --- Factory & Library Enrichment ---

export function createMetadataProvider(
  config: MetadataProviderConfig,
  deps?: { loadYouTubeJsClient?: YouTubeJsClientLoader },
): MetadataProvider | null {
  switch (config.provider) {
    case 'none':
      return null;
    case 'youtube_api':
      return createYouTubeApiMetadataProvider(config.youtubeApi);
    case 'piped':
      return createPipedMetadataProvider(config.piped);
    case 'invidious':
      return createInvidiousMetadataProvider(config.invidious);
    case 'youtube_js':
      return createYouTubeJsMetadataProvider(config.youtubeJs, {
        loadClient: deps?.loadYouTubeJsClient,
      });
  }
}

export function mergeVideoMetadataSnapshot(
  previous: VideoMetadataSnapshot | undefined,
  incoming: VideoMetadataSnapshot,
  videoId: string,
): VideoMetadataSnapshot {
  const prev = previous ?? {};
  const prevDuration = normalizePositiveDurationSeconds(prev.durationSeconds);
  const incomingDuration = normalizePositiveDurationSeconds(incoming.durationSeconds);
  const durationSeconds = incomingDuration ?? prevDuration;
  const durationSource = incomingDuration
    ? incoming.durationSource ?? prev.durationSource ?? 'unknown'
    : prevDuration
      ? prev.durationSource ?? 'unknown'
      : incoming.durationSource ?? prev.durationSource ?? 'unknown';

  const hasIncomingRealTitle = Boolean(incoming.title && incoming.title !== videoId);
  const title = hasIncomingRealTitle ? incoming.title : prev.title ?? incoming.title;

  const audioLanguage = incoming.audioLanguage ?? prev.audioLanguage;
  const languageUncertain = incoming.audioLanguage
    ? Boolean(incoming.languageUncertain)
    : prev.audioLanguage
      ? Boolean(prev.languageUncertain)
      : incoming.languageUncertain ?? prev.languageUncertain ?? true;

  return {
    title,
    channelId: incoming.channelId ?? prev.channelId,
    channelTitle: incoming.channelTitle ?? prev.channelTitle,
    durationSeconds,
    durationSource,
    audioLanguage,
    languageUncertain,
    availability: incoming.availability ?? prev.availability,
    publishedAt: incoming.publishedAt ?? prev.publishedAt,
    metadataSource: incoming.metadataSource ?? prev.metadataSource,
    fetchedAt: incoming.fetchedAt ?? prev.fetchedAt,
  };
}

export function findVideosNeedingMetadata(state: TrackerState): string[] {
  const items = projectLibrary(state);
  const ids: string[] = [];
  for (const item of items) {
    if (item.excluded) continue;
    if (!isValidYouTubeVideoId(item.videoId)) continue;
    if (item.availability !== 'available') continue;
    const missingDuration = item.estimatedDurationSeconds === null;
    const missingLanguage = item.language === null;
    const missingTitle = !item.title || item.title === item.videoId;
    if (missingDuration || missingLanguage || missingTitle) {
      ids.push(item.videoId);
    }
  }
  return ids;
}

export interface MetadataEnrichmentSummary {
  state: TrackerState;
  updatedVideoIds: string[];
  unavailableVideoIds: string[];
  errors: Array<{ videoId: string; message: string }>;
}

export function applyMetadataEnrichment(
  state: TrackerState,
  results: MetadataLookupResult[],
): MetadataEnrichmentSummary {
  const nextMetadata: Record<string, VideoMetadataSnapshot> = { ...(state.videoMetadata ?? {}) };
  const updatedVideoIds: string[] = [];
  const unavailableVideoIds: string[] = [];
  const errors: Array<{ videoId: string; message: string }> = [];

  for (const res of results) {
    if (res.error) {
      errors.push({ videoId: res.videoId, message: res.error });
      continue;
    }
    if (!res.metadata) continue;
    const merged = mergeVideoMetadataSnapshot(nextMetadata[res.videoId], res.metadata, res.videoId);
    nextMetadata[res.videoId] = merged;
    if (merged.availability && merged.availability !== 'available') {
      unavailableVideoIds.push(res.videoId);
    } else {
      updatedVideoIds.push(res.videoId);
    }
  }

  return {
    state: {
      ...state,
      videoMetadata: nextMetadata,
    },
    updatedVideoIds,
    unavailableVideoIds,
    errors,
  };
}

export interface MetadataEnrichmentProgress {
  completed: number;
  total: number;
  updatedCount: number;
  unavailableCount: number;
  errorCount: number;
  estimatedRemainingMs: number;
  state: TrackerState;
  ops: OpEnvelope[];
}

export async function enrichLibraryMetadata(
  state: TrackerState,
  config: MetadataProviderConfig,
  options?: {
    videoIds?: string[];
    makeOp?: (payload: OpPayload) => OpEnvelope;
    lookupOptions?: MetadataLookupOptions;
    loadYouTubeJsClient?: YouTubeJsClientLoader;
    signal?: AbortSignal;
    onProgress?: (progress: MetadataEnrichmentProgress) => void | Promise<void>;
  },
): Promise<MetadataEnrichmentSummary & {
  ops: OpEnvelope[];
  provider: MetadataProviderKind;
  remainingCount: number;
  cancelled: boolean;
}> {
  const provider = createMetadataProvider(config, {
    loadYouTubeJsClient: options?.loadYouTubeJsClient,
  });
  if (!provider) {
    throw new Error('No metadata provider is enabled. Select a provider in Settings first.');
  }

  const targetIds = options?.videoIds ?? findVideosNeedingMetadata(state);
  if (targetIds.length === 0) {
    return {
      state,
      ops: [],
      updatedVideoIds: [],
      unavailableVideoIds: [],
      errors: [],
      provider: provider.kind,
      remainingCount: 0,
      cancelled: false,
    };
  }

  const signal = options?.signal ?? options?.lookupOptions?.signal;
  const userOnResult = options?.lookupOptions?.onResult;
  const onProgress = options?.onProgress;
  const makeOp = options?.makeOp;
  const metadataEntries: Array<[string, VideoMetadataSnapshot]> = [];
  const incrementalOps: OpEnvelope[] = [];
  const emittedOpIds = new Set<string>();
  let updatedCount = 0;
  let unavailableCount = 0;
  let errorCount = 0;

  const lookupResults = await provider.fetchVideos(targetIds, {
    ...options?.lookupOptions,
    signal,
    onResult: async (result, progress) => {
      await userOnResult?.(result, progress);
      if (makeOp && !result.error && result.metadata) {
        emittedOpIds.add(result.videoId);
        incrementalOps.push(makeOp({
          type: 'enrich_video_metadata',
          videoId: result.videoId,
          metadata: result.metadata,
        }));
      }
      if (onProgress) {
        if (result.error) {
          errorCount += 1;
        } else if (result.metadata) {
          const metadata = mergeVideoMetadataSnapshot(
            state.videoMetadata?.[result.videoId], result.metadata, result.videoId,
          );
          metadataEntries.push([result.videoId, metadata]);
          if (metadata.availability && metadata.availability !== 'available') unavailableCount += 1;
          else updatedCount += 1;
        }
        const remaining = Math.max(0, progress.total - progress.completed);
        const estimatedRemainingMs = estimateMetadataFetchMs(
          provider.kind,
          remaining + 1,
          { requestDelayMs: options?.lookupOptions?.requestDelayMs },
        );
        const metadataCount = metadataEntries.length;
        const opCount = incrementalOps.length;
        await onProgress({
          completed: progress.completed,
          total: progress.total,
          updatedCount,
          unavailableCount,
          errorCount,
          estimatedRemainingMs,
          // Display-only updates avoid copying checkpoint data.
          get state() {
            if (metadataCount === 0) return state;
            return {
              ...state,
              videoMetadata: {
                ...state.videoMetadata,
                ...Object.fromEntries(metadataEntries.slice(0, metadataCount)),
              },
            };
          },
          get ops() {
            return incrementalOps.slice(0, opCount);
          },
        });
      }
    },
  });

  const applied = applyMetadataEnrichment(state, lookupResults);
  const ops: OpEnvelope[] = [...incrementalOps];
  if (makeOp) {
    for (const res of lookupResults) {
      if (res.error || !res.metadata || emittedOpIds.has(res.videoId)) continue;
      ops.push(makeOp({
        type: 'enrich_video_metadata',
        videoId: res.videoId,
        metadata: res.metadata,
      }));
    }
  }

  const processedIds = new Set(lookupResults.map((res) => res.videoId));
  const remainingCount = targetIds.filter((id) => !processedIds.has(id.trim())).length;

  return {
    ...applied,
    ops,
    provider: provider.kind,
    remainingCount,
    cancelled: Boolean(signal?.aborted),
  };
}
