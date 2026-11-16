const REPORT_TARGETS = Object.freeze(["human", "dog", "cat"]);
const REPORT_SITUATIONS = Object.freeze(["roaming", "off-leash", "leashed", "yard"]);
const REPORT_SEVERITIES = Object.freeze(["warning", "chase", "bite"]);
const REPORT_EXPIRY_MS = 24 * 60 * 60 * 1000;
const MAX_VISIBLE_REPORTS = 100;
const DUPLICATE_RADIUS_METERS = 150;
const DUPLICATE_WINDOW_MS = 60 * 60 * 1000;
const REMOVAL_DISPUTE_FLOOR = 3;
const REMOVAL_DISPUTE_MARGIN = 2;
const NOTE_MAX_LENGTH = 280;
const FUZZ_DECIMALS = 3;

function assertValidLatitude(latitude) {
  if (typeof latitude !== "number" || Number.isNaN(latitude) || latitude < -90 || latitude > 90) {
    throw new RangeError(`latitude must be a number between -90 and 90, got ${String(latitude)}`);
  }
}

function assertValidLongitude(longitude) {
  if (typeof longitude !== "number" || Number.isNaN(longitude) || longitude < -180 || longitude > 180) {
    throw new RangeError(`longitude must be a number between -180 and 180, got ${String(longitude)}`);
  }
}

function dropTrailingHighSurrogate(text) {
  if (text.length === 0) return text;
  const last = text.charCodeAt(text.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) return text.slice(0, -1);
  return text;
}

function sanitizeReportNote(note) {
  if (note === undefined || note === null) return "";
  if (typeof note !== "string") throw new TypeError("note must be a string");
  const collapsedWhitespace = note.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  return dropTrailingHighSurrogate(collapsedWhitespace.slice(0, NOTE_MAX_LENGTH));
}

function fuzzCoordinate(value) {
  const factor = 10 ** FUZZ_DECIMALS;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

function fuzzReportLocation(latitude, longitude) {
  assertValidLatitude(latitude);
  assertValidLongitude(longitude);
  return { latitude: fuzzCoordinate(latitude), longitude: fuzzCoordinate(longitude) };
}

function assertStoredReport(report) {
  if (!report || typeof report !== "object") throw new TypeError("stored report must be an object");
  if (typeof report.id !== "string" || report.id.length === 0) {
    throw new TypeError("stored report id must be a non-empty string");
  }
  assertValidLatitude(report.latitude);
  assertValidLongitude(report.longitude);
  assertValidLatitude(report.fuzzedLatitude);
  assertValidLongitude(report.fuzzedLongitude);
  if (!REPORT_TARGETS.includes(report.target)) {
    throw new RangeError(`target must be one of ${REPORT_TARGETS.join(", ")}, got ${String(report.target)}`);
  }
  if (!REPORT_SITUATIONS.includes(report.situation)) {
    throw new RangeError(`situation must be one of ${REPORT_SITUATIONS.join(", ")}, got ${String(report.situation)}`);
  }
  if (!REPORT_SEVERITIES.includes(report.severity)) {
    throw new RangeError(`severity must be one of ${REPORT_SEVERITIES.join(", ")}, got ${String(report.severity)}`);
  }
  if (typeof report.note !== "string") throw new TypeError("note must be a string");
  if (typeof report.createdAt !== "number" || !Number.isFinite(report.createdAt)) {
    throw new TypeError("createdAt must be a unix-ms number");
  }
  if (typeof report.lastConfirmedAt !== "number" || !Number.isFinite(report.lastConfirmedAt)) {
    throw new TypeError("lastConfirmedAt must be a unix-ms number");
  }
  if (typeof report.confirms !== "number" || !Number.isInteger(report.confirms) || report.confirms < 0) {
    throw new TypeError("confirms must be a non-negative integer");
  }
  if (typeof report.disputes !== "number" || !Number.isInteger(report.disputes) || report.disputes < 0) {
    throw new TypeError("disputes must be a non-negative integer");
  }
  if (report.status !== "active" && report.status !== "removed") {
    throw new RangeError(`status must be "active" or "removed", got ${String(report.status)}`);
  }
}

function generateReportId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `r-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

function createAggressiveDogReport(input, now = Date.now()) {
  if (!input || typeof input !== "object") throw new TypeError("report input must be an object");
  const { latitude, longitude, target, situation, severity, note } = input;
  assertValidLatitude(latitude);
  assertValidLongitude(longitude);
  if (!REPORT_TARGETS.includes(target)) {
    throw new RangeError(`target must be one of ${REPORT_TARGETS.join(", ")}, got ${String(target)}`);
  }
  if (!REPORT_SITUATIONS.includes(situation)) {
    throw new RangeError(`situation must be one of ${REPORT_SITUATIONS.join(", ")}, got ${String(situation)}`);
  }
  if (!REPORT_SEVERITIES.includes(severity)) {
    throw new RangeError(`severity must be one of ${REPORT_SEVERITIES.join(", ")}, got ${String(severity)}`);
  }
  if (typeof now !== "number" || !Number.isFinite(now)) throw new TypeError("now must be a unix-ms number");
  const fuzzed = fuzzReportLocation(latitude, longitude);
  return {
    id: generateReportId(),
    latitude,
    longitude,
    fuzzedLatitude: fuzzed.latitude,
    fuzzedLongitude: fuzzed.longitude,
    target,
    situation,
    severity,
    note: sanitizeReportNote(note),
    createdAt: now,
    lastConfirmedAt: now,
    confirms: 0,
    disputes: 0,
    status: "active",
  };
}

function shouldRemoveReport(report) {
  return (
    report.disputes >= REMOVAL_DISPUTE_FLOOR &&
    report.disputes - report.confirms >= REMOVAL_DISPUTE_MARGIN
  );
}

function voteOnReport(report, kind, now = Date.now()) {
  assertStoredReport(report);
  if (kind !== "confirm" && kind !== "dispute") {
    throw new RangeError(`vote kind must be "confirm" or "dispute", got ${String(kind)}`);
  }
  if (typeof now !== "number" || !Number.isFinite(now)) throw new TypeError("now must be a unix-ms number");
  const updated = { ...report };
  if (kind === "confirm") {
    updated.confirms += 1;
    updated.lastConfirmedAt = now;
  } else {
    updated.disputes += 1;
  }
  if (shouldRemoveReport(updated)) updated.status = "removed";
  return updated;
}

function confirmStillThere(report, now = Date.now()) {
  return voteOnReport(report, "confirm", now);
}

function isReportExpiredByTime(report, now = Date.now()) {
  if (typeof now !== "number" || !Number.isFinite(now)) throw new TypeError("now must be a unix-ms number");
  return now - report.lastConfirmedAt > REPORT_EXPIRY_MS;
}

function isReportVisible(report, now = Date.now()) {
  return report.status === "active" && !isReportExpiredByTime(report, now);
}

function nextReportExpiryAt(reports, now = Date.now()) {
  if (!Array.isArray(reports)) throw new TypeError("reports must be an array");
  if (typeof now !== "number" || !Number.isFinite(now)) throw new TypeError("now must be a unix-ms number");
  let nextExpiryAt = null;
  for (const report of reports) {
    if (!isReportVisible(report, now)) continue;
    const expiryAt = report.lastConfirmedAt + REPORT_EXPIRY_MS + 1;
    if (nextExpiryAt === null || expiryAt < nextExpiryAt) nextExpiryAt = expiryAt;
  }
  return nextExpiryAt;
}

function pruneVisibleReports(reports, now = Date.now()) {
  if (!Array.isArray(reports)) throw new TypeError("reports must be an array");
  return reports
    .filter((report) => isReportVisible(report, now))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, MAX_VISIBLE_REPORTS);
}

function haversineMeters(aLatitude, aLongitude, bLatitude, bLongitude) {
  const earthRadiusMeters = 6371000;
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const deltaLat = toRadians(bLatitude - aLatitude);
  const deltaLng = toRadians(bLongitude - aLongitude);
  const chord =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(toRadians(aLatitude)) * Math.cos(toRadians(bLatitude)) * Math.sin(deltaLng / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.sqrt(chord));
}

function metersBetweenReportLocations(left, right) {
  // The 0.001° display grid is ~150m across, so fuzzed pins miss or invent
  // duplicates at DUPLICATE_RADIUS_METERS. Prefer the stored raw pin.
  return haversineMeters(
    left.latitude ?? left.fuzzedLatitude,
    left.longitude ?? left.fuzzedLongitude,
    right.latitude ?? right.fuzzedLatitude,
    right.longitude ?? right.fuzzedLongitude,
  );
}

function findDuplicateReports(candidate, reports, now = Date.now()) {
  if (!candidate || typeof candidate !== "object") throw new TypeError("candidate must be an object");
  if (!Array.isArray(reports)) throw new TypeError("reports must be an array");
  return reports.filter((other) => {
    if (other.id === candidate.id) return false;
    if (!isReportVisible(other, now)) return false;
    if (other.target !== candidate.target) return false;
    if (Math.abs(other.createdAt - candidate.createdAt) > DUPLICATE_WINDOW_MS) return false;
    return metersBetweenReportLocations(candidate, other) <= DUPLICATE_RADIUS_METERS;
  });
}

function filterVisibleReports(
  reports,
  { targets = [...REPORT_TARGETS], severities = [...REPORT_SEVERITIES], boundingBox = null } = {},
  now = Date.now(),
) {
  if (!Array.isArray(reports)) throw new TypeError("reports must be an array");
  const matched = reports.filter((report) => {
    if (!targets.includes(report.target)) return false;
    if (!severities.includes(report.severity)) return false;
    if (!boundingBox) return true;
    const { minLatitude, maxLatitude, minLongitude, maxLongitude } = boundingBox;
    return (
      report.fuzzedLatitude >= minLatitude &&
      report.fuzzedLatitude <= maxLatitude &&
      report.fuzzedLongitude >= minLongitude &&
      report.fuzzedLongitude <= maxLongitude
    );
  });
  return pruneVisibleReports(matched, now);
}

export {
  REPORT_TARGETS,
  REPORT_SITUATIONS,
  REPORT_SEVERITIES,
  REPORT_EXPIRY_MS,
  MAX_VISIBLE_REPORTS,
  DUPLICATE_RADIUS_METERS,
  DUPLICATE_WINDOW_MS,
  NOTE_MAX_LENGTH,
  sanitizeReportNote,
  fuzzReportLocation,
  assertStoredReport,
  createAggressiveDogReport,
  voteOnReport,
  confirmStillThere,
  isReportExpiredByTime,
  isReportVisible,
  nextReportExpiryAt,
  pruneVisibleReports,
  haversineMeters,
  findDuplicateReports,
  filterVisibleReports,
};
