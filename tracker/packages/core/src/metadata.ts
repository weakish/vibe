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

export const DEFAULT_PIPED_INSTANCE_URL = 'https://pipedapi.kavin.rocks';
export const DEFAULT_INVIDIOUS_INSTANCE_URL = 'https://inv.nadeko.net';
export const DEFAULT_METADATA_PROXY_URL = 'http://127.0.0.1:8787';
export const YOUTUBE_DATA_API_VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';
export const METADATA_PROXY_BATCH_SIZE = 100;

const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_API_BATCH_SIZE = 50;
const DEFAULT_CONCURRENCY = 4;

export type MetadataFetch = (
  input: string | URL,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  },
) => Promise<Response>;

export interface MetadataLookupOptions {
  fetchImpl?: MetadataFetch;
  concurrency?: number;
}

export interface MetadataLookupResult {
  videoId: string;
  metadata?: VideoMetadataSnapshot;
  error?: string;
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

  const fetchImpl: MetadataFetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
  const results: MetadataLookupResult[] = [];
  for (let i = 0; i < valid.length; i += METADATA_PROXY_BATCH_SIZE) {
    const batch = valid.slice(i, i + METADATA_PROXY_BATCH_SIZE);
    const response = await fetchImpl(`${baseUrl}/api/metadata/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, videoIds: batch }),
    });
    const body = (await response.json().catch(() => null)) as {
      results?: MetadataLookupResult[];
      error?: string;
    } | null;
    if (!response.ok) {
      const detail = body?.error ?? `HTTP ${response.status}`;
      throw new Error(`Metadata proxy (${provider}) failed: ${detail}`);
    }
    if (!Array.isArray(body?.results) || body.results.length !== batch.length) {
      throw new Error('Metadata proxy returned an invalid response.');
    }
    const pendingIds = new Set(batch);
    for (const result of body.results) {
      if (!result || !pendingIds.delete(result.videoId)) {
        throw new Error('Metadata proxy returned an invalid result.');
      }
      const validPayload = result.error === undefined
        ? isValidProxyMetadata(result.metadata, provider)
        : typeof result.error === 'string' && result.error.length > 0 && result.metadata === undefined;
      if (!validPayload) {
        throw new Error('Metadata proxy returned an invalid result.');
      }
      results.push(result);
    }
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
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
      const fetchedAt = new Date().toISOString();
      const results: MetadataLookupResult[] = [];

      for (let i = 0; i < valid.length; i += YOUTUBE_API_BATCH_SIZE) {
        const batch = valid.slice(i, i + YOUTUBE_API_BATCH_SIZE);
        const url = new URL(YOUTUBE_DATA_API_VIDEOS_URL);
        url.searchParams.set('part', 'snippet,contentDetails');
        url.searchParams.set('id', batch.join(','));
        url.searchParams.set('key', apiKey);

        const res = await fetchImpl(url.toString());
        const body = (await res.json().catch(() => null)) as YouTubeDataApiVideosResponse | null;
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
            results.push(unavailableResult(videoId, 'unavailable', 'youtube_api', fetchedAt));
            continue;
          }
          const broadcast = item.snippet?.liveBroadcastContent;
          const durationSeconds = broadcast === 'live' || broadcast === 'upcoming'
            ? null
            : parseIsoDurationSeconds(item.contentDetails?.duration);
          const defaultAudioLang = normalizeLanguageCode(item.snippet?.defaultAudioLanguage);
          const fallbackLang = normalizeLanguageCode(item.snippet?.defaultLanguage);
          const audioLanguage = defaultAudioLang ?? fallbackLang;

          results.push({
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
          });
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
  error?: string;
  message?: string;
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
      const baseUrl = normalizeHttpBaseUrl(config.instanceUrl, 'Piped instance');
      const { valid, invalid } = dedupeVideoIds(videoIds);
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
      const concurrency = options?.concurrency ?? DEFAULT_CONCURRENCY;
      const fetchedAt = new Date().toISOString();

      const results = await runWithConcurrency(valid, concurrency, async (videoId): Promise<MetadataLookupResult> => {
        try {
          const res = await fetchImpl(`${baseUrl}/streams/${encodeURIComponent(videoId)}`);
          const body = (await res.json().catch(() => null)) as PipedStreamResponse | null;
          if (!res.ok) {
            const reason = body?.message ?? body?.error ?? `HTTP ${res.status}`;
            if (isUnavailableResponse(res.status, reason)) {
              return unavailableResult(videoId, classifyAvailabilityFromReason(reason), 'piped', fetchedAt);
            }
            return { videoId, error: `Piped error: ${reason}` };
          }
          if (!body || body.error) {
            return { videoId, error: `Piped error: ${body?.message ?? body?.error ?? 'Empty response'}` };
          }
          const durationSeconds = body.livestream ? null : normalizePositiveDurationSeconds(body.duration);
          const channelId = body.uploaderUrl
            ? extractYouTubeChannelId(
                /^https?:\/\//i.test(body.uploaderUrl)
                  ? body.uploaderUrl
                  : `https://www.youtube.com${body.uploaderUrl.startsWith('/') ? '' : '/'}${body.uploaderUrl}`,
              ) ?? undefined
            : undefined;
          const { audioLanguage, languageUncertain } = extractPipedAudioLanguage(body.audioStreams);

          return {
            videoId,
            metadata: {
              title: body.title?.trim() || undefined,
              channelId,
              channelTitle: body.uploader?.trim() || undefined,
              durationSeconds,
              durationSource: durationSeconds ? 'piped' : 'unknown',
              audioLanguage,
              languageUncertain,
              availability: 'available',
              publishedAt: body.uploadDate,
              metadataSource: 'piped',
              fetchedAt,
            },
          };
        } catch (err) {
          return { videoId, error: `Piped request failed: ${(err as Error).message}` };
        }
      });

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
  error?: string;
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
      const baseUrl = normalizeHttpBaseUrl(config.instanceUrl, 'Invidious instance');
      const { valid, invalid } = dedupeVideoIds(videoIds);
      const fetchImpl: MetadataFetch = options?.fetchImpl ?? ((input, init) => fetch(input, init));
      const concurrency = options?.concurrency ?? DEFAULT_CONCURRENCY;
      const fetchedAt = new Date().toISOString();

      const results = await runWithConcurrency(valid, concurrency, async (videoId): Promise<MetadataLookupResult> => {
        try {
          const res = await fetchImpl(`${baseUrl}/api/v1/videos/${encodeURIComponent(videoId)}`);
          const body = (await res.json().catch(() => null)) as InvidiousVideoResponse | null;
          if (!res.ok) {
            const reason = body?.error ?? `HTTP ${res.status}`;
            if (isUnavailableResponse(res.status, reason)) {
              return unavailableResult(videoId, classifyAvailabilityFromReason(reason), 'invidious', fetchedAt);
            }
            return { videoId, error: `Invidious error: ${reason}` };
          }
          if (!body || body.error) {
            return { videoId, error: `Invidious error: ${body?.error ?? 'Empty response'}` };
          }
          const durationSeconds = body.liveNow ? null : normalizePositiveDurationSeconds(body.lengthSeconds);
          const publishedAt =
            typeof body.published === 'number' && Number.isFinite(body.published) && body.published > 0
              ? new Date(body.published * 1000).toISOString()
              : undefined;
          const { audioLanguage, languageUncertain } = extractInvidiousAudioLanguage(body.adaptiveFormats);

          return {
            videoId,
            metadata: {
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
            },
          };
        } catch (err) {
          return { videoId, error: `Invidious request failed: ${(err as Error).message}` };
        }
      });

      return [...results, ...unresolvableResults(invalid)];
    },
  };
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
}): Promise<YouTubeJsClientLike> {
  const { Innertube, Utils } = await import('youtubei.js');
  const fetchImpl = options?.fetchImpl;
  const fetchMetadata = async (input: string | URL | Request, init?: RequestInit) => {
    if (!fetchImpl) return fetch(input, { ...init, credentials: 'omit' });
    const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
    const body = await request.text();
    return fetchImpl(request.url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: body || undefined,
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
      if (valid.length === 0) return unresolvableResults(invalid);

      const loadClient = deps?.loadClient ?? defaultLoadYouTubeJsClient;
      const client = await loadClient({ fetchImpl: options?.fetchImpl });
      const concurrency = options?.concurrency ?? DEFAULT_CONCURRENCY;
      const fetchedAt = new Date().toISOString();

      const results = await runWithConcurrency(valid, concurrency, async (videoId): Promise<MetadataLookupResult> => {
        try {
          const info = await client.getBasicInfo(videoId);
          const status = info.playability_status?.status;
          const reason = info.playability_status?.reason || status;
          const awaitingLivestream = status === 'LIVE_STREAM_OFFLINE';
          if (status && status !== 'OK' && !awaitingLivestream) {
            const availability = classifyAvailabilityFromReason(reason);
            if (
              /\bbot\b|\bcaptcha\b/i.test(reason ?? '') ||
              (status === 'LOGIN_REQUIRED' && availability === 'unavailable')
            ) {
              return { videoId, error: `YouTube.js lookup failed: ${reason}` };
            }
            return unavailableResult(
              videoId,
              availability,
              'youtube_js',
              fetchedAt,
            );
          }
          const basic = info.basic_info;
          const durationSeconds = awaitingLivestream || basic?.is_live || basic?.is_upcoming
            ? null
            : normalizePositiveDurationSeconds(basic?.duration);
          const { audioLanguage, languageUncertain } = extractYouTubeJsAudioLanguage(
            info.streaming_data?.adaptive_formats,
          );
          return {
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
          };
        } catch (err) {
          return { videoId, error: `YouTube.js request failed: ${(err as Error).message}` };
        }
      });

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

export async function enrichLibraryMetadata(
  state: TrackerState,
  config: MetadataProviderConfig,
  options?: {
    videoIds?: string[];
    makeOp?: (payload: OpPayload) => OpEnvelope;
    lookupOptions?: MetadataLookupOptions;
    loadYouTubeJsClient?: YouTubeJsClientLoader;
  },
): Promise<MetadataEnrichmentSummary & { ops: OpEnvelope[]; provider: MetadataProviderKind }> {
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
    };
  }

  const lookupResults = await provider.fetchVideos(targetIds, options?.lookupOptions);
  const applied = applyMetadataEnrichment(state, lookupResults);
  const ops: OpEnvelope[] = [];
  if (options?.makeOp) {
    for (const res of lookupResults) {
      if (res.error || !res.metadata) continue;
      ops.push(options.makeOp({
        type: 'enrich_video_metadata',
        videoId: res.videoId,
        metadata: res.metadata,
      }));
    }
  }

  return {
    ...applied,
    ops,
    provider: provider.kind,
  };
}
