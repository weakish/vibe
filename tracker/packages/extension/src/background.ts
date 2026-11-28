import {
  applyImport,
  assignVideoDate,
  computeTotals,
  createInitialState,
  enrichLibraryMetadata,
  findVideosNeedingMetadata,
  normalizeMetadataProviderConfig,
  parseExtensionScrape,
  previewImport,
  projectLibrary,
  setVideoLanguageOverride,
  type ExtensionScrapedVideo,
  type MetadataFetch,
  type MetadataProviderConfig,
  type TrackerState,
  type YouTubeJsClientLoader,
} from '@tracker/core';

const STORAGE_KEY = 'tracker_local_state_v1';
// Five paced lookups leave room for network latency before Chrome's idle limit.
const METADATA_CHECKPOINT_SIZE = 5;

export interface ExtensionStateStore {
  load(): Promise<TrackerState>;
  save(state: TrackerState): Promise<void>;
}

declare const chrome: {
  storage?: {
    local: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  runtime?: {
    onMessage?: {
      addListener(
        cb: (
          msg: ExtensionMessage,
          sender: unknown,
          sendResponse: (res: unknown) => void,
        ) => boolean | void,
      ): void;
    };
  };
};

export type ExtensionMessage =
  | { type: 'GET_SUMMARY' }
  | { type: 'GET_LIBRARY' }
  | { type: 'GET_METADATA_CONFIG' }
  | { type: 'SET_METADATA_CONFIG'; config: MetadataProviderConfig }
  | { type: 'ENRICH_METADATA'; videoIds?: string[] }
  | { type: 'PREVIEW_SCRAPE'; kind: 'history' | 'likes'; items: ExtensionScrapedVideo[] }
  | { type: 'APPLY_SCRAPE'; kind: 'history' | 'likes'; items: ExtensionScrapedVideo[] }
  | { type: 'SET_LANGUAGE'; videoId: string; language: string }
  | { type: 'ASSIGN_DATE'; videoId: string; day: string };

export function createChromeLocalStore(): ExtensionStateStore {
  return {
    async load() {
      const res = await chrome.storage!.local.get(STORAGE_KEY);
      return (res[STORAGE_KEY] as TrackerState | undefined) ?? createInitialState('extension-local');
    },
    async save(state) {
      await chrome.storage!.local.set({ [STORAGE_KEY]: state });
    },
  };
}

export async function handleExtensionMessage(
  msg: ExtensionMessage,
  store: ExtensionStateStore,
  options?: { fetchImpl?: MetadataFetch; loadYouTubeJsClient?: YouTubeJsClientLoader },
) {
  const state = await store.load();
  if (msg.type === 'GET_SUMMARY') {
    return {
      totals: computeTotals(state),
      libraryCount: projectLibrary(state).length,
      syncMode: state.syncStatus.mode,
      missingMetadataCount: findVideosNeedingMetadata(state).length,
      metadataProvider: normalizeMetadataProviderConfig(state.settings.metadataProvider, {
        defaultYouTubeJsMode: 'direct',
      }),
    };
  }
  if (msg.type === 'GET_LIBRARY') {
    return {
      items: projectLibrary(state),
    };
  }
  if (msg.type === 'GET_METADATA_CONFIG') {
    return {
      config: normalizeMetadataProviderConfig(state.settings.metadataProvider, {
        defaultYouTubeJsMode: 'direct',
      }),
      missingCount: findVideosNeedingMetadata(state).length,
    };
  }
  if (msg.type === 'SET_METADATA_CONFIG') {
    const config = normalizeMetadataProviderConfig(msg.config, { defaultYouTubeJsMode: 'direct' });
    const next: TrackerState = {
      ...state,
      settings: { ...state.settings, metadataProvider: config },
    };
    await store.save(next);
    return { config };
  }
  if (msg.type === 'ENRICH_METADATA') {
    const config = normalizeMetadataProviderConfig(state.settings.metadataProvider, {
      defaultYouTubeJsMode: 'direct',
    });
    let savedCount = 0;
    const res = await enrichLibraryMetadata(state, config, {
      videoIds: msg.videoIds,
      lookupOptions: { fetchImpl: options?.fetchImpl },
      loadYouTubeJsClient: options?.loadYouTubeJsClient,
      onProgress: async (progress) => {
        const changedCount = progress.updatedCount + progress.unavailableCount;
        if (changedCount - savedCount >= METADATA_CHECKPOINT_SIZE) {
          await store.save(progress.state);
          savedCount = changedCount;
        }
      },
    });
    if (res.updatedVideoIds.length + res.unavailableVideoIds.length > savedCount) {
      await store.save(res.state);
    }
    return {
      provider: res.provider,
      updatedVideoIds: res.updatedVideoIds,
      unavailableVideoIds: res.unavailableVideoIds,
      remainingCount: res.remainingCount,
      cancelled: res.cancelled,
      errors: res.errors,
      totals: computeTotals(res.state),
    };
  }
  if (msg.type === 'SET_LANGUAGE') {
    const next = setVideoLanguageOverride(state, msg.videoId, msg.language);
    await store.save(next);
    return { totals: computeTotals(next), items: projectLibrary(next) };
  }
  if (msg.type === 'ASSIGN_DATE') {
    const next = assignVideoDate(state, msg.videoId, msg.day, 'manual');
    await store.save(next);
    return { totals: computeTotals(next), items: projectLibrary(next) };
  }
  if (msg.type === 'PREVIEW_SCRAPE') {
    const payload = parseExtensionScrape(msg.kind, msg.items);
    return previewImport(state, payload);
  }
  if (msg.type === 'APPLY_SCRAPE') {
    const payload = parseExtensionScrape(msg.kind, msg.items);
    const { state: next, batch, preview } = applyImport(state, payload);
    await store.save(next);
    return { batch, preview, totals: computeTotals(next) };
  }
  throw new Error(`Unknown extension message`);
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && chrome.storage?.local) {
  const store = createChromeLocalStore();
  let pending = Promise.resolve();
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const response = pending.then(() => handleExtensionMessage(msg, store));
    pending = response.then(
      (res) => { sendResponse({ ok: true, data: res }); },
      (err: Error) => { sendResponse({ ok: false, error: err.message }); },
    );
    return true;
  });
}
