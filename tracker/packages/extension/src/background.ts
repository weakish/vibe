import {
  applyImport,
  assignVideoDate,
  computeTotals,
  createInitialState,
  parseExtensionScrape,
  previewImport,
  projectLibrary,
  setVideoLanguageOverride,
  type ExtensionScrapedVideo,
  type TrackerState,
} from '@tracker/core';

const STORAGE_KEY = 'tracker_local_state_v1';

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
) {
  const state = await store.load();
  if (msg.type === 'GET_SUMMARY') {
    return {
      totals: computeTotals(state),
      libraryCount: projectLibrary(state).length,
      syncMode: state.syncStatus.mode,
    };
  }
  if (msg.type === 'GET_LIBRARY') {
    return {
      items: projectLibrary(state),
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
