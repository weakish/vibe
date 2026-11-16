import {
  REPORT_TARGETS,
  REPORT_SEVERITIES,
  createAggressiveDogReport,
  pruneVisibleReports,
  findDuplicateReports,
  filterVisibleReports,
  nextReportExpiryAt,
} from "./reports.js";
import { STORAGE_KEY, loadStoredReports, appendStoredReport, voteOnStoredReport } from "./store.js";

const TARGET_EMOJI = Object.freeze({ human: "🧍", dog: "🐕", cat: "🐈" });
const SEVERITY_COLOR = Object.freeze({ warning: "#eab308", chase: "#f97316", bite: "#dc2626" });
// setTimeout delays above this wrap a signed 32-bit int and fire immediately.
const MAX_TIMEOUT_MS = 2_147_483_647;
const GEOLOCATION_TIMEOUT_MS = 10_000;

function duplicateSightingWarning(count, target) {
  const reportWord = count === 1 ? "report already exists" : "reports already exist";
  return `Heads up: ${count} nearby ${target}-directed ${reportWord}. Yours was still saved.`;
}

function targetEmoji(target) {
  return Object.hasOwn(TARGET_EMOJI, target) ? TARGET_EMOJI[target] : "🐶";
}

const SEVERITY_RANK = Object.freeze({ warning: 0, chase: 1, bite: 2 });

function severityColor(severity) {
  return Object.hasOwn(SEVERITY_COLOR, severity) ? SEVERITY_COLOR[severity] : "#666";
}

function worstSeverity(reports) {
  let worst = reports[0].severity;
  for (const report of reports) {
    if ((SEVERITY_RANK[report.severity] ?? -1) > (SEVERITY_RANK[worst] ?? -1)) worst = report.severity;
  }
  return worst;
}

function groupReportsByFuzzedPoint(reports) {
  const groups = [];
  const indexByPoint = new Map();
  for (const report of reports) {
    const key = `${report.fuzzedLatitude},${report.fuzzedLongitude}`;
    const index = indexByPoint.get(key);
    if (index === undefined) {
      indexByPoint.set(key, groups.length);
      groups.push([report]);
    } else {
      groups[index].push(report);
    }
  }
  return groups;
}

function markerPopupHtml(reports, at) {
  if (reports.length === 1) {
    const report = reports[0];
    const { meta, votes } = describeReport(report, at);
    const note = report.note ? `<br>${escapeHtmlText(report.note)}` : "";
    return `<b>${targetEmoji(report.target)} aggressive dog</b><br>${escapeHtmlText(meta)} · ${escapeHtmlText(votes)}${note}`;
  }
  const items = reports.map((report) => {
    const { meta, votes } = describeReport(report, at);
    const note = report.note ? `<br>${escapeHtmlText(report.note)}` : "";
    return `${targetEmoji(report.target)} ${escapeHtmlText(meta)} · ${escapeHtmlText(votes)}${note}`;
  });
  return `<b>${reports.length} reports in this ~100m</b><br>${items.join("<br><br>")}`;
}

function focusedVoteButton(documentRoot) {
  const active = documentRoot.activeElement;
  if (!active || typeof active.closest !== "function") return null;
  const button = active.closest("button[data-vote]");
  if (!button?.dataset.id || !button.dataset.vote) return null;
  return button;
}

function cssAttributeEscape(value) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return String(value).replace(/["\\]/g, "\\$&");
}

function restoreFocusedVoteButton(listElement, button) {
  if (!button || !listElement || typeof listElement.querySelector !== "function") return;
  const selector = `button[data-vote="${cssAttributeEscape(button.dataset.vote)}"][data-id="${cssAttributeEscape(button.dataset.id)}"]`;
  const next = listElement.querySelector(selector);
  if (next && typeof next.focus === "function") next.focus();
}

function escapeHtmlText(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatReportAge(createdAt, now) {
  const minutes = Math.max(0, Math.round((now - createdAt) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function describeReport(report, now) {
  const emoji = targetEmoji(report.target);
  const meta = `${report.target} · ${report.situation} · ${report.severity} · ${formatReportAge(report.createdAt, now)}`;
  const votes = `+${report.confirms}/-${report.disputes}`;
  return { emoji, meta, votes };
}

function readFilterState(documentRoot) {
  const targets = REPORT_TARGETS.filter((target) => {
    const box = documentRoot.querySelector(`[data-filter-target="${target}"]`);
    return !box || box.checked;
  });
  const severities = REPORT_SEVERITIES.filter((severity) => {
    const box = documentRoot.querySelector(`[data-filter-severity="${severity}"]`);
    return !box || box.checked;
  });
  return { targets, severities };
}

function pendingNoneMessage(textMode) {
  return textMode
    ? "Pending: none — use Locate me."
    : "Pending: none — click the map or use Locate me.";
}

function emptyReportsMessage(textMode) {
  return textMode
    ? "No active reports. Use Locate me, then submit the form."
    : "No active reports. Click the map or use Locate me, then submit the form.";
}

function renderReportList(listElement, reports, now, { filteredOut = false, textMode = false } = {}) {
  const visible = pruneVisibleReports(reports, now);
  if (visible.length === 0) {
    const message = filteredOut ? "No reports match the current filters." : emptyReportsMessage(textMode);
    listElement.innerHTML = `<li class="empty">${message}</li>`;
    return;
  }
  listElement.innerHTML = visible
    .map((report) => {
      const { emoji, meta, votes } = describeReport(report, now);
      const safeNote = report.note ? `<p class="note">${escapeHtmlText(report.note)}</p>` : "";
      return `<li data-report-id="${escapeHtmlText(report.id)}">
        <span class="marker" style="border-color:${severityColor(report.severity)}">${emoji}</span>
        <div class="body"><div class="meta">${escapeHtmlText(meta)} · ${escapeHtmlText(votes)}</div>${safeNote}
        <div class="actions">
          <button type="button" data-vote="confirm" data-id="${escapeHtmlText(report.id)}">Still there</button>
          <button type="button" data-vote="dispute" data-id="${escapeHtmlText(report.id)}">Gone / false</button>
        </div></div></li>`;
    })
    .join("");
}

function collectReportForm(formElement, pendingLocation) {
  if (!pendingLocation) throw new Error("pick a location on the map first");
  const data = new FormData(formElement);
  return {
    latitude: pendingLocation.latitude,
    longitude: pendingLocation.longitude,
    target: String(data.get("target") ?? ""),
    situation: String(data.get("situation") ?? ""),
    severity: String(data.get("severity") ?? ""),
    note: String(data.get("note") ?? ""),
  };
}

function initBarkmap({
  documentRoot = document,
  storage,
  mapMountId = "map",
  textMode = typeof location !== "undefined" && new URLSearchParams(location.search).get("text") === "1",
  geolocation = typeof navigator === "undefined" ? undefined : navigator.geolocation,
} = {}) {
  const now = () => Date.now();
  const listElement = documentRoot.querySelector("#report-list");
  const formElement = documentRoot.querySelector("#report-form");
  const pendingElement = documentRoot.querySelector("#pending-location");
  const mapElement = documentRoot.querySelector(`#${mapMountId}`);
  const onlineDot = documentRoot.querySelector("#online-dot");
  let reports;
  let reportStorage;
  try {
    reportStorage = storage === undefined ? globalThis.localStorage : storage;
    reports = loadStoredReports(reportStorage);
  } catch (error) {
    if (listElement) {
      listElement.innerHTML = `<li class="empty">${escapeHtmlText(error.message)}</li>`;
    }
    throw error;
  }
  let pendingLocation = null;
  let syncSubmitEnabled = () => {};
  let expiryTimer = null;

  if (textMode) {
    const modeLink = documentRoot.querySelector("#mode-link");
    if (modeLink) {
      modeLink.href = "?";
      modeLink.textContent = "Map mode";
    }
    const howPin = documentRoot.querySelector("#how-pin");
    if (howPin) {
      howPin.textContent = "Use Locate me to place a pin — low bandwidth, coordinates only.";
    }
  }

  const refreshOnlineDot = () => {
    if (!onlineDot) return;
    const online = typeof navigator === "undefined" ? true : navigator.onLine;
    onlineDot.dataset.state = online ? "online" : "offline";
    onlineDot.textContent = online ? "● online" : "● offline";
  };

  const visibleReports = (at = now()) => {
    const { targets, severities } = readFilterState(documentRoot);
    return filterVisibleReports(reports, { targets, severities }, at);
  };

  const rerender = () => {
    const at = now();
    const voteButton = listElement ? focusedVoteButton(documentRoot) : null;
    if (listElement) {
      const visible = visibleReports(at);
      const filteredOut = visible.length === 0 && pruneVisibleReports(reports, at).length > 0;
      renderReportList(listElement, visible, at, { filteredOut, textMode });
      restoreFocusedVoteButton(listElement, voteButton);
    }
    renderMapMarkers({ at });
    scheduleExpiryRefresh(at);
  };

  let leafletMap = null;
  let markerLayer = null;
  let pendingMarker = null;

  const scheduleExpiryRefresh = (at) => {
    if (expiryTimer !== null) clearTimeout(expiryTimer);
    expiryTimer = null;
    const expiryAt = nextReportExpiryAt(reports, at);
    if (expiryAt === null) return;
    const delay = expiryAt - at;
    if (delay <= 0) return;
    expiryTimer = setTimeout(() => {
      expiryTimer = null;
      rerender();
    }, Math.min(delay, MAX_TIMEOUT_MS));
    if (typeof expiryTimer.unref === "function") expiryTimer.unref();
  };

  const renderMapMarkers = ({ openPendingPopup = false, at = now() } = {}) => {
    if (!leafletMap || !markerLayer || typeof window === "undefined" || !window.L) return;
    markerLayer.clearLayers();
    // 3-decimal fuzzing piles distinct reports on one coordinate. One pin uses the
    // worst severity, or a bite is painted under an older warning.
    for (const group of groupReportsByFuzzedPoint(visibleReports(at))) {
      const report = group[0];
      const marker = window.L.circleMarker([report.fuzzedLatitude, report.fuzzedLongitude], {
        radius: 10,
        color: severityColor(worstSeverity(group)),
        weight: 3,
        fillOpacity: 0.35,
        // Path defaults this to true, so a pin click would also hit the map click handler.
        bubblingMouseEvents: false,
      });
      marker.bindPopup(markerPopupHtml(group, at));
      marker.addTo(markerLayer);
    }
    if (pendingLocation && window.L) {
      const latLng = [pendingLocation.latitude, pendingLocation.longitude];
      if (!pendingMarker) {
        pendingMarker = window.L.marker(latLng).addTo(leafletMap).bindPopup("New report here");
      } else {
        pendingMarker.setLatLng(latLng);
      }
      if (openPendingPopup) pendingMarker.openPopup();
    } else if (pendingMarker && leafletMap) {
      leafletMap.removeLayer(pendingMarker);
      pendingMarker = null;
    }
  };

  const setPendingLocation = (latitude, longitude) => {
    pendingLocation = { latitude, longitude };
    if (pendingElement) {
      pendingElement.textContent = `Pending: ${latitude.toFixed(5)}, ${longitude.toFixed(5)} (fuzzed to ~100m on save)`;
    }
    const warning = documentRoot.querySelector("#duplicate-warning");
    if (warning) warning.textContent = "";
    renderMapMarkers({ openPendingPopup: true });
    syncSubmitEnabled();
  };

  const attachMap = () => {
    if (textMode || leafletMap || !mapElement || typeof window === "undefined" || !window.L) return;
    const center = pendingLocation
      ? [pendingLocation.latitude, pendingLocation.longitude]
      : [22.3193, 114.1694];
    const zoom = pendingLocation ? 15 : 12;
    leafletMap = window.L.map(mapElement).setView(center, zoom);
    window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(leafletMap);
    markerLayer = window.L.layerGroup().addTo(leafletMap);
    leafletMap.on("click", (event) => setPendingLocation(event.latlng.lat, event.latlng.lng));
    renderMapMarkers({ openPendingPopup: Boolean(pendingLocation) });
  };
  attachMap();

  if (formElement) {
    const submitButton = formElement.querySelector("button[type=submit]");
    syncSubmitEnabled = () => {
      if (submitButton) submitButton.disabled = pendingLocation === null;
    };
    syncSubmitEnabled();
    formElement.addEventListener("submit", (event) => {
      event.preventDefault();
      if (submitButton?.disabled) return;
      try {
        const at = now();
        const input = collectReportForm(formElement, pendingLocation);
        const created = createAggressiveDogReport(input, at);
        const persisted = appendStoredReport(reportStorage, created, at);
        reports = persisted.stored;
        const duplicates = findDuplicateReports(created, reports, at);
        pendingLocation = null;
        if (pendingElement) pendingElement.textContent = pendingNoneMessage(textMode);
        formElement.reset();
        syncSubmitEnabled();
        rerender();
        const warning = documentRoot.querySelector("#duplicate-warning");
        if (warning) {
          warning.textContent = duplicates.length > 0 ? duplicateSightingWarning(duplicates.length, created.target) : "";
        }
      } catch (error) {
        if (pendingElement) pendingElement.textContent = error.message;
        throw error;
      }
    });
  }

  if (listElement) {
    listElement.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-vote]");
      if (!button) return;
      const id = button.dataset.id;
      const kind = button.dataset.vote;
      try {
        reports = voteOnStoredReport(reportStorage, id, kind, now());
        const warning = documentRoot.querySelector("#duplicate-warning");
        if (warning) warning.textContent = "";
        rerender();
      } catch (error) {
        const warning = documentRoot.querySelector("#duplicate-warning");
        if (warning) warning.textContent = error.message;
        throw error;
      }
    });
  }

  documentRoot.querySelectorAll("[data-filter-target],[data-filter-severity]").forEach((box) => {
    box.addEventListener("change", rerender);
  });

  const locateButton = documentRoot.querySelector("#locate-me");
  if (locateButton) {
    const locateLabel = locateButton.textContent;
    let locateRequest = 0;
    locateButton.addEventListener("click", () => {
      if (!geolocation || typeof geolocation.getCurrentPosition !== "function") {
        locateButton.textContent = "Geolocation unavailable";
        return;
      }
      const request = ++locateRequest;
      locateButton.textContent = "Locating...";
      geolocation.getCurrentPosition(
        (position) => {
          if (request !== locateRequest) return;
          locateButton.textContent = locateLabel;
          const { latitude, longitude } = position.coords;
          if (leafletMap) leafletMap.setView([latitude, longitude], 15);
          setPendingLocation(latitude, longitude);
        },
        () => {
          if (request !== locateRequest) return;
          locateButton.textContent = "Location blocked";
        },
        // maximumAge: 0 rejects a cached fix so the pending pin is not last week's GPS.
        { timeout: GEOLOCATION_TIMEOUT_MS, maximumAge: 0 },
      );
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", refreshOnlineDot);
    window.addEventListener("offline", refreshOnlineDot);
    window.addEventListener("storage", (event) => {
      if (event.key !== STORAGE_KEY && event.key !== null) return;
      try {
        reports = loadStoredReports(reportStorage);
        rerender();
      } catch (error) {
        if (listElement) {
          listElement.innerHTML = `<li class="empty">${escapeHtmlText(error.message)}</li>`;
        }
        throw error;
      }
    });
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") rerender();
    });
  }
  if (pendingElement && pendingLocation === null) {
    pendingElement.textContent = pendingNoneMessage(textMode);
  }
  refreshOnlineDot();
  rerender();
  return {
    getReports: () => [...reports],
    setPendingLocation,
    rerender,
    attachMap,
  };
}

export { initBarkmap, renderReportList, collectReportForm, describeReport, escapeHtmlText };
