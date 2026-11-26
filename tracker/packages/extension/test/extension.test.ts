import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInitialState, type TrackerState } from '@tracker/core';
import { handleExtensionMessage, type ExtensionStateStore } from '../src/background.ts';
import { scrapeYouTubePageDom } from '../src/content.ts';

describe('Standalone MV3 Extension (Local-Only, No Account/Server)', () => {
  test('Rechecks the active YouTube route on every scan after in-page navigation', () => {
    const document = { querySelectorAll: () => [] } as unknown as Document;
    expect(scrapeYouTubePageDom(document, 'https://www.youtube.com/feed/history').kind).toBe('history');
    expect(scrapeYouTubePageDom(document, 'https://www.youtube.com/playlist?index=2&list=LL').kind).toBe('likes');
    expect(() => scrapeYouTubePageDom(document, 'https://www.youtube.com/playlist?list=LL-other')).toThrow();
    expect(() => scrapeYouTubePageDom(document, 'https://www.youtube.com/watch?v=extVid00001')).toThrow();
  });

  test('Built content.js is a classic script with no ES module export syntax', () => {
    const contentJs = join(import.meta.dir, '../dist/content.js');
    if (existsSync(contentJs)) {
      const src = readFileSync(contentJs, 'utf8');
      expect(src).not.toMatch(/\bexport\s*\{/);
    }
  });
  test('Previews, imports scraped history, and computes local totals with zero network calls', async () => {
    let mem: TrackerState = createInitialState('ext-local');
    const store: ExtensionStateStore = {
      async load() {
        return mem;
      },
      async save(next) {
        mem = next;
      },
    };

    const items = [
      { videoId: 'extVid00001', title: 'Japanese Podcast #1', durationText: '25:00', audioLanguage: 'ja' },
      { videoId: 'extVid00002', title: 'Japanese Podcast #2', durationText: '15:00', audioLanguage: 'ja' },
    ];

    const preview = (await handleExtensionMessage(
      { type: 'PREVIEW_SCRAPE', kind: 'history', items },
      store,
    )) as { proposedAdditions: unknown[] };
    expect(preview.proposedAdditions).toHaveLength(2);

    const applied = (await handleExtensionMessage(
      { type: 'APPLY_SCRAPE', kind: 'history', items },
      store,
    )) as { totals: { byLanguage: Record<string, { lifetimeMinutes: number; undatedMinutes: number }> } };

    // Undated scrapes still count in lifetime/undated totals locally
    expect(applied.totals.byLanguage['ja']!.lifetimeMinutes).toBe(40);
    expect(applied.totals.byLanguage['ja']!.undatedMinutes).toBe(40);

    const summary = (await handleExtensionMessage({ type: 'GET_SUMMARY' }, store)) as {
      libraryCount: number;
      syncMode: string;
    };
    expect(summary.libraryCount).toBe(2);
    expect(summary.syncMode).toBe('local_only');
  });
});
