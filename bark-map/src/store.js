import { assertStoredReport, pruneVisibleReports, voteOnReport } from "./reports.js";

const STORAGE_KEY = "barkmap.reports.v1";
const MAX_STORED_REPORTS = 500;

function loadStoredReports(storage) {
  if (!storage || typeof storage.getItem !== "function") {
    throw new TypeError("storage must expose getItem");
  }
  const raw = storage.getItem(STORAGE_KEY);
  if (raw === null || raw === undefined || raw === "") return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new TypeError("stored reports must be an array");
  for (const report of parsed) assertStoredReport(report);
  return parsed;
}

function saveStoredReports(storage, reports) {
  if (!storage || typeof storage.setItem !== "function") {
    throw new TypeError("storage must expose setItem");
  }
  if (!Array.isArray(reports)) throw new TypeError("reports must be an array");
  for (const report of reports) assertStoredReport(report);
  const capped = reports.slice(-MAX_STORED_REPORTS);
  storage.setItem(STORAGE_KEY, JSON.stringify(capped));
  return capped;
}

function appendStoredReport(storage, report, now = Date.now()) {
  const stored = saveStoredReports(storage, [...loadStoredReports(storage), report]);
  return { visible: pruneVisibleReports(stored, now), stored };
}

function voteOnStoredReport(storage, id, kind, now = Date.now()) {
  const stored = loadStoredReports(storage);
  if (!stored.some((report) => report.id === id)) {
    throw new RangeError(`no stored report with id ${String(id)}`);
  }
  return saveStoredReports(
    storage,
    stored.map((report) => (report.id === id ? voteOnReport(report, kind, now) : report)),
  );
}

export {
  STORAGE_KEY,
  MAX_STORED_REPORTS,
  loadStoredReports,
  saveStoredReports,
  appendStoredReport,
  voteOnStoredReport,
};
