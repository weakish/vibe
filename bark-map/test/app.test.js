import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { collectReportForm, initBarkmap } from "../src/app.js";
import { STORAGE_KEY } from "../src/store.js";
import { REPORT_EXPIRY_MS, createAggressiveDogReport } from "../src/reports.js";

function memoryStorage() {
  const data = {};
  return {
    getItem: (key) => (Object.hasOwn(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
  };
}

function documentRoot({ locateButton = null, form = null, extraQuery = null } = {}) {
  const list = {
    innerHTML: "",
    addEventListener(type, handler) {
      if (type === "click") list.click = handler;
    },
  };
  const pending = { textContent: "" };
  const warning = { textContent: "" };
  const online = { dataset: {}, textContent: "" };
  const map = { id: "map" };
  return {
    list,
    pending,
    warning,
    map,
    querySelector(selector) {
      if (selector === "#report-list") return list;
      if (selector === "#pending-location") return pending;
      if (selector === "#duplicate-warning") return warning;
      if (selector === "#online-dot") return online;
      if (selector === "#map") return map;
      if (selector === "#locate-me") return locateButton;
      if (selector === "#report-form") return form;
      if (extraQuery) return extraQuery(selector);
      return null;
    },
    querySelectorAll() {
      return [];
    },
  };
}

function installLeaflet() {
  const clicks = [];
  let openPopupCount = 0;
  const map = {
    setView() {
      return map;
    },
    on(type, handler) {
      if (type === "click") clicks.push(handler);
    },
    removeLayer() {},
  };
  const circleMarkers = [];
  const markerLayer = {
    clearLayers() {
      circleMarkers.length = 0;
    },
    addTo() {
      return markerLayer;
    },
  };
  const pendingMarker = {
    addTo() {
      return pendingMarker;
    },
    bindPopup() {
      return pendingMarker;
    },
    setLatLng() {
      return pendingMarker;
    },
    openPopup() {
      openPopupCount += 1;
      return pendingMarker;
    },
  };
  const previous = globalThis.window;
  let mapRoot = null;
  globalThis.window = {
    L: {
      map(root) {
        mapRoot = root;
        return map;
      },
      tileLayer() {
        return { addTo() {} };
      },
      layerGroup() {
        return markerLayer;
      },
      circleMarker(latLng, options) {
        const marker = { latLng, options, popup: "" };
        circleMarkers.push(marker);
        return {
          bindPopup(html) {
            marker.popup = html;
            return this;
          },
          addTo() {
            return this;
          },
        };
      },
      marker() {
        return pendingMarker;
      },
    },
    addEventListener() {},
  };
  return {
    clicks,
    get mapRoot() {
      return mapRoot;
    },
    get openPopupCount() {
      return openPopupCount;
    },
    circleMarkers,
    restore() {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    },
  };
}

test("narrow layout keeps the form with the map and the list after it", () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.html"), "utf8");
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/styles.css"), "utf8");
  assert.match(html, /class="map-column"/);
  assert.match(html, /class="form-column"/);
  assert.match(html, /class="panel recent-reports"/);
  assert.match(css, /grid-template-areas:\s*"map form"\s*"list form"/);
  assert.match(css, /grid-template-areas:\s*"map"\s*"form"\s*"list"/);
  assert.match(css, /minmax\(0, 2fr\) minmax\(0, 1fr\)/);
  assert.match(css, /overflow-wrap: anywhere/);
});

test("a hung Leaflet load still reaches the map fallback", () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.html"), "utf8");
  assert.match(html, /function withTimeout\(promise, timeoutMs, message\)/);
  assert.match(html, /clearTimeout\(timer\)/);
  assert.match(html, /await withTimeout\(loadLeaflet\(\), LEAFLET_LOAD_TIMEOUT_MS, "timed out loading Leaflet"\)/);
});

test("index.html does not fetch Leaflet until map mode runs", () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.html"), "utf8");
  assert.equal(/<script[^>]+leaflet\.js/.test(html), false);
  assert.equal(/<link[^>]+leaflet\.css/.test(html), false);
  assert.match(html, /leaflet@1\.9\.4/);
  assert.match(
    html,
    /function loadLeaflet\(\) \{[\s\S]*?Promise\.all\(\[[\s\S]*?leaflet\.css[\s\S]*?leaflet\.js[\s\S]*?\]\)/,
  );
  assert.match(html, /css\.integrity = "sha256-p4NxAoJBhIIN\+hmNHrzRCf9tD\/miZyoHS5obTRR9BMY="/);
  assert.match(html, /script\.integrity = "sha256-20nQCchB9co0qIjJZRGuk2\/Z9VM\+kNiyxNV1lvTlZBo="/);
  assert.match(html, /css\.crossOrigin = "anonymous"/);
  assert.match(html, /script\.crossOrigin = "anonymous"/);
  assert.match(html, /<button type="submit" disabled>Submit report<\/button>/);
  assert.match(html, /<li id="how-pin">Click \/ tap map to place intel/);
});

test("index.html still starts the app when Leaflet fails to load", () => {
  const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../index.html"), "utf8");
  const initAt = html.indexOf("initBarkmap(");
  const loadAt = html.indexOf("await withTimeout(loadLeaflet()");
  assert.equal((html.match(/initBarkmap\(/g) || []).length, 1);
  assert.ok(initAt !== -1 && loadAt !== -1 && initAt < loadAt);
  assert.match(html, /api\.attachMap\(\)/);
  assert.match(html, /try\s*\{[\s\S]*?api = initBarkmap\([\s\S]*?\}\s*catch\s*\(/);
  assert.match(html, /try\s*\{[\s\S]*?await withTimeout\(loadLeaflet\(\)[\s\S]*?\}\s*catch\s*\(/);
  assert.match(html, /function showMapFallback\(message\) \{[\s\S]*?removeAttribute\("role"\)/);
  assert.match(html, /Reports failed to load/);
  assert.equal((html.match(/showMapFallback\(/g) || []).length, 4);
});

test("collectReportForm requires a pending pin", () => {
  assert.throws(() => collectReportForm({}, null), /pick a location on the map first/);
});

test("Still-there vote persists through the list click handler", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const root = documentRoot();
  const api = initBarkmap({
    documentRoot: root,
    storage,
    textMode: true,
  });
  const button = {
    dataset: { vote: "confirm", id: created.id },
    closest(selector) {
      return selector === "button[data-vote]" ? button : null;
    },
  };
  root.list.click({ target: button });
  assert.equal(api.getReports()[0].confirms, 1);
  assert.equal(api.getReports()[0].lastConfirmedAt > created.lastConfirmedAt, true);
});

test("empty list in text mode tells you to locate, not click the map", () => {
  const root = documentRoot();
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: true,
  });
  assert.match(root.list.innerHTML, /Use Locate me, then submit the form/);
  assert.equal(/Click the map/.test(root.list.innerHTML), false);
  assert.equal(root.pending.textContent, "Pending: none — use Locate me.");
});

test("empty list in map mode still mentions clicking the map", () => {
  const root = documentRoot();
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: false,
  });
  assert.match(root.list.innerHTML, /Click the map or use Locate me, then submit the form/);
  assert.equal(root.pending.textContent, "Pending: none — click the map or use Locate me.");
});

test("filters that hide active reports say so", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    Date.now(),
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const humanBox = { checked: false };
  const root = documentRoot({
    extraQuery(selector) {
      if (selector === '[data-filter-target="human"]') return humanBox;
      return null;
    },
  });
  initBarkmap({
    documentRoot: root,
    storage,
    textMode: true,
  });
  assert.match(root.list.innerHTML, /No reports match the current filters/);
});

test("a throwing localStorage access is shown in the list and still thrown", () => {
  const root = documentRoot();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("blocked");
    },
  });
  try {
    assert.throws(() => initBarkmap({ documentRoot: root, textMode: true }), /blocked/);
    assert.match(root.list.innerHTML, /blocked/);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else delete globalThis.localStorage;
  }
});

test("corrupt storage is shown in the list and still thrown", () => {
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, "{");
  const root = documentRoot();
  assert.throws(
    () => initBarkmap({ documentRoot: root, storage, textMode: true }),
    SyntaxError,
  );
  assert.match(root.list.innerHTML, /<li class="empty">.+<\/li>/);
});

test("Locate me restores its label after a later success", () => {
  const calls = [];
  const button = {
    textContent: "Locate me (report stays in this browser)",
    addEventListener(type, handler) {
      if (type === "click") button.click = handler;
    },
  };
  const root = documentRoot({ locateButton: button });
  const api = initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: true,
    geolocation: {
      getCurrentPosition(success, failure, options) {
        calls.push({ success, failure, options });
      },
    },
  });
  button.click();
  assert.equal(button.textContent, "Locating...");
  assert.equal(calls[0].options.timeout, 10_000);
  assert.equal(calls[0].options.maximumAge, 0);
  calls[0].failure(new Error("denied"));
  assert.equal(button.textContent, "Location blocked");
  button.click();
  calls[1].success({ coords: { latitude: 22.32, longitude: 114.17 } });
  assert.equal(button.textContent, "Locate me (report stays in this browser)");
  assert.match(root.pending.textContent, /22\.32000, 114\.17000/);
  assert.equal(api.getReports().length, 0);
});

test("stale locate results do not clobber a newer request", () => {
  const calls = [];
  const button = {
    textContent: "Locate me (report stays in this browser)",
    addEventListener(type, handler) {
      if (type === "click") button.click = handler;
    },
  };
  const root = documentRoot({ locateButton: button });
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: true,
    geolocation: {
      getCurrentPosition(success, failure) {
        calls.push({ success, failure });
      },
    },
  });
  button.click();
  button.click();
  calls[1].success({ coords: { latitude: 22.32, longitude: 114.17 } });
  calls[0].failure(new Error("denied"));
  calls[0].success({ coords: { latitude: 1, longitude: 2 } });
  assert.equal(button.textContent, "Locate me (report stays in this browser)");
  assert.match(root.pending.textContent, /22\.32000, 114\.17000/);
});

test("submit stays disabled until a pin exists and after a save", () => {
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class {
    get(name) {
      return {
        target: "human",
        situation: "roaming",
        severity: "warning",
        note: "near the gate",
      }[name];
    }
  };
  const submitButton = { disabled: false };
  const form = {
    addEventListener(type, handler) {
      if (type === "submit") form.submit = handler;
    },
    reset() {
      submitButton.disabled = false;
    },
    querySelector(selector) {
      return selector === "button[type=submit]" ? submitButton : null;
    },
  };
  const root = documentRoot({ form });
  try {
    const api = initBarkmap({
      documentRoot: root,
      storage: memoryStorage(),
      textMode: true,
    });
    assert.equal(submitButton.disabled, true);
    api.setPendingLocation(22.32, 114.17);
    assert.equal(submitButton.disabled, false);
    form.submit({ preventDefault() {} });
    assert.equal(submitButton.disabled, true);
    assert.equal(api.getReports().length, 1);
    assert.match(root.pending.textContent, /Pending: none/);
    form.submit({ preventDefault() {} });
    assert.equal(api.getReports().length, 1);
    assert.match(root.pending.textContent, /Pending: none/);
  } finally {
    globalThis.FormData = OriginalFormData;
  }
});

test("open reports schedule one expiry refresh", () => {
  const originalSetTimeout = globalThis.setTimeout;
  const delays = [];
  globalThis.setTimeout = (fn, delay) => {
    delays.push(delay);
    return { unref() {} };
  };
  try {
    initBarkmap({
      documentRoot: documentRoot(),
      storage: memoryStorage(),
      textMode: true,
    });
    assert.deepEqual(delays, []);
    const created = createAggressiveDogReport(
      {
        latitude: 22.3193,
        longitude: 114.1694,
        target: "human",
        situation: "roaming",
        severity: "warning",
      },
      Date.now(),
    );
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, JSON.stringify([created]));
    initBarkmap({
      documentRoot: documentRoot(),
      storage,
      textMode: true,
    });
    assert.equal(delays.length, 1);
    assert.ok(delays[0] > REPORT_EXPIRY_MS - 60_000);
    assert.ok(delays[0] <= REPORT_EXPIRY_MS + 1);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("text mode offers a way back to the map", () => {
  const modeLink = { href: "?text=1", textContent: "Text-only mode" };
  const root = documentRoot({
    extraQuery(selector) {
      if (selector === "#mode-link") return modeLink;
      return null;
    },
  });
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: true,
  });
  assert.equal(modeLink.href, "?");
  assert.equal(modeLink.textContent, "Map mode");
});

test("map mode keeps the text-only link", () => {
  const modeLink = { href: "?text=1", textContent: "Text-only mode" };
  const root = documentRoot({
    extraQuery(selector) {
      if (selector === "#mode-link") return modeLink;
      return null;
    },
  });
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: false,
  });
  assert.equal(modeLink.href, "?text=1");
  assert.equal(modeLink.textContent, "Text-only mode");
});

test("text mode how-it-works tells you to locate, not click the map", () => {
  const howPin = { textContent: "Click / tap map to place intel — low bandwidth, coordinates only." };
  const root = documentRoot({
    extraQuery(selector) {
      if (selector === "#how-pin") return howPin;
      return null;
    },
  });
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: true,
  });
  assert.equal(howPin.textContent, "Use Locate me to place a pin — low bandwidth, coordinates only.");
});

test("map mode keeps the click-the-map how-it-works line", () => {
  const howPin = { textContent: "Click / tap map to place intel — low bandwidth, coordinates only." };
  const root = documentRoot({
    extraQuery(selector) {
      if (selector === "#how-pin") return howPin;
      return null;
    },
  });
  initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: false,
  });
  assert.equal(howPin.textContent, "Click / tap map to place intel — low bandwidth, coordinates only.");
});

test("a vote reloads storage so another session's report is kept", () => {
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class {
    get(name) {
      return {
        target: "human",
        situation: "roaming",
        severity: "warning",
        note: "second session",
      }[name];
    }
  };
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const submitButton = { disabled: false };
  const form = {
    addEventListener(type, handler) {
      if (type === "submit") form.submit = handler;
    },
    reset() {},
    querySelector(selector) {
      return selector === "button[type=submit]" ? submitButton : null;
    },
  };
  const voter = documentRoot();
  const writer = documentRoot({ form });
  try {
    const voterApi = initBarkmap({
      documentRoot: voter,
      storage,
      textMode: true,
    });
    const writerApi = initBarkmap({
      documentRoot: writer,
      storage,
      textMode: true,
    });
    writerApi.setPendingLocation(22.32, 114.17);
    form.submit({ preventDefault() {} });
    const button = {
      dataset: { vote: "confirm", id: created.id },
      closest(selector) {
        return selector === "button[data-vote]" ? button : null;
      },
    };
    voter.list.click({ target: button });
    const stored = JSON.parse(storage.getItem(STORAGE_KEY));
    assert.equal(stored.length, 2);
    assert.equal(stored.find((report) => report.id === created.id).confirms, 1);
    assert.equal(voterApi.getReports().length, 2);
  } finally {
    globalThis.FormData = OriginalFormData;
  }
});

test("a storage event reloads reports written by another tab", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  const later = createAggressiveDogReport(
    {
      latitude: 22.32,
      longitude: 114.17,
      target: "dog",
      situation: "roaming",
      severity: "chase",
    },
    1_700_000_000_100,
  );
  const listeners = {};
  const previousWindow = globalThis.window;
  globalThis.window = {
    addEventListener(type, handler) {
      listeners[type] = handler;
    },
  };
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  try {
    const root = documentRoot();
    const api = initBarkmap({
      documentRoot: root,
      storage,
      textMode: true,
    });
    assert.equal(typeof listeners.storage, "function");
    storage.setItem(STORAGE_KEY, JSON.stringify([created, later]));
    listeners.storage({ key: STORAGE_KEY });
    assert.equal(api.getReports().length, 2);
    assert.equal(api.getReports()[1].id, later.id);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("a later successful vote clears the status line", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  let failSaves = true;
  const storage = {
    getItem: () => JSON.stringify([created]),
    setItem: () => {
      if (failSaves) throw new Error("quota exceeded");
    },
  };
  const root = documentRoot();
  const api = initBarkmap({
    documentRoot: root,
    storage,
    textMode: true,
  });
  const button = {
    dataset: { vote: "confirm", id: created.id },
    closest(selector) {
      return selector === "button[data-vote]" ? button : null;
    },
  };
  assert.throws(() => root.list.click({ target: button }), /quota exceeded/);
  assert.equal(root.warning.textContent, "quota exceeded");
  failSaves = false;
  root.list.click({ target: button });
  assert.equal(root.warning.textContent, "");
  assert.equal(api.getReports()[0].confirms, 1);
});

test("a failed vote is shown on the status line and rethrown", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const root = documentRoot();
  const api = initBarkmap({
    documentRoot: root,
    storage,
    textMode: true,
  });
  storage.setItem = () => {
    throw new Error("quota exceeded");
  };
  const button = {
    dataset: { vote: "confirm", id: created.id },
    closest(selector) {
      return selector === "button[data-vote]" ? button : null;
    },
  };
  assert.throws(() => root.list.click({ target: button }), /quota exceeded/);
  assert.equal(root.warning.textContent, "quota exceeded");
  assert.equal(api.getReports()[0].confirms, 0);
});

test("duplicate warning reloads storage so another session's nearby report counts", () => {
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class {
    get(name) {
      return {
        target: "human",
        situation: "roaming",
        severity: "warning",
        note: "second session",
      }[name];
    }
  };
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    Date.now(),
  );
  const storage = memoryStorage();
  const submitButton = { disabled: false };
  const form = {
    addEventListener(type, handler) {
      if (type === "submit") form.submit = handler;
    },
    reset() {},
    querySelector(selector) {
      return selector === "button[type=submit]" ? submitButton : null;
    },
  };
  const root = documentRoot({ form });
  try {
    const api = initBarkmap({
      documentRoot: root,
      storage,
      textMode: true,
    });
    storage.setItem(STORAGE_KEY, JSON.stringify([created]));
    api.setPendingLocation(22.3194, 114.1695);
    form.submit({ preventDefault() {} });
    assert.equal(
      root.warning.textContent,
      "Heads up: 1 nearby human-directed report already exists. Yours was still saved.",
    );
    assert.equal(JSON.parse(storage.getItem(STORAGE_KEY)).length, 2);
  } finally {
    globalThis.FormData = OriginalFormData;
  }
});

test("duplicate warning is singular and clears when the pin moves", () => {
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class {
    get(name) {
      return {
        target: "human",
        situation: "roaming",
        severity: "warning",
        note: "second",
      }[name];
    }
  };
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    Date.now(),
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const submitButton = { disabled: false };
  const form = {
    addEventListener(type, handler) {
      if (type === "submit") form.submit = handler;
    },
    reset() {},
    querySelector(selector) {
      return selector === "button[type=submit]" ? submitButton : null;
    },
  };
  const root = documentRoot({ form });
  try {
    const api = initBarkmap({
      documentRoot: root,
      storage,
      textMode: true,
    });
    api.setPendingLocation(22.3194, 114.1695);
    form.submit({ preventDefault() {} });
    assert.equal(
      root.warning.textContent,
      "Heads up: 1 nearby human-directed report already exists. Yours was still saved.",
    );
    api.setPendingLocation(22.4, 114.3);
    assert.equal(root.warning.textContent, "");
  } finally {
    globalThis.FormData = OriginalFormData;
  }
});

test("a failed save is shown on the pending line and rethrown", () => {
  const OriginalFormData = globalThis.FormData;
  globalThis.FormData = class {
    get(name) {
      return {
        target: "human",
        situation: "roaming",
        severity: "warning",
        note: "near the gate",
      }[name];
    }
  };
  const form = {
    addEventListener(type, handler) {
      if (type === "submit") form.submit = handler;
    },
    reset() {},
    querySelector() {
      return null;
    },
  };
  const storage = memoryStorage();
  storage.setItem = () => {
    throw new Error("quota exceeded");
  };
  const root = documentRoot({ form });
  try {
    const api = initBarkmap({
      documentRoot: root,
      storage,
      textMode: true,
    });
    api.setPendingLocation(22.32, 114.17);
    assert.throws(() => form.submit({ preventDefault() {} }), /quota exceeded/);
    assert.equal(root.pending.textContent, "quota exceeded");
    assert.equal(api.getReports().length, 0);
  } finally {
    globalThis.FormData = OriginalFormData;
  }
});

test("map attaches after Leaflet loads and keeps a pending pin", () => {
  const root = documentRoot();
  const api = initBarkmap({
    documentRoot: root,
    storage: memoryStorage(),
    textMode: false,
  });
  api.setPendingLocation(22.32, 114.17);
  const leaflet = installLeaflet();
  try {
    api.attachMap();
    assert.equal(leaflet.mapRoot, root.map);
    assert.equal(leaflet.clicks.length, 1);
    assert.equal(leaflet.openPopupCount, 1);
    api.attachMap();
    assert.equal(leaflet.openPopupCount, 1);
  } finally {
    leaflet.restore();
  }
});

test("report pins do not bubble clicks into a new pending pin", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    Date.now(),
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const leaflet = installLeaflet();
  try {
    initBarkmap({
      documentRoot: documentRoot(),
      storage,
      textMode: false,
    });
    assert.ok(leaflet.circleMarkers.length >= 1);
    for (const marker of leaflet.circleMarkers) {
      assert.equal(marker.options.bubblingMouseEvents, false);
    }
  } finally {
    leaflet.restore();
  }
});

test("pins that share a fuzzed point keep the worst severity", () => {
  const now = Date.now();
  const warning = createAggressiveDogReport(
    {
      latitude: 22.31937,
      longitude: 114.16941,
      target: "human",
      situation: "roaming",
      severity: "warning",
      note: "older warning",
    },
    now,
  );
  const bite = createAggressiveDogReport(
    {
      latitude: 22.31944,
      longitude: 114.16948,
      target: "dog",
      situation: "roaming",
      severity: "bite",
      note: "newer bite",
    },
    now + 1000,
  );
  const far = createAggressiveDogReport(
    {
      latitude: 22.4,
      longitude: 114.3,
      target: "cat",
      situation: "yard",
      severity: "chase",
    },
    now + 2000,
  );
  assert.equal(warning.fuzzedLatitude, bite.fuzzedLatitude);
  assert.equal(warning.fuzzedLongitude, bite.fuzzedLongitude);
  assert.notEqual(far.fuzzedLatitude, bite.fuzzedLatitude);
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([warning, bite, far]));
  const leaflet = installLeaflet();
  try {
    initBarkmap({
      documentRoot: documentRoot(),
      storage,
      textMode: false,
    });
    assert.equal(leaflet.circleMarkers.length, 2);
    const piled = leaflet.circleMarkers.find((marker) => marker.latLng[0] === bite.fuzzedLatitude);
    const distant = leaflet.circleMarkers.find((marker) => marker.latLng[0] === far.fuzzedLatitude);
    assert.equal(piled.options.color, "#dc2626");
    assert.equal(piled.options.bubblingMouseEvents, false);
    assert.match(piled.popup, /2 reports in this ~100m/);
    assert.match(piled.popup, /newer bite/);
    assert.match(piled.popup, /older warning/);
    assert.equal(distant.options.color, "#f97316");
  } finally {
    leaflet.restore();
  }
});

test("a vote keeps focus on that action", () => {
  const created = createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
    },
    1_700_000_000_000,
  );
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify([created]));
  const root = documentRoot();
  let focused = null;
  const button = {
    dataset: { vote: "confirm", id: created.id },
    closest(selector) {
      return selector === "button[data-vote]" ? button : null;
    },
    focus() {
      focused = button;
    },
  };
  root.activeElement = button;
  root.list.querySelector = (selector) => (selector.includes(created.id) && selector.includes("confirm") ? button : null);
  initBarkmap({
    documentRoot: root,
    storage,
    textMode: true,
  });
  assert.equal(focused, button);
  focused = null;
  root.list.click({ target: button });
  assert.equal(focused, button);
  assert.equal(root.list.querySelector(`button[data-vote="confirm"][data-id="${created.id}"]`), button);
});

test("pending popup opens when the pin moves, not on later refreshes", () => {
  const leaflet = installLeaflet();
  try {
    const root = documentRoot();
    const api = initBarkmap({
      documentRoot: root,
      storage: memoryStorage(),
      textMode: false,
    });
    assert.equal(leaflet.mapRoot, root.map);
    assert.equal(leaflet.clicks.length, 1);
    leaflet.clicks[0]({ latlng: { lat: 22.32, lng: 114.17 } });
    assert.equal(leaflet.openPopupCount, 1);
    api.rerender();
    assert.equal(leaflet.openPopupCount, 1);
    leaflet.clicks[0]({ latlng: { lat: 22.33, lng: 114.18 } });
    assert.equal(leaflet.openPopupCount, 2);
    api.rerender();
    assert.equal(leaflet.openPopupCount, 2);
  } finally {
    leaflet.restore();
  }
});
