import { describe, expect, test } from 'bun:test';
import {
  applyImportWithOps,
  checkMetadataInstanceHealth,
  checkPublicMetadataInstancesHealth,
  computeTotals,
  createDefaultMetadataProviderConfig,
  createInitialState,
  createInvidiousMetadataProvider,
  createPipedMetadataProvider,
  createYouTubeApiMetadataProvider,
  createYouTubeJsMetadataProvider,
  DEFAULT_INVIDIOUS_INSTANCE_URL,
  DEFAULT_PIPED_INSTANCE_URL,
  enrichLibraryMetadata,
  estimateMetadataFetchMs,
  findVideosNeedingMetadata,
  getPublicMetadataInstances,
  HlcClock,
  materializeOpLog,
  METADATA_PROXY_BATCH_SIZE,
  metadataInstanceHealthKey,
  normalizeMetadataProviderConfig,
  parseTakeoutHistoryJson,
  projectLibrary,
  PUBLIC_INSTANCE_DEFAULT_DELAY_MS,
  PUBLIC_INVIDIOUS_INSTANCES,
  PUBLIC_PIPED_INSTANCES,
  setVideoCreditedDuration,
  setVideoExcluded,
  setVideoLanguageOverride,
  type MetadataEnrichmentProgress,
  type OpEnvelope,
  type YouTubeJsClientLike,
} from '../src/index.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Pluggable Video Metadata Providers', () => {
  test('An unsaved provider takes its YouTube.js mode from the client default', () => {
    const saved = createInitialState().settings.metadataProvider;
    expect(normalizeMetadataProviderConfig(saved, { defaultYouTubeJsMode: 'proxy' }).youtubeJs.mode).toBe('proxy');
    expect(normalizeMetadataProviderConfig(saved).youtubeJs.mode).toBe('direct');
  });

  test('Provider base URLs support path prefixes and reject query strings or fragments', async () => {
    const fetchImpl = async (input: string | URL) => {
      expect(input).toBe('https://piped.example/backend/streams/pipedVid001');
      return jsonResponse({ title: 'French Listening Practice' });
    };
    const provider = createPipedMetadataProvider({ instanceUrl: 'https://piped.example/backend/' });
    const results = await provider.fetchVideos(['pipedVid001'], { fetchImpl });
    expect(results[0]?.metadata?.title).toBe('French Listening Practice');

    for (const suffix of ['?region=eu', '#backend']) {
      const invalid = createPipedMetadataProvider({ instanceUrl: `https://piped.example/${suffix}` });
      await expect(invalid.fetchVideos(['pipedVid001'], { fetchImpl })).rejects.toThrow('query or fragment');
    }
  });

  test('The metadata proxy rejects malformed video fields before enrichment', async () => {
    const provider = createYouTubeApiMetadataProvider({ mode: 'proxy', proxyUrl: 'https://proxy.example' });
    for (const metadata of [{ title: {} }, { audioLanguage: ['fr'] }, { availability: 'offline' }]) {
      await expect(provider.fetchVideos(['proxyVid001'], {
        fetchImpl: async () => jsonResponse({ results: [{ videoId: 'proxyVid001', metadata }] }),
      })).rejects.toThrow('invalid result');
    }
  });

  test('The proxy validates the whole batch and accepts a circuit breaker response', async () => {
    const videoIds = ['proxyVid001', 'proxyVid002'];
    const first = { videoId: videoIds[0]!, metadata: { title: 'A video' } };
    const second = { videoId: videoIds[1]!, error: 'YouTube.js request failed' };
    const received: string[] = [];
    const onResult = ({ videoId }: { videoId: string }) => { received.push(videoId); };
    const api = createYouTubeApiMetadataProvider({ mode: 'proxy', proxyUrl: 'https://proxy.example' });
    const ytJs = createYouTubeJsMetadataProvider({ mode: 'proxy', proxyUrl: 'https://proxy.example' });

    await expect(api.fetchVideos(videoIds, {
      fetchImpl: async () => jsonResponse({ results: [first] }),
      onResult,
    })).rejects.toThrow('incomplete response');
    await expect(ytJs.fetchVideos(videoIds, {
      fetchImpl: async () => jsonResponse({ results: [first, { videoId: videoIds[1], metadata: { title: [] } }] }),
      onResult,
    })).rejects.toThrow('invalid result');
    await expect(ytJs.fetchVideos(videoIds, {
      fetchImpl: async () => jsonResponse({ results: [second] }),
      onResult,
    })).rejects.toThrow('incomplete response');
    expect(received).toEqual([]);

    const upstream = createYouTubeJsMetadataProvider({ mode: 'direct' }, {
      loadClient: async () => ({
        async getBasicInfo() {
          return { playability_status: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' } };
        },
      }),
    });
    const results = await ytJs.fetchVideos(videoIds, {
      fetchImpl: async () => jsonResponse({ results: await upstream.fetchVideos(videoIds, { concurrency: 1 }) }),
      onResult,
    });
    expect(results).toEqual([{
      videoId: first.videoId,
      error: expect.stringContaining('stopped remaining 1 lookup'),
      stoppedEarly: true,
    }]);
    expect(received).toEqual([first.videoId]);
  });

  test('Instance outages and throttling remain lookup errors', async () => {
    const piped = createPipedMetadataProvider({ instanceUrl: 'https://piped.example' });
    const invidious = createInvidiousMetadataProvider({ instanceUrl: 'https://inv.example' });
    const videoId = 'pipedVid001';
    const pipedResults = await piped.fetchVideos([videoId], {
      fetchImpl: async () => jsonResponse({ message: 'Service unavailable' }, 503),
    });
    const invidiousResults = await invidious.fetchVideos([videoId], {
      fetchImpl: async () => jsonResponse({ error: 'Temporarily unavailable' }, 429),
    });
    expect(pipedResults).toEqual([{ videoId, error: 'Piped error: Service unavailable' }]);
    expect(invidiousResults).toEqual([{
      videoId, error: 'Invidious error: Temporarily unavailable', stoppedEarly: true,
    }]);
  });

  test('A breaker at the end of a full proxy batch prevents further requests', async () => {
    const videoIds = Array.from({ length: METADATA_PROXY_BATCH_SIZE + 1 }, (_, index) =>
      `proxy${String(index).padStart(6, '0')}`);
    const lastInBatch = videoIds[METADATA_PROXY_BATCH_SIZE - 1];
    const upstream = createYouTubeJsMetadataProvider({ mode: 'direct' }, {
      loadClient: async () => ({
        async getBasicInfo(videoId) {
          if (videoId === lastInBatch) {
            return { playability_status: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' } };
          }
          return { basic_info: { title: 'A video' } };
        },
      }),
    });
    const provider = createYouTubeJsMetadataProvider({ mode: 'proxy', proxyUrl: 'https://proxy.example' });
    const requested: string[][] = [];
    const results = await provider.fetchVideos(videoIds, {
      fetchImpl: async (_input, init) => {
        const batch: string[] = JSON.parse(init?.body ?? '{}').videoIds;
        requested.push(batch);
        return jsonResponse({ results: await upstream.fetchVideos(batch, { concurrency: 1 }) });
      },
    });

    expect(requested).toEqual([videoIds.slice(0, METADATA_PROXY_BATCH_SIZE)]);
    expect(results).toHaveLength(METADATA_PROXY_BATCH_SIZE);
    expect(results.at(-1)).toMatchObject({ videoId: lastInBatch, stoppedEarly: true });
  });

  test('Public instance error bodies trip the breaker before marking any video unavailable', async () => {
    const providers = [
      createPipedMetadataProvider({ instanceUrl: 'https://piped.example' }),
      createInvidiousMetadataProvider({ instanceUrl: 'https://inv.example' }),
    ];
    const first = 'rateVid0001';
    const second = 'rateVid0002';
    for (const provider of providers) {
      for (const status of [200, 403]) {
        const results = await provider.fetchVideos([first, second], {
          requestDelayMs: 0,
          fetchImpl: async () => jsonResponse({ message: 'Video unavailable', error: 'LOGIN_REQUIRED' }, status),
        });
        expect(results).toEqual([{
          videoId: first,
          stoppedEarly: true,
          error: expect.stringContaining('LOGIN_REQUIRED (stopped remaining 1 lookup'),
        }]);
      }
      const malformed = await provider.fetchVideos([first], {
        fetchImpl: async () => jsonResponse({ version: '2.0' }),
      });
      expect(malformed).toEqual([{ videoId: first, error: expect.stringContaining('API response') }]);
    }
  });

  test('Official YouTube Data API (api_key mode) parses duration, audio language, and unavailable items', async () => {
    const calls: string[] = [];
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      return jsonResponse({
        items: [
          {
            id: 'ytApiVid001',
            snippet: {
              title: 'Comprehensible Spanish Ep 1',
              channelId: 'UC1234567890123456789012',
              channelTitle: 'Spanish Input',
              publishedAt: '2026-10-01T10:00:00Z',
              defaultAudioLanguage: 'es-MX',
            },
            contentDetails: { duration: 'PT15M30S' },
          },
          {
            id: 'ytApiVid002',
            snippet: {
              title: 'Fallback Language Video',
              defaultLanguage: 'ja',
            },
            contentDetails: { duration: 'PT0S' },
          },
          { id: 'ytApiLong04', contentDetails: { duration: 'P1DT2H' } },
          {
            id: 'ytApiLive05',
            snippet: { liveBroadcastContent: 'live' },
            contentDetails: { duration: 'PT5M' },
          },
        ],
      });
    };

    const provider = createYouTubeApiMetadataProvider({ mode: 'api_key', apiKey: 'test-key-123' });
    const results = await provider.fetchVideos(
      ['ytApiVid001', 'ytApiVid002', 'ytApiMiss03', 'ytApiLong04', 'ytApiLive05'],
      { fetchImpl },
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('key=test-key-123');

    const r1 = results.find((r) => r.videoId === 'ytApiVid001')!;
    expect(r1.metadata?.durationSeconds).toBe(930);
    expect(r1.metadata?.durationSource).toBe('api');
    expect(r1.metadata?.audioLanguage).toBe('es-MX');
    expect(r1.metadata?.languageUncertain).toBe(false);
    expect(r1.metadata?.metadataSource).toBe('youtube_api');

    // PT0S must never be stored as 0 seconds; defaultLanguage is uncertain
    const r2 = results.find((r) => r.videoId === 'ytApiVid002')!;
    expect(r2.metadata?.durationSeconds).toBeNull();
    expect(r2.metadata?.durationSource).toBe('unknown');
    expect(r2.metadata?.audioLanguage).toBe('ja');
    expect(r2.metadata?.languageUncertain).toBe(true);

    // Missing from API response -> unavailable, not 0 duration
    const r3 = results.find((r) => r.videoId === 'ytApiMiss03')!;
    expect(r3.metadata?.availability).toBe('unavailable');
    expect(r3.metadata?.durationSeconds).toBeNull();
    expect(results.find((r) => r.videoId === 'ytApiLong04')?.metadata?.durationSeconds).toBe(93600);
    expect(results.find((r) => r.videoId === 'ytApiLive05')?.metadata?.durationSeconds).toBeNull();

    await expect(provider.fetchVideos(['ytApiVid001'], {
      fetchImpl: async () => jsonResponse({}),
    })).rejects.toThrow('invalid video list');
  });

  test('Piped API parses duration, original audioTrackLocale, livestreams, and private videos', async () => {
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/streams/pipedVid001')) {
        return jsonResponse({
          title: 'French Listening Practice',
          uploader: 'French Channel',
          uploaderUrl: '/channel/UCaaaaaaaaaaaaaaaaaaaaaa',
          duration: 1200,
          livestream: false,
          uploadDate: '2026-10-12',
          audioStreams: [
            { audioTrackLocale: 'en', audioTrackType: 'DUBBED' },
            { audioTrackLocale: 'fr', audioTrackType: 'ORIGINAL' },
          ],
        });
      }
      if (url.endsWith('/streams/pipedLive02')) {
        return jsonResponse({
          title: '24/7 Live Radio',
          uploaderUrl: 'https://www.youtube.com/channel/UCdddddddddddddddddddddd',
          duration: 99999,
          livestream: true,
          audioStreams: [],
        });
      }
      return jsonResponse({ message: 'This video is private' }, 404);
    };

    const provider = createPipedMetadataProvider({ instanceUrl: 'https://piped.example/' });
    const results = await provider.fetchVideos(['pipedVid001', 'pipedLive02', 'pipedPriv03'], {
      fetchImpl,
      requestDelayMs: 0,
    });

    const r1 = results.find((r) => r.videoId === 'pipedVid001')!;
    expect(r1.metadata?.durationSeconds).toBe(1200);
    expect(r1.metadata?.durationSource).toBe('piped');
    expect(r1.metadata?.channelId).toBe('UCaaaaaaaaaaaaaaaaaaaaaa');
    expect(r1.metadata?.audioLanguage).toBe('fr');
    expect(r1.metadata?.languageUncertain).toBe(false);

    const r2 = results.find((r) => r.videoId === 'pipedLive02')!;
    expect(r2.metadata?.durationSeconds).toBeNull();
    expect(r2.metadata?.channelId).toBe('UCdddddddddddddddddddddd');

    const r3 = results.find((r) => r.videoId === 'pipedPriv03')!;
    expect(r3.metadata?.availability).toBe('private');
    expect(r3.metadata?.durationSeconds).toBeNull();
  });

  test('Invidious API parses lengthSeconds, channel info, adaptiveFormat audioTrack, and deleted videos', async () => {
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/api/v1/videos/invidVid001')) {
        return jsonResponse({
          title: 'Thai Storytime',
          author: 'Thai Comprehensible',
          authorId: 'UCbbbbbbbbbbbbbbbbbbbbbb',
          lengthSeconds: 1800,
          liveNow: false,
          published: 1760000000,
          adaptiveFormats: [{ audioTrack: { id: 'th.4', audioIsDefault: true } }],
        });
      }
      return jsonResponse({ error: 'Video has been removed by the uploader' }, 404);
    };

    const provider = createInvidiousMetadataProvider({ instanceUrl: 'https://inv.example' });
    const results = await provider.fetchVideos(['invidVid001', 'invidDel002'], {
      fetchImpl,
      requestDelayMs: 0,
    });

    const r1 = results.find((r) => r.videoId === 'invidVid001')!;
    expect(r1.metadata?.durationSeconds).toBe(1800);
    expect(r1.metadata?.durationSource).toBe('invidious');
    expect(r1.metadata?.channelId).toBe('UCbbbbbbbbbbbbbbbbbbbbbb');
    expect(r1.metadata?.audioLanguage).toBe('th');
    expect(r1.metadata?.languageUncertain).toBe(false);
    expect(r1.metadata?.publishedAt).toBe(new Date(1760000000 * 1000).toISOString());

    const r2 = results.find((r) => r.videoId === 'invidDel002')!;
    expect(r2.metadata?.availability).toBe('deleted');
    expect(r2.metadata?.durationSeconds).toBeNull();
  });

  test('YouTube.js (direct mode) parses basic_info, original audio format language, and playability errors', async () => {
    const fakeClient: YouTubeJsClientLike = {
      async getBasicInfo(videoId) {
        if (videoId === 'ytjsVid0001') {
          return {
            basic_info: {
              title: 'Japanese Vlog',
              channel_id: 'UCcccccccccccccccccccccc',
              author: 'Tokyo Daily',
              duration: 900,
              is_live: false,
            },
            playability_status: { status: 'OK' },
            streaming_data: {
              adaptive_formats: [
                { has_audio: false, has_text: true, language: 'ko', is_original: true },
                { has_audio: true, has_text: false, language: 'en', is_original: false },
                { has_audio: true, has_text: false, language: 'ja', is_original: true },
              ],
            },
          };
        }
        return {
          playability_status: { status: 'ERROR', reason: 'Video unavailable' },
        };
      },
    };

    const provider = createYouTubeJsMetadataProvider(
      { mode: 'direct' },
      { loadClient: async () => fakeClient },
    );
    const results = await provider.fetchVideos(['ytjsVid0001', 'ytjsBad0002'], { requestDelayMs: 0 });

    const r1 = results.find((r) => r.videoId === 'ytjsVid0001')!;
    expect(r1.metadata?.durationSeconds).toBe(900);
    expect(r1.metadata?.durationSource).toBe('youtube_js');
    expect(r1.metadata?.audioLanguage).toBe('ja');
    expect(r1.metadata?.languageUncertain).toBe(false);

    const r2 = results.find((r) => r.videoId === 'ytjsBad0002')!;
    expect(r2.metadata?.availability).toBe('unavailable');
    expect(r2.metadata?.durationSeconds).toBeNull();
  });

  test('YouTube.js handles unavailable videos reported by the installed client', async () => {
    const provider = createYouTubeJsMetadataProvider({ mode: 'direct' });
    const results = await provider.fetchVideos(['ytjsBad0002'], {
      fetchImpl: async (input, init) => {
        const path = new URL(input).pathname;
        if (path.endsWith('/config')) return jsonResponse({});
        expect(path).toBe('/youtubei/v1/player');
        expect(JSON.parse(init?.body ?? '{}').videoId).toBe('ytjsBad0002');
        return jsonResponse({ playabilityStatus: { status: 'ERROR', reason: 'This video is private' } });
      },
    });
    expect(results[0]?.error).toBeUndefined();
    expect(results[0]?.metadata?.availability).toBe('private');
  });

  test('YouTube.js stops at the first HTTP 429 reported by the installed client', async () => {
    const provider = createYouTubeJsMetadataProvider({ mode: 'direct' });
    const requested: string[] = [];
    const results = await provider.fetchVideos(['rateVid0001', 'rateVid0002'], {
      concurrency: 1,
      fetchImpl: async (input, init) => {
        if (new URL(input).pathname.endsWith('/config')) return jsonResponse({});
        requested.push(JSON.parse(init?.body ?? '{}').videoId);
        return new Response('', { status: 429 });
      },
    });
    expect(requested).toEqual(['rateVid0001']);
    expect(results).toEqual([{
      videoId: 'rateVid0001',
      error: expect.stringContaining('status code 429'),
      stoppedEarly: true,
    }]);
  });

  test('YouTube.js leaves sign-in challenges and offline premieres eligible for enrichment', async () => {
    const provider = createYouTubeJsMetadataProvider({ mode: 'direct' });
    const results = await provider.fetchVideos(['ytjsPrem002', 'ytjsBot0001'], {
      requestDelayMs: 0,
      fetchImpl: async (input, init) => {
        if (new URL(input).pathname.endsWith('/config')) return jsonResponse({});
        const { videoId } = JSON.parse(init?.body ?? '{}');
        if (videoId === 'ytjsBot0001') {
          return jsonResponse({
            playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' },
          });
        }
        return jsonResponse({
          playabilityStatus: { status: 'LIVE_STREAM_OFFLINE', reason: 'Premieres soon' },
          videoDetails: { title: 'Upcoming Premiere', lengthSeconds: '600', isUpcoming: true },
        });
      },
    });
    expect(results.find((r) => r.videoId === 'ytjsBot0001')).toEqual({
      videoId: 'ytjsBot0001',
      error: expect.stringContaining('Sign in'),
      stoppedEarly: true,
    });
    expect(results.find((r) => r.videoId === 'ytjsPrem002')?.metadata).toMatchObject({
      title: 'Upcoming Premiere',
      availability: 'available',
      durationSeconds: null,
    });
  });

  test('enrichLibraryMetadata updates totals, preserves user overrides and evidence provenance, and replays via op-log', async () => {
    const clock = new HlcClock('dev-meta');
    const makeOp = (payload: OpEnvelope['payload']): OpEnvelope => {
      const hlc = clock.tick();
      return { opId: `op-${hlc}`, deviceId: 'dev-meta', hlc, payload };
    };

    const takeout = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Video Without Metadata',
          titleUrl: 'https://www.youtube.com/watch?v=enrichVid01',
          time: '2026-11-20T12:00:00.000Z',
        },
        {
          title: 'Watched Video With Overrides',
          titleUrl: 'https://www.youtube.com/watch?v=enrichVid02',
          time: '2026-11-20T13:00:00.000Z',
        },
      ]),
    );

    const imported = applyImportWithOps(createInitialState('dev-meta'), takeout, makeOp);
    let state = imported.state;
    const ops: OpEnvelope[] = [...imported.ops];

    // User manually sets language & credited duration on enrichVid02
    state = setVideoLanguageOverride(state, 'enrichVid02', 'ko');
    ops.push(makeOp({ type: 'set_video_language', videoId: 'enrichVid02', language: 'ko' }));
    state = setVideoCreditedDuration(state, 'enrichVid02', 300);
    ops.push(makeOp({ type: 'set_video_duration', videoId: 'enrichVid02', durationSeconds: 300 }));

    expect(findVideosNeedingMetadata(state)).toEqual(['enrichVid01', 'enrichVid02']);

    const config = {
      ...createDefaultMetadataProviderConfig(),
      provider: 'piped' as const,
      piped: { instanceUrl: 'https://piped.example' },
    };
    const fetchImpl = async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/streams/enrichVid01')) {
        return jsonResponse({
          title: 'Real Spanish Title',
          uploader: 'Spanish Host',
          duration: 1200,
          audioStreams: [{ audioTrackLocale: 'es', audioTrackType: 'ORIGINAL' }],
        });
      }
      return jsonResponse({
        title: 'Korean Vlog',
        duration: 1800,
        audioStreams: [{ audioTrackLocale: 'en', audioTrackType: 'ORIGINAL' }],
      });
    };

    const enriched = await enrichLibraryMetadata(state, config, {
      makeOp,
      lookupOptions: { fetchImpl, requestDelayMs: 0 },
    });
    expect(enriched.updatedVideoIds).toEqual(['enrichVid01', 'enrichVid02']);
    expect(enriched.errors).toEqual([]);
    ops.push(...enriched.ops);

    const lib = projectLibrary(enriched.state);
    const v1 = lib.find((i) => i.videoId === 'enrichVid01')!;
    expect(v1.language).toBe('es');
    expect(v1.creditedDurationSeconds).toBe(1200);
    expect(v1.metadataSource).toBe('piped');
    // Original Takeout evidence remains untouched (no duration mutated onto the Takeout record)
    expect(v1.evidence[0]!.metadata?.durationSeconds).toBeNull();

    // User overrides on enrichVid02 are preserved!
    const v2 = lib.find((i) => i.videoId === 'enrichVid02')!;
    expect(v2.language).toBe('ko');
    expect(v2.languageSource).toBe('video_override');
    expect(v2.creditedDurationSeconds).toBe(300);
    expect(v2.durationLabel).toBe('user_adjusted');
    expect(v2.estimatedDurationSeconds).toBe(1800);

    // Totals reflect enriched duration + preserved user override
    const totals = computeTotals(enriched.state, '2026-11-20');
    expect(totals.byLanguage['es']!.lifetimeMinutes).toBe(20);
    expect(totals.byLanguage['ko']!.lifetimeMinutes).toBe(5);

    // Op-log replay reproduces identical metadata & totals
    const replayed = materializeOpLog(ops, 'dev-peer');
    const replayedTotals = computeTotals(replayed, '2026-11-20');
    expect(replayedTotals.byLanguage['es']!.lifetimeMinutes).toBe(20);
    expect(replayedTotals.byLanguage['ko']!.lifetimeMinutes).toBe(5);

    const peerEdit = makeOp({
      type: 'enrich_video_metadata',
      videoId: 'enrichVid01',
      metadata: { durationSeconds: 1500, durationSource: 'api' },
    });
    const languageLookup = await enrichLibraryMetadata(enriched.state, config, {
      makeOp,
      videoIds: ['enrichVid01'],
      lookupOptions: {
        fetchImpl: async () => jsonResponse({
          audioStreams: [{ audioTrackLocale: 'fr', audioTrackType: 'ORIGINAL' }],
        }),
      },
    });
    const merged = materializeOpLog([...ops, peerEdit, ...languageLookup.ops], 'dev-meta');
    expect(merged.videoMetadata?.['enrichVid01']).toMatchObject({
      durationSeconds: 1500,
      durationSource: 'api',
      audioLanguage: 'fr',
    });
  });

  test('findVideosNeedingMetadata skips excluded and unavailable videos', async () => {
    const takeout = parseTakeoutHistoryJson(
      JSON.stringify([
        {
          title: 'Watched Unavailable Video',
          titleUrl: 'https://www.youtube.com/watch?v=needMeta001',
          time: '2026-11-20T12:00:00.000Z',
        },
        {
          title: 'Watched Excluded Video',
          titleUrl: 'https://www.youtube.com/watch?v=needMeta002',
          time: '2026-11-20T13:00:00.000Z',
        },
      ]),
    );
    const imported = applyImportWithOps(
      createInitialState('dev-skip'),
      takeout,
      (payload) => ({ opId: `op-${payload.type}`, deviceId: 'dev-skip', hlc: '000000000000001:000000:dev-skip', payload }),
    );
    const withExcluded = setVideoExcluded(imported.state, 'needMeta002', true);
    expect(findVideosNeedingMetadata(withExcluded)).toEqual(['needMeta001']);

    const apiConfig = {
      ...createDefaultMetadataProviderConfig(),
      provider: 'youtube_api' as const,
      youtubeApi: { mode: 'api_key' as const, apiKey: 'test-key' },
    };
    const enriched = await enrichLibraryMetadata(withExcluded, apiConfig, {
      lookupOptions: {
        fetchImpl: async () => jsonResponse({ items: [] }),
      },
    });
    expect(enriched.unavailableVideoIds).toEqual(['needMeta001']);
    expect(findVideosNeedingMetadata(enriched.state)).toEqual([]);
  });

  test('Preloaded public Piped and Invidious instance lists contain valid unique HTTPS endpoints', () => {
    expect(PUBLIC_PIPED_INSTANCES.length).toBeGreaterThan(1);
    expect(PUBLIC_INVIDIOUS_INSTANCES.length).toBeGreaterThan(1);
    expect(getPublicMetadataInstances('piped')).toBe(PUBLIC_PIPED_INSTANCES);
    expect(getPublicMetadataInstances('invidious')).toBe(PUBLIC_INVIDIOUS_INSTANCES);
    expect(PUBLIC_PIPED_INSTANCES.map(({ url }) => url)).toContain(DEFAULT_PIPED_INSTANCE_URL);
    expect(PUBLIC_INVIDIOUS_INSTANCES.map(({ url }) => url)).toContain(DEFAULT_INVIDIOUS_INSTANCE_URL);

    for (const list of [PUBLIC_PIPED_INSTANCES, PUBLIC_INVIDIOUS_INSTANCES]) {
      const urls = new Set<string>();
      for (const instance of list) {
        const parsed = new URL(instance.url);
        expect(parsed.protocol).toBe('https:');
        expect(instance.url.endsWith('/')).toBe(false);
        expect(instance.name.trim().length).toBeGreaterThan(0);
        expect(urls.has(instance.url)).toBe(false);
        urls.add(instance.url);
      }
    }
  });

  test('Instance health keys match equivalent base URLs and distinguish providers', () => {
    const key = metadataInstanceHealthKey('piped', 'https://piped.example/backend');
    expect(metadataInstanceHealthKey('piped', ' HTTPS://PIPED.EXAMPLE:443/backend/ ')).toBe(key);
    expect(metadataInstanceHealthKey('invidious', 'https://piped.example/backend')).not.toBe(key);
    expect(metadataInstanceHealthKey('piped', 'invalid')).toBe('piped:invalid');
  });

  test('Instance health checks verify the video metadata routes', async () => {
    const pipedOk = await checkMetadataInstanceHealth('piped', 'https://piped.example/backend/', {
      fetchImpl: async (input, init) => {
        expect(input).toBe('https://piped.example/backend/streams/jNQXAC9IVRw');
        expect(init?.cache).toBe('no-store');
        return jsonResponse({ title: 'Me at the zoo', duration: 19 });
      },
    });
    expect(pipedOk.status).toBe('working');
    expect(pipedOk.url).toBe('https://piped.example/backend');
    expect(pipedOk.httpStatus).toBe(200);
    expect(pipedOk.error).toBeUndefined();

    const pipedHtmlErr = await checkMetadataInstanceHealth('piped', 'https://piped-bad.example', {
      fetchImpl: async () => new Response('<html>Blocked</html>', { status: 200 }),
    });
    expect(pipedHtmlErr.status).toBe('not_working');
    expect(pipedHtmlErr.error).toBe('Invalid Piped API response');

    const piped503 = await checkMetadataInstanceHealth('piped', 'https://piped-down.example', {
      fetchImpl: async () => jsonResponse({ message: 'Upstream overloaded' }, 503),
    });
    expect(piped503.status).toBe('not_working');
    expect(piped503.httpStatus).toBe(503);
    expect(piped503.error).toBe('Upstream overloaded');

    const invOk = await checkMetadataInstanceHealth('invidious', 'https://inv.example', {
      fetchImpl: async (input) => {
        expect(input).toBe('https://inv.example/api/v1/videos/jNQXAC9IVRw');
        return jsonResponse({ title: 'Me at the zoo', lengthSeconds: 19 });
      },
    });
    expect(invOk.status).toBe('working');
    expect(invOk.httpStatus).toBe(200);

    const invInvalid = await checkMetadataInstanceHealth('invidious', 'https://inv-bad.example', {
      fetchImpl: async () => jsonResponse({ error: 'Video API disabled' }, 200),
    });
    expect(invInvalid.status).toBe('not_working');
    expect(invInvalid.error).toBe('Video API disabled');

    const statsOnly = await checkMetadataInstanceHealth('invidious', 'https://inv-stats.example', {
      fetchImpl: async () => jsonResponse({ version: '2.0', software: { name: 'invidious' } }),
    });
    expect(statsOnly.status).toBe('not_working');
    expect(statsOnly.error).toBe('Invalid Invidious API response');

    const invalidUrl = await checkMetadataInstanceHealth('piped', 'not-a-url');
    expect(invalidUrl.status).toBe('not_working');
    expect(invalidUrl.error).toContain('Invalid Piped instance URL');

    const networkErr = await checkMetadataInstanceHealth('invidious', 'https://offline.example', {
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    expect(networkErr.status).toBe('not_working');
    expect(networkErr.error).toBe('ECONNREFUSED');
  });

  test('The health check deadline covers a stalled response body', async () => {
    let signal: AbortSignal | undefined;
    let finishBody: (() => void) | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        finishBody = () => controller.close();
      },
    });
    try {
      const result = await checkMetadataInstanceHealth('piped', 'https://piped.example', {
        timeoutMs: 1,
        fetchImpl: async (_input, init) => {
          signal = init?.signal;
          return new Response(body);
        },
      });
      expect(result.status).toBe('not_working');
      expect(result.error).toBe('Timed out after 1ms');
      expect(signal?.aborted).toBe(true);
    } finally {
      finishBody?.();
    }
  });

  test('Public instance checks run concurrently and return results in list order', async () => {
    const calls: string[] = [];
    const pending = checkPublicMetadataInstancesHealth('invidious', {
      instances: [
        { url: 'https://good.inv.example', name: 'good' },
        { url: 'https://bad.inv.example', name: 'bad' },
      ],
      fetchImpl: async (input) => {
        const host = new URL(input).hostname;
        calls.push(host);
        if (host === 'good.inv.example') {
          return jsonResponse({ title: 'Me at the zoo', lengthSeconds: 19 });
        }
        return jsonResponse({ error: 'Down' }, 502);
      },
    });
    expect(calls).toEqual(['good.inv.example', 'bad.inv.example']);
    const results = await pending;
    expect(results).toHaveLength(2);
    expect(results[0]?.status).toBe('working');
    expect(results[1]?.status).toBe('not_working');
    expect(results[1]?.httpStatus).toBe(502);
  });

  test('Piped and Invidious default to serial paced lookups and stop early on bot blocks or repeated errors', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const sleeps: number[] = [];
    const requested: string[] = [];

    const piped = createPipedMetadataProvider({ instanceUrl: 'https://piped.example' });
    const botResults = await piped.fetchVideos(
      ['rateVid0001', 'rateVid0002', 'rateVid0003', 'rateVid0004', 'rateVid0005'],
      {
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        fetchImpl: async (input) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          const id = String(input).split('/').pop()!;
          requested.push(id);
          await Promise.resolve();
          inFlight -= 1;
          if (id === 'rateVid0001' || id === 'rateVid0002') {
            return jsonResponse({ title: `Video ${id}`, duration: 600 });
          }
          return jsonResponse(
            { message: 'YouTube probably temporarily blocked anonymous watch access, LOGIN_REQUIRED: "Sign in to confirm that you\'re not a bot"' },
            500,
          );
        },
      },
    );

    expect(maxInFlight).toBe(1);
    expect(sleeps).toEqual([PUBLIC_INSTANCE_DEFAULT_DELAY_MS, PUBLIC_INSTANCE_DEFAULT_DELAY_MS]);
    expect(requested).toEqual(['rateVid0001', 'rateVid0002', 'rateVid0003']);
    expect(botResults).toHaveLength(3);
    expect(botResults[0]?.metadata?.durationSeconds).toBe(600);
    expect(botResults[1]?.metadata?.durationSeconds).toBe(600);
    expect(botResults[2]?.error).toContain('stopped remaining 2 lookup(s)');

    const invRequested: string[] = [];
    const invidious = createInvidiousMetadataProvider({ instanceUrl: 'https://inv.example' });
    const outageResults = await invidious.fetchVideos(
      ['outVid00001', 'outVid00002', 'outVid00003', 'outVid00004', 'outVid00005'],
      {
        requestDelayMs: 0,
        fetchImpl: async (input) => {
          invRequested.push(String(input).split('/').pop()!);
          return jsonResponse({ error: 'Upstream timeout' }, 503);
        },
      },
    );
    expect(invRequested).toEqual(['outVid00001', 'outVid00002', 'outVid00003']);
    expect(outageResults).toHaveLength(3);
    expect(outageResults[2]?.error).toContain('stopped remaining 2 lookup(s)');
  });

  test('enrichLibraryMetadata runs full library with progress callbacks, time estimate, and cancellation', async () => {
    expect(estimateMetadataFetchMs('piped', 30)).toBe(29 * PUBLIC_INSTANCE_DEFAULT_DELAY_MS);
    expect(estimateMetadataFetchMs('invidious', 1)).toBe(0);
    expect(estimateMetadataFetchMs('youtube_api', 30)).toBe(0);

    const entries = Array.from({ length: 30 }, (_, idx) => ({
      title: `Video ${idx + 1}`,
      titleUrl: `https://www.youtube.com/watch?v=capVid${String(idx + 1).padStart(5, '0')}`,
      time: '2026-11-20T12:00:00.000Z',
    }));
    const imported = applyImportWithOps(
      createInitialState('dev-full'),
      parseTakeoutHistoryJson(JSON.stringify(entries)),
      (payload) => ({ opId: `op-${Math.random()}`, deviceId: 'dev-full', hlc: '000000000000001:000000:dev-full', payload }),
    );
    const config = {
      ...createDefaultMetadataProviderConfig(),
      provider: 'piped' as const,
      piped: { instanceUrl: 'https://piped.example' },
    };

    const progressUpdates: number[] = [];
    let firstProgress: MetadataEnrichmentProgress | undefined;
    const clock = new HlcClock('dev-full');
    const full = await enrichLibraryMetadata(imported.state, config, {
      makeOp: (payload) => {
        const hlc = clock.tick();
        return { opId: `op-${hlc}`, deviceId: 'dev-full', hlc, payload };
      },
      lookupOptions: {
        requestDelayMs: 0,
        fetchImpl: async () => jsonResponse({ title: 'Fetched', duration: 300 }),
      },
      onProgress: (p) => {
        firstProgress ??= p;
        progressUpdates.push(p.completed);
      },
    });
    expect(full.updatedVideoIds).toHaveLength(30);
    expect(full.remainingCount).toBe(0);
    expect(full.cancelled).toBe(false);
    expect(progressUpdates).toHaveLength(30);
    expect(Object.keys(firstProgress?.state.videoMetadata ?? {})).toEqual(['capVid00001']);
    expect(firstProgress?.ops).toEqual(full.ops.slice(0, 1));

    // Cancellation stops cleanly after the in-flight item and preserves completed updates
    const controller = new AbortController();
    const cancelled = await enrichLibraryMetadata(imported.state, config, {
      signal: controller.signal,
      lookupOptions: {
        requestDelayMs: 0,
        fetchImpl: async () => jsonResponse({ title: 'Fetched', duration: 300 }),
      },
      onProgress: (p) => {
        if (p.completed === 3) controller.abort();
      },
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.updatedVideoIds).toHaveLength(3);
    expect(cancelled.remainingCount).toBe(27);
  });

  test('Parallel lookups deliver progress serially and stop on a checkpoint failure', async () => {
    const failingCheckpoint = Promise.withResolvers<void>();
    const firstCheckpointStarted = Promise.withResolvers<void>();
    const lookupsStarted = Promise.withResolvers<void>();
    const received: number[] = [];
    let requestCount = 0;
    const piped = createPipedMetadataProvider({ instanceUrl: 'https://piped.example' });
    const pending = piped.fetchVideos(['rateVid0001', 'rateVid0002', 'rateVid0003'], {
      concurrency: 2,
      requestDelayMs: 0,
      fetchImpl: async () => {
        requestCount += 1;
        if (requestCount === 2) lookupsStarted.resolve();
        return jsonResponse({ title: 'A video' });
      },
      onResult: async (_result, progress) => {
        received.push(progress.completed);
        if (progress.completed === 1) {
          firstCheckpointStarted.resolve();
          await failingCheckpoint.promise;
        }
      },
    });
    await Promise.all([firstCheckpointStarted.promise, lookupsStarted.promise]);
    failingCheckpoint.reject(new Error('Checkpoint failed'));
    await expect(pending).rejects.toThrow('Checkpoint failed');
    expect(received).toEqual([1]);
    expect(requestCount).toBe(2);
  });

  test('Cancelling an active lookup preserves completed results and leaves aborted IDs retryable', async () => {
    const controller = new AbortController();
    const secondRequestStarted = Promise.withResolvers<AbortSignal | undefined>();
    const videoIds = ['rateVid0001', 'rateVid0002'];
    const pending = enrichLibraryMetadata(createInitialState(), {
      ...createDefaultMetadataProviderConfig(),
      provider: 'piped',
    }, {
      videoIds,
      signal: controller.signal,
      lookupOptions: {
        requestDelayMs: 0,
        fetchImpl: async (input, init) => {
          if (String(input).endsWith(videoIds[0]!)) return jsonResponse({ title: 'A video' });
          const signal = init?.signal;
          secondRequestStarted.resolve(signal);
          if (!signal) return jsonResponse({ title: 'Another video' });
          return new Promise<Response>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('Request aborted')), { once: true });
          });
        },
      },
    });
    const signal = await secondRequestStarted.promise;
    controller.abort();
    expect(signal).toBe(controller.signal);
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(result.updatedVideoIds).toEqual([videoIds[0]!]);
    expect(result.remainingCount).toBe(1);
    expect(result.errors).toEqual([]);
  });

  test('Enrichment progress matches deduped valid IDs and YouTube.js drops results resolved after abort', async () => {
    const progressTotals: Array<{ completed: number; total: number; estimatedRemainingMs: number }> = [];
    const pipedResult = await enrichLibraryMetadata(
      createInitialState(),
      { ...createDefaultMetadataProviderConfig(), provider: 'piped' },
      {
        videoIds: ['invalid', 'rateVid0001', 'rateVid0001'],
        lookupOptions: {
          requestDelayMs: 3000,
          fetchImpl: async () => jsonResponse({ title: 'Valid video', duration: 120 }),
        },
        onProgress: ({ completed, total, estimatedRemainingMs }) => {
          progressTotals.push({ completed, total, estimatedRemainingMs });
        },
      },
    );
    expect(progressTotals).toEqual([{ completed: 1, total: 1, estimatedRemainingMs: 0 }]);
    expect(pipedResult.updatedVideoIds).toEqual(['rateVid0001']);
    expect(pipedResult.unavailableVideoIds).toEqual(['invalid']);

    const controller = new AbortController();
    const ytJsResult = await enrichLibraryMetadata(
      createInitialState(),
      { ...createDefaultMetadataProviderConfig(), provider: 'youtube_js', youtubeJs: { mode: 'direct' } },
      {
        videoIds: ['ytjsVid0001'],
        signal: controller.signal,
        loadYouTubeJsClient: async () => ({
          async getBasicInfo() {
            controller.abort();
            return { basic_info: { title: 'Resolved late', duration: 60 }, playability_status: { status: 'OK' } };
          },
        }),
      },
    );
    expect(ytJsResult.cancelled).toBe(true);
    expect(ytJsResult.updatedVideoIds).toEqual([]);
    expect(ytJsResult.remainingCount).toBe(1);
  });
});
