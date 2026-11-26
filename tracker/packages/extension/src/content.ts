import { extractYouTubeVideoId, type ExtensionScrapedVideo } from '@tracker/core';

export interface PageScrape {
  kind: 'history' | 'likes';
  items: ExtensionScrapedVideo[];
}

export type PageScrapeResponse =
  | { ok: true; data: PageScrape }
  | { ok: false; error: string };

/**
 * Extracts visible video entries from YouTube signed-in History (/feed/history)
 * or Liked Videos (/playlist?list=LL) pages.
 *
 * NOTE: See docs/POLICY.md — reading YouTube page DOM is fragile to layout changes
 * and may conflict with YouTube Terms of Service or extension store policies.
 */
export function scrapeYouTubePageDom(doc: Document, pageUrl: string): PageScrape {
  const url = new URL(pageUrl);
  const kind = url.origin === 'https://www.youtube.com' && (
    url.pathname === '/feed/history' ? 'history'
      : url.pathname === '/playlist' && url.searchParams.get('list') === 'LL' ? 'likes'
        : null
  );
  if (!kind) throw new Error('Open YouTube History or Liked Videos to scan.');

  const cards = doc.querySelectorAll(
    kind === 'history'
      ? 'ytd-video-renderer, ytd-reel-item-renderer, yt-lockup-view-model'
      : 'ytd-playlist-video-renderer, yt-lockup-view-model',
  );
  const seen = new Set<string>();
  const items: ExtensionScrapedVideo[] = [];

  for (const card of cards) {
    const a = card.querySelector('a#video-title, a#video-title-link') ??
      card.querySelector('a[href*="/shorts/"], a[href*="/watch?v="]');
    const href = a?.getAttribute('href');
    if (!href) continue;
    const fullUrl = new URL(href, url).href;
    const videoId = extractYouTubeVideoId(fullUrl);
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);

    const title = (a?.getAttribute('title') || a?.textContent || '').trim() || videoId;
    const durationEl = card.querySelector('span.ytd-thumbnail-overlay-time-status-renderer, #text.ytd-thumbnail-overlay-time-status-renderer');
    const channelEl = card.querySelector('ytd-channel-name a');

    items.push({
      videoId,
      title,
      channelTitle: channelEl?.textContent?.trim() || undefined,
      durationText: durationEl?.textContent?.trim() || undefined,
      // Page DOM does not reliably expose exact watch/like timestamps; leave undated rather than inventing dates.
      timestamp: null,
    });
  }

  return { kind, items };
}

declare const chrome: {
  runtime?: {
    onMessage?: {
      addListener(
        cb: (
          msg: { type: string },
          sender: unknown,
          sendResponse: (res: PageScrapeResponse) => void,
        ) => boolean | void,
      ): void;
    };
  };
};

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'SCRAPE_PAGE') {
      try {
        sendResponse({ ok: true, data: scrapeYouTubePageDom(document, window.location.href) });
      } catch (error) {
        sendResponse({ ok: false, error: (error as Error).message });
      }
    }
  });
}
