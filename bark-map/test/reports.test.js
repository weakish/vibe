import test from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_EXPIRY_MS,
  MAX_VISIBLE_REPORTS,
  DUPLICATE_RADIUS_METERS,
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
  fuzzReportLocation,
  assertStoredReport,
  sanitizeReportNote,
} from "../src/reports.js";

const BASE_TIME = 1_700_000_000_000;

function makeReport(overrides = {}, now = BASE_TIME) {
  return createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
      note: "growls at passersby",
      ...overrides,
    },
    now,
  );
}

test("createAggressiveDogReport fuzzes location to ~100m and keeps raw pin", () => {
  const report = makeReport({ latitude: 22.31937, longitude: 114.16948 });
  assert.equal(report.fuzzedLatitude, 22.319);
  assert.equal(report.fuzzedLongitude, 114.169);
  assert.equal(report.latitude, 22.31937);
  assert.equal(report.status, "active");
});

test("createAggressiveDogReport rejects bad enums and coordinates", () => {
  assert.throws(() => makeReport({ target: "police" }), RangeError);
  assert.throws(() => makeReport({ situation: "flying" }), RangeError);
  assert.throws(() => makeReport({ severity: "bark" }), RangeError);
  assert.throws(() => makeReport({ latitude: 91 }), RangeError);
  assert.throws(() => makeReport({ longitude: 200 }), RangeError);
  assert.throws(() => makeReport({}, Infinity), TypeError);
});

test("sanitizeReportNote trims, collapses whitespace, caps length", () => {
  assert.equal(sanitizeReportNote("  hello   world  "), "hello world");
  assert.equal(sanitizeReportNote(null), "");
  assert.equal(sanitizeReportNote("x".repeat(500)).length, 280);
  const emoji = "🐶";
  assert.equal(emoji.length, 2);
  assert.equal(sanitizeReportNote(`${"x".repeat(278)}${emoji}`), `${"x".repeat(278)}${emoji}`);
  assert.equal(sanitizeReportNote(`${"x".repeat(279)}${emoji}`), "x".repeat(279));
  assert.throws(() => sanitizeReportNote(42), TypeError);
});

test("fuzzReportLocation validates bounds", () => {
  assert.throws(() => fuzzReportLocation(91, 0), RangeError);
  assert.throws(() => fuzzReportLocation(0, -181), RangeError);
});

test("assertStoredReport accepts created reports and rejects junk", () => {
  const report = makeReport();
  assert.equal(assertStoredReport(report), undefined);
  assert.throws(() => assertStoredReport({ ...report, confirms: undefined }), TypeError);
  assert.throws(() => assertStoredReport({ ...report, confirms: 1.5 }), TypeError);
  assert.throws(() => assertStoredReport({ ...report, createdAt: Infinity }), TypeError);
  assert.throws(() => assertStoredReport({ ...report, lastConfirmedAt: Infinity }), TypeError);
  assert.throws(() => assertStoredReport({ ...report, status: "pending" }), RangeError);
});

test("reports expire after 24h unless re-confirmed", () => {
  const report = makeReport();
  assert.equal(isReportExpiredByTime(report, BASE_TIME + REPORT_EXPIRY_MS - 1), false);
  assert.equal(isReportExpiredByTime(report, BASE_TIME + REPORT_EXPIRY_MS + 1), true);
  const reconfirmed = confirmStillThere(report, BASE_TIME + REPORT_EXPIRY_MS);
  assert.equal(isReportExpiredByTime(reconfirmed, BASE_TIME + REPORT_EXPIRY_MS + 1000), false);
  assert.equal(isReportVisible(reconfirmed, BASE_TIME + REPORT_EXPIRY_MS + 1000), true);
});

test("sustained disputes remove the report (HKmap BAN logic)", () => {
  let report = makeReport();
  report = voteOnReport(report, "dispute", BASE_TIME + 1);
  report = voteOnReport(report, "dispute", BASE_TIME + 2);
  assert.equal(report.status, "active");
  report = voteOnReport(report, "dispute", BASE_TIME + 3);
  assert.equal(report.status, "removed");
  assert.equal(isReportVisible(report, BASE_TIME + 3), false);
});

test("confirms offset disputes", () => {
  let report = makeReport();
  report = voteOnReport(report, "confirm", BASE_TIME + 1);
  report = voteOnReport(report, "confirm", BASE_TIME + 2);
  report = voteOnReport(report, "dispute", BASE_TIME + 3);
  report = voteOnReport(report, "dispute", BASE_TIME + 4);
  report = voteOnReport(report, "dispute", BASE_TIME + 5);
  assert.equal(report.status, "active");
});

test("voteOnReport rejects unknown kinds", () => {
  assert.throws(() => voteOnReport(makeReport(), "upvote"), RangeError);
});

test("voteOnReport rejects malformed reports before incrementing", () => {
  const report = makeReport();
  assert.throws(() => voteOnReport({ ...report, confirms: undefined }, "confirm"), TypeError);
});

test("nextReportExpiryAt is one millisecond after the soonest visible 24h mark", () => {
  const sooner = makeReport({}, BASE_TIME);
  const later = makeReport({}, BASE_TIME + 1_000);
  const removed = voteOnReport(
    voteOnReport(voteOnReport(makeReport({}, BASE_TIME), "dispute", BASE_TIME + 1), "dispute", BASE_TIME + 2),
    "dispute",
    BASE_TIME + 3,
  );
  assert.equal(nextReportExpiryAt([later, sooner, removed], BASE_TIME), BASE_TIME + REPORT_EXPIRY_MS + 1);
  assert.equal(
    nextReportExpiryAt([later, sooner], BASE_TIME + REPORT_EXPIRY_MS + 1),
    BASE_TIME + 1_000 + REPORT_EXPIRY_MS + 1,
  );
  assert.equal(nextReportExpiryAt([removed], BASE_TIME), null);
  assert.equal(nextReportExpiryAt([], BASE_TIME), null);
  assert.throws(() => nextReportExpiryAt(null), TypeError);
  assert.throws(() => nextReportExpiryAt([], Infinity), TypeError);
});

test("pruneVisibleReports keeps newest 100 active reports", () => {
  const reports = Array.from({ length: MAX_VISIBLE_REPORTS + 10 }, (_, index) =>
    makeReport({ note: `report ${index}` }, BASE_TIME + index * 1000),
  );
  const expired = { ...makeReport({}, BASE_TIME - REPORT_EXPIRY_MS - 10_000) };
  const pruned = pruneVisibleReports([...reports, expired], BASE_TIME + 200_000);
  assert.equal(pruned.length, MAX_VISIBLE_REPORTS);
  assert.equal(pruned[0].createdAt > pruned.at(-1).createdAt, true);
  assert.ok(!pruned.includes(expired));
});

test("haversineMeters separates near from far pins", () => {
  const near = haversineMeters(22.3193, 114.1694, 22.3194, 114.1695);
  const far = haversineMeters(22.3193, 114.1694, 22.5, 114.3);
  assert.ok(near < 150);
  assert.ok(far > 1000);
});

test("findDuplicateReports matches same target nearby within one hour", () => {
  const first = makeReport({ target: "dog" }, BASE_TIME);
  const nearSameHour = makeReport({ target: "dog", latitude: 22.3194, longitude: 114.1695 }, BASE_TIME + 1000);
  const otherTarget = makeReport({ target: "cat", latitude: 22.3194, longitude: 114.1695 }, BASE_TIME + 1000);
  const farTime = makeReport({ target: "dog", latitude: 22.3194, longitude: 114.1695 }, BASE_TIME + 2 * 60 * 60 * 1000);
  const duplicates = findDuplicateReports(nearSameHour, [first, otherTarget, farTime], BASE_TIME + 2000);
  assert.deepEqual(
    duplicates.map((report) => report.id),
    [first.id],
  );
});

test("findDuplicateReports compares raw locations, not the fuzzed grid", () => {
  const origin = { latitude: 22.3195, longitude: 114.1695 };
  const acrossGridCorner = { latitude: 22.31949, longitude: 114.16949 };
  const beyondRawRadius = { latitude: 22.3195, longitude: 114.1712 };
  const originFuzz = fuzzReportLocation(origin.latitude, origin.longitude);
  const cornerFuzz = fuzzReportLocation(acrossGridCorner.latitude, acrossGridCorner.longitude);
  const beyondFuzz = fuzzReportLocation(beyondRawRadius.latitude, beyondRawRadius.longitude);
  assert.ok(
    haversineMeters(origin.latitude, origin.longitude, acrossGridCorner.latitude, acrossGridCorner.longitude) <=
      DUPLICATE_RADIUS_METERS,
  );
  assert.ok(
    haversineMeters(originFuzz.latitude, originFuzz.longitude, cornerFuzz.latitude, cornerFuzz.longitude) >
      DUPLICATE_RADIUS_METERS,
  );
  assert.ok(
    haversineMeters(origin.latitude, origin.longitude, beyondRawRadius.latitude, beyondRawRadius.longitude) >
      DUPLICATE_RADIUS_METERS,
  );
  assert.ok(
    haversineMeters(originFuzz.latitude, originFuzz.longitude, beyondFuzz.latitude, beyondFuzz.longitude) <=
      DUPLICATE_RADIUS_METERS,
  );

  const first = makeReport({ target: "dog", ...origin }, BASE_TIME);
  const near = makeReport({ target: "dog", ...acrossGridCorner }, BASE_TIME + 1000);
  const far = makeReport({ target: "dog", ...beyondRawRadius }, BASE_TIME + 1000);
  assert.deepEqual(
    findDuplicateReports(near, [first], BASE_TIME + 2000).map((report) => report.id),
    [first.id],
  );
  assert.deepEqual(findDuplicateReports(far, [first], BASE_TIME + 2000), []);
});

test("findDuplicateReports skips removed reports", () => {
  const first = makeReport({ target: "dog" }, BASE_TIME);
  const removed = voteOnReport(
    voteOnReport(voteOnReport(first, "dispute", BASE_TIME + 1), "dispute", BASE_TIME + 2),
    "dispute",
    BASE_TIME + 3,
  );
  const nearSameHour = makeReport({ target: "dog", latitude: 22.3194, longitude: 114.1695 }, BASE_TIME + 1000);
  const duplicates = findDuplicateReports(nearSameHour, [removed], BASE_TIME + 2000);
  assert.deepEqual(duplicates, []);
});

test("filterVisibleReports caps after target filters", () => {
  const dogs = Array.from({ length: MAX_VISIBLE_REPORTS }, (_, index) =>
    makeReport({ target: "dog", note: `dog ${index}` }, BASE_TIME + index * 1000),
  );
  const human = makeReport({ target: "human", note: "older human" }, BASE_TIME - 1000);
  const visible = filterVisibleReports([human, ...dogs], { targets: ["human"] }, BASE_TIME + 200_000);
  assert.deepEqual(
    visible.map((report) => report.id),
    [human.id],
  );
});

test("filterVisibleReports respects target, severity, and bounding box", () => {
  const humanWarning = makeReport({ target: "human", severity: "warning" });
  const dogBite = makeReport({ target: "dog", severity: "bite", latitude: 23.0, longitude: 115.0 });
  const reports = [humanWarning, dogBite];
  assert.equal(filterVisibleReports(reports, { targets: ["human"] }, BASE_TIME).length, 1);
  assert.equal(filterVisibleReports(reports, { severities: ["bite"] }, BASE_TIME).length, 1);
  const boxed = filterVisibleReports(
    reports,
    {
      boundingBox: { minLatitude: 22, maxLatitude: 22.5, minLongitude: 114, maxLongitude: 114.5 },
    },
    BASE_TIME,
  );
  assert.equal(boxed.length, 1);
  assert.equal(boxed[0].id, humanWarning.id);
});
