import { describe, expect, test } from 'bun:test';
import {
  applyImportWithOps,
  computeTotals,
  createDefaultMetadataProviderConfig,
  createInitialState,
  createInvidiousMetadataProvider,
  createPipedMetadataProvider,
  createYouTubeApiMetadataProvider,
  createYouTubeJsMetadataProvider,
  enrichLibraryMetadata,
  findVideosNeedingMetadata,
  HlcClock,
  materializeOpLog,
  normalizeMetadataProviderConfig,
  parseTakeoutHistoryJson,
  projectLibrary,
  setVideoCreditedDuration,
  setVideoExcluded,
  setVideoLanguageOverride,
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
    expect(invidiousResults).toEqual([{ videoId, error: 'Invidious error: Temporarily unavailable' }]);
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
    const results = await provider.fetchVideos(['invidVid001', 'invidDel002'], { fetchImpl });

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
    const results = await provider.fetchVideos(['ytjsVid0001', 'ytjsBad0002']);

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

  test('YouTube.js leaves sign-in challenges and offline premieres eligible for enrichment', async () => {
    const provider = createYouTubeJsMetadataProvider({ mode: 'direct' });
    const results = await provider.fetchVideos(['ytjsBot0001', 'ytjsPrem002'], {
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
    expect(results[0]).toEqual({ videoId: 'ytjsBot0001', error: expect.stringContaining('Sign in') });
    expect(results[1]?.metadata).toMatchObject({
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
      lookupOptions: { fetchImpl },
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
});
