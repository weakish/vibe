import {
  checkMetadataInstanceHealth,
  checkPublicMetadataInstancesHealth,
  getPublicMetadataInstances,
  metadataInstanceHealthKey,
  normalizeMetadataInstanceUrl,
  normalizeMetadataProviderConfig,
  YOUTUBE_DATA_API_VIDEOS_URL,
  type ImportBatchRecord,
  type ImportPreview,
  type LibraryItem,
  type MetadataInstanceHealthResult,
  type MetadataProviderConfig,
  type MetadataProviderKind,
  type PublicMetadataProviderKind,
  type TotalsReport,
} from '@tracker/core';
import type { ExtensionMessage } from './background.ts';
import type { PageScrape, PageScrapeResponse } from './content.ts';

declare const chrome: {
  permissions: {
    request(permissions: { origins: string[] }): Promise<boolean>;
  };
  runtime: {
    sendMessage<T>(msg: ExtensionMessage): Promise<{ ok: true; data: T } | { ok: false; error: string }>;
  };
  tabs: {
    query(opts: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number }>>;
    sendMessage(tabId: number, msg: { type: 'SCRAPE_PAGE' }): Promise<PageScrapeResponse>;
  };
};

let pendingScrape: PageScrape | null = null;
let activeMetadataConfig = normalizeMetadataProviderConfig();
let metadataConfig = activeMetadataConfig;
let missingMetadataCount = 0;
const instanceHealth: Record<string, MetadataInstanceHealthResult> = {};

const metaProviderEl = document.querySelector<HTMLSelectElement>('#metaProvider')!;
const metaModeEl = document.querySelector<HTMLSelectElement>('#metaMode')!;
const metaPresetEl = document.querySelector<HTMLSelectElement>('#metaPreset')!;
const metaEndpointEl = document.querySelector<HTMLInputElement>('#metaEndpoint')!;
const metaHealthStatusEl = document.querySelector<HTMLDivElement>('#metaHealthStatus')!;
const metaApiKeyEl = document.querySelector<HTMLInputElement>('#metaApiKey')!;
const testMetaUrlBtn = document.querySelector<HTMLButtonElement>('#testMetaUrlBtn')!;
const checkMetaHealthBtn = document.querySelector<HTMLButtonElement>('#checkMetaHealthBtn')!;
const saveMetaBtn = document.querySelector<HTMLButtonElement>('#saveMetaBtn')!;
const enrichMetaBtn = document.querySelector<HTMLButtonElement>('#enrichMetaBtn')!;

const CUSTOM_PRESET_VALUE = '__custom__';

function originPatternForUrl(url: URL): string {
  return `${url.protocol}//${url.hostname}/*`;
}

function metadataEndpoint(config: MetadataProviderConfig): string | undefined {
  switch (config.provider) {
    case 'youtube_api':
      return (config.youtubeApi.mode === 'api_key' ? YOUTUBE_DATA_API_VIDEOS_URL : config.youtubeApi.proxyUrl) ?? '';
    case 'youtube_js':
      return config.youtubeJs.mode === 'proxy' ? config.youtubeJs.proxyUrl ?? '' : undefined;
    case 'piped':
      return config.piped.instanceUrl;
    case 'invidious':
      return config.invidious.instanceUrl;
    case 'none':
      return undefined;
  }
}

async function requestMetadataHostPermission(config: MetadataProviderConfig) {
  const endpoint = metadataEndpoint(config);
  if (endpoint === undefined) return;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('Enter a valid metadata provider URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The metadata provider URL must use HTTP or HTTPS.');
  }
  const granted = await chrome.permissions.request({ origins: [originPatternForUrl(url)] });
  if (!granted) throw new Error(`Allow access to ${url.hostname} to fetch video metadata.`);
}

function renderPublicInstanceControls(provider: PublicMetadataProviderKind, currentUrl: string) {
  const instances = getPublicMetadataInstances(provider);
  const currentKey = metadataInstanceHealthKey(provider, currentUrl);

  metaPresetEl.innerHTML = '';
  let matchedUrl = CUSTOM_PRESET_VALUE;
  for (const instance of instances) {
    const key = metadataInstanceHealthKey(provider, instance.url);
    const health = instanceHealth[key];
    const healthTag = health
      ? health.status === 'working'
        ? ` [Working ${health.latencyMs}ms]`
        : ' [Not working]'
      : '';
    const option = document.createElement('option');
    option.value = instance.url;
    option.textContent = `${instance.name}${instance.region ? ` (${instance.region})` : ''}${healthTag}`;
    metaPresetEl.appendChild(option);
    if (key === currentKey) matchedUrl = instance.url;
  }

  const customOption = document.createElement('option');
  customOption.value = CUSTOM_PRESET_VALUE;
  customOption.textContent = 'Custom URL…';
  metaPresetEl.appendChild(customOption);
  metaPresetEl.value = matchedUrl;
  metaPresetEl.style.display = 'block';

  metaEndpointEl.placeholder = provider === 'piped' ? 'Piped instance URL' : 'Invidious instance URL';
  if (document.activeElement !== metaEndpointEl) {
    metaEndpointEl.value = currentUrl;
  }
  metaEndpointEl.style.display = 'block';
  testMetaUrlBtn.style.display = 'inline-block';
  checkMetaHealthBtn.style.display = 'inline-block';

  const currentHealth = instanceHealth[currentKey];
  const checkedPublic = instances
    .map((inst) => instanceHealth[metadataInstanceHealthKey(provider, inst.url)])
    .filter((res): res is MetadataInstanceHealthResult => Boolean(res));
  const summaryParts: string[] = [];
  if (currentHealth) {
    summaryParts.push(
      currentHealth.status === 'working'
        ? `Selected: Working (${currentHealth.latencyMs}ms)`
        : `Selected: Not working${currentHealth.error ? ` (${currentHealth.error})` : ''}`,
    );
  }
  if (checkedPublic.length > 0) {
    const workingCount = checkedPublic.filter((res) => res.status === 'working').length;
    summaryParts.push(`${workingCount}/${checkedPublic.length} public working`);
  }
  metaHealthStatusEl.textContent = summaryParts.join(' · ');
  metaHealthStatusEl.style.display = summaryParts.length > 0 ? 'block' : 'none';
}

function renderMetadataControls() {
  const provider = metadataConfig.provider;
  metaProviderEl.value = provider;
  metaModeEl.style.display = 'none';
  metaPresetEl.style.display = 'none';
  metaEndpointEl.style.display = 'none';
  metaHealthStatusEl.style.display = 'none';
  metaApiKeyEl.style.display = 'none';
  testMetaUrlBtn.style.display = 'none';
  checkMetaHealthBtn.style.display = 'none';

  if (provider === 'youtube_api') {
    metaModeEl.innerHTML =
      '<option value="proxy">Server proxy URL</option><option value="api_key">Direct API key</option>';
    metaModeEl.value = metadataConfig.youtubeApi.mode;
    metaModeEl.style.display = 'block';
    if (metadataConfig.youtubeApi.mode === 'proxy') {
      metaEndpointEl.placeholder = 'Proxy URL (e.g. http://127.0.0.1:8787)';
      metaEndpointEl.value = metadataConfig.youtubeApi.proxyUrl ?? '';
      metaEndpointEl.style.display = 'block';
    } else {
      metaApiKeyEl.value = metadataConfig.youtubeApi.apiKey ?? '';
      metaApiKeyEl.style.display = 'block';
    }
  } else if (provider === 'piped' || provider === 'invidious') {
    renderPublicInstanceControls(provider, metadataConfig[provider].instanceUrl);
  } else if (provider === 'youtube_js') {
    metaModeEl.innerHTML =
      '<option value="direct">Direct InnerTube</option><option value="proxy">Server proxy URL</option>';
    metaModeEl.value = metadataConfig.youtubeJs.mode;
    metaModeEl.style.display = 'block';
    if (metadataConfig.youtubeJs.mode === 'proxy') {
      metaEndpointEl.placeholder = 'Proxy URL (e.g. http://127.0.0.1:8787)';
      metaEndpointEl.value = metadataConfig.youtubeJs.proxyUrl ?? '';
      metaEndpointEl.style.display = 'block';
    }
  }
}

async function refreshSummary() {
  const totalsEl = document.getElementById('totals')!;
  const res = await chrome.runtime.sendMessage<{
    totals: TotalsReport;
    missingMetadataCount: number;
    metadataProvider: MetadataProviderConfig;
  }>({ type: 'GET_SUMMARY' });
  if (!res.ok) {
    totalsEl.textContent = `Error: ${res.error}`;
    return;
  }
  const nextActiveConfig = normalizeMetadataProviderConfig(res.data.metadataProvider);
  if (metadataConfig === activeMetadataConfig) {
    metadataConfig = nextActiveConfig;
    renderMetadataControls();
  }
  activeMetadataConfig = nextActiveConfig;
  missingMetadataCount = res.data.missingMetadataCount;
  enrichMetaBtn.textContent =
    missingMetadataCount > 0
      ? `Fetch Missing Metadata (${missingMetadataCount})`
      : 'Fetch Missing Metadata';
  enrichMetaBtn.disabled = activeMetadataConfig.provider === 'none' || missingMetadataCount === 0;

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
  testMetaUrlBtn.disabled = true;
  checkMetaHealthBtn.disabled = true;
  saveMetaBtn.disabled = true;
  enrichMetaBtn.disabled = true;
  statusEl.textContent = '';
  try {
    await action();
  } catch (error) {
    statusEl.textContent = (error as Error).message;
  } finally {
    scanBtn.disabled = false;
    applyBtn.disabled = pendingScrape === null;
    testMetaUrlBtn.disabled = false;
    checkMetaHealthBtn.disabled = false;
    saveMetaBtn.disabled = false;
    enrichMetaBtn.disabled = activeMetadataConfig.provider === 'none' || missingMetadataCount === 0;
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

metaProviderEl.addEventListener('change', () => {
  metadataConfig = { ...metadataConfig, provider: metaProviderEl.value as MetadataProviderKind };
  renderMetadataControls();
});

metaModeEl.addEventListener('change', () => {
  if (metadataConfig.provider === 'youtube_api') {
    metadataConfig = {
      ...metadataConfig,
      youtubeApi: { ...metadataConfig.youtubeApi, mode: metaModeEl.value as 'api_key' | 'proxy' },
    };
  } else if (metadataConfig.provider === 'youtube_js') {
    metadataConfig = {
      ...metadataConfig,
      youtubeJs: { ...metadataConfig.youtubeJs, mode: metaModeEl.value as 'direct' | 'proxy' },
    };
  }
  renderMetadataControls();
});

metaPresetEl.addEventListener('change', () => {
  if (metaPresetEl.value === CUSTOM_PRESET_VALUE) {
    metaEndpointEl.focus();
    metaEndpointEl.select();
    return;
  }
  const provider = metadataConfig.provider;
  if (provider === 'piped' || provider === 'invidious') {
    metadataConfig = { ...metadataConfig, [provider]: { instanceUrl: metaPresetEl.value } };
    metaEndpointEl.value = metaPresetEl.value;
    renderPublicInstanceControls(provider, metaPresetEl.value);
  }
});

metaEndpointEl.addEventListener('input', () => {
  const endpoint = metaEndpointEl.value.trim();
  switch (metadataConfig.provider) {
    case 'youtube_api':
      metadataConfig = {
        ...metadataConfig,
        youtubeApi: { ...metadataConfig.youtubeApi, proxyUrl: endpoint },
      };
      break;
    case 'piped':
    case 'invidious': {
      const provider = metadataConfig.provider;
      metadataConfig = { ...metadataConfig, [provider]: { instanceUrl: endpoint } };
      renderPublicInstanceControls(provider, endpoint);
      break;
    }
    case 'youtube_js':
      metadataConfig = {
        ...metadataConfig,
        youtubeJs: { ...metadataConfig.youtubeJs, proxyUrl: endpoint },
      };
      break;
  }
});

function checkInstanceHealth(button: HTMLButtonElement, checkPublic: boolean) {
  const provider = metadataConfig.provider;
  if (provider !== 'piped' && provider !== 'invidious') return;
  const currentUrl = metadataConfig[provider].instanceUrl;
  void runPopupAction(async () => {
    const urls = checkPublic
      ? getPublicMetadataInstances(provider).map(({ url }) => url)
      : [normalizeMetadataInstanceUrl(provider, currentUrl)];
    const origins = [...new Set(urls.map((url) => originPatternForUrl(new URL(url))))];
    const label = button.textContent;
    button.textContent = 'Checking…';
    try {
      const granted = await chrome.permissions.request({ origins });
      if (!granted) throw new Error('Allow host access to check instance health.');
      const results = checkPublic
        ? await checkPublicMetadataInstancesHealth(provider)
        : [await checkMetadataInstanceHealth(provider, currentUrl)];
      for (const result of results) {
        instanceHealth[metadataInstanceHealthKey(provider, result.url)] = result;
      }
    } finally {
      button.textContent = label;
      if (metadataConfig.provider === provider) {
        renderPublicInstanceControls(provider, metadataConfig[provider].instanceUrl);
      }
    }
  });
}

testMetaUrlBtn.addEventListener('click', () => checkInstanceHealth(testMetaUrlBtn, false));
checkMetaHealthBtn.addEventListener('click', () => checkInstanceHealth(checkMetaHealthBtn, true));

metaApiKeyEl.addEventListener('input', () => {
  metadataConfig = {
    ...metadataConfig,
    youtubeApi: { ...metadataConfig.youtubeApi, apiKey: metaApiKeyEl.value.trim() },
  };
});

saveMetaBtn.addEventListener('click', () => {
  void runPopupAction(async () => {
    const submitted = metadataConfig;
    const res = await chrome.runtime.sendMessage<{ config: MetadataProviderConfig }>({
      type: 'SET_METADATA_CONFIG',
      config: submitted,
    });
    if (!res.ok) throw new Error(res.error);
    if (metadataConfig === submitted) metadataConfig = res.data.config;
    activeMetadataConfig = res.data.config;
    statusEl.textContent = `Saved metadata provider: ${res.data.config.provider}.`;
    await refreshSummary();
  });
});

enrichMetaBtn.addEventListener('click', () => {
  void runPopupAction(async () => {
    await requestMetadataHostPermission(activeMetadataConfig);
    const res = await chrome.runtime.sendMessage<{
      provider: string;
      updatedVideoIds: string[];
      unavailableVideoIds: string[];
      remainingCount: number;
      errors: Array<{ videoId: string; message: string }>;
    }>({ type: 'ENRICH_METADATA' });
    if (!res.ok) throw new Error(res.error);
    const { provider, updatedVideoIds, unavailableVideoIds, remainingCount, errors } = res.data;
    statusEl.textContent = `Metadata (${provider}): updated ${updatedVideoIds.length}, unavailable ${unavailableVideoIds.length}${remainingCount > 0 ? `, remaining ${remainingCount}` : ''}, errors ${errors.length}.${errors[0] ? ` ${errors[0].message}` : ''}`;
    await refreshSummary();
  });
});

void runPopupAction(refreshSummary);
