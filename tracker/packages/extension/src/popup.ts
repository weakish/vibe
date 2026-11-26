import type { ImportBatchRecord, ImportPreview, LibraryItem, TotalsReport } from '@tracker/core';
import type { ExtensionMessage } from './background.ts';
import type { PageScrape, PageScrapeResponse } from './content.ts';

declare const chrome: {
  runtime: {
    sendMessage<T>(msg: ExtensionMessage): Promise<{ ok: true; data: T } | { ok: false; error: string }>;
  };
  tabs: {
    query(opts: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number }>>;
    sendMessage(tabId: number, msg: { type: 'SCRAPE_PAGE' }): Promise<PageScrapeResponse>;
  };
};

let pendingScrape: PageScrape | null = null;

async function refreshSummary() {
  const totalsEl = document.getElementById('totals')!;
  const res = await chrome.runtime.sendMessage<{ totals: TotalsReport }>({ type: 'GET_SUMMARY' });
  if (!res.ok) {
    totalsEl.textContent = `Error: ${res.error}`;
    return;
  }
  const byLang = res.data.totals.byLanguage;
  const lines = Object.entries(byLang).map(
    ([lang, v]) => `${lang}: ${v.lifetimeMinutes.toFixed(1)} min (${v.countedVideos} videos)`,
  );
  totalsEl.textContent = lines.length ? lines.join('\n') : 'No videos tracked yet.';
  await refreshReview();
}

async function refreshReview() {
  const listEl = document.getElementById('reviewList');
  if (!listEl) return;
  const res = await chrome.runtime.sendMessage<{ items: LibraryItem[] }>({ type: 'GET_LIBRARY' });
  if (!res.ok) {
    listEl.textContent = `Error: ${res.error}`;
    return;
  }
  const items = res.data.items;
  if (!items.length) {
    listEl.textContent = 'No videos in library.';
    return;
  }
  listEl.innerHTML = '';
  for (const item of items.slice(0, 20)) {
    const row = document.createElement('div');
    row.style.borderBottom = '1px solid #eee';
    row.style.padding = '4px 0';

    const title = document.createElement('div');
    title.textContent = `${item.title} (${item.language ?? 'uncertain'}) [${item.durationLabel}]`;
    row.appendChild(title);

    const controls = document.createElement('div');
    controls.style.display = 'flex';
    controls.style.gap = '4px';
    controls.style.marginTop = '2px';

    const langInput = document.createElement('input');
    langInput.placeholder = 'Lang';
    langInput.style.width = '50px';
    const langBtn = document.createElement('button');
    langBtn.textContent = 'Set';
    langBtn.style.padding = '2px 6px';
    langBtn.onclick = () => {
      const lang = langInput.value.trim();
      if (!lang) return;
      void saveCorrection({ type: 'SET_LANGUAGE', videoId: item.videoId, language: lang });
    };

    const dateInput = document.createElement('input');
    dateInput.placeholder = 'YYYY-MM-DD';
    dateInput.style.width = '90px';
    const dateBtn = document.createElement('button');
    dateBtn.textContent = 'Date';
    dateBtn.style.padding = '2px 6px';
    dateBtn.onclick = () => {
      const day = dateInput.value.trim();
      if (!day) return;
      void saveCorrection({ type: 'ASSIGN_DATE', videoId: item.videoId, day });
    };

    controls.append(langInput, langBtn, dateInput, dateBtn);
    row.appendChild(controls);
    listEl.appendChild(row);
  }
}

const scanBtn = document.querySelector<HTMLButtonElement>('#scanBtn')!;
const applyBtn = document.querySelector<HTMLButtonElement>('#applyBtn')!;
const previewEl = document.getElementById('preview')!;
const statusEl = document.getElementById('status')!;

async function saveCorrection(message: Extract<ExtensionMessage, { type: 'SET_LANGUAGE' | 'ASSIGN_DATE' }>) {
  statusEl.textContent = '';
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response.ok) throw new Error(response.error);
    await refreshSummary();
  } catch (error) {
    statusEl.textContent = (error as Error).message;
  }
}

async function runPopupAction(action: () => Promise<void>) {
  scanBtn.disabled = true;
  applyBtn.disabled = true;
  statusEl.textContent = '';
  try {
    await action();
  } catch (error) {
    statusEl.textContent = (error as Error).message;
  } finally {
    scanBtn.disabled = false;
    applyBtn.disabled = pendingScrape === null;
  }
}

scanBtn.addEventListener('click', () => {
  void runPopupAction(async () => {
    pendingScrape = null;
    previewEl.textContent = '';
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error('No active tab found.');
    const scraped = await chrome.tabs.sendMessage(tab.id, { type: 'SCRAPE_PAGE' }).catch(() => {
      throw new Error('Open YouTube History or Liked Videos to scan. Reload the tab if the extension was just installed.');
    });
    if (!scraped.ok) throw new Error(scraped.error);
    const previewRes = await chrome.runtime.sendMessage<ImportPreview>({
      type: 'PREVIEW_SCRAPE',
      ...scraped.data,
    });
    if (!previewRes.ok) throw new Error(`Preview failed: ${previewRes.error}`);
    pendingScrape = scraped.data;
    const p = previewRes.data;
    previewEl.textContent = [
      `${p.scope} (${p.outcome}): +${p.proposedAdditions.length} new, ${p.matches.length} matched, ${p.potentialConflictVideoIds.length} conflicts, ${p.excludedVideoIds.length} excluded.`,
      ...p.problems.map((problem) => problem.message),
    ].join('\n');
  });
});

applyBtn.addEventListener('click', () => {
  if (!pendingScrape) return;
  const scrape = pendingScrape;
  void runPopupAction(async () => {
    const applied = await chrome.runtime.sendMessage<{ batch: ImportBatchRecord }>({
      type: 'APPLY_SCRAPE',
      ...scrape,
    });
    if (!applied.ok) throw new Error(`Import failed: ${applied.error}`);
    pendingScrape = null;
    previewEl.textContent = '';
    statusEl.textContent = `Imported ${applied.data.batch.addedCount} items (${applied.data.batch.outcome}).`;
    await refreshSummary();
  });
});

void runPopupAction(refreshSummary);
