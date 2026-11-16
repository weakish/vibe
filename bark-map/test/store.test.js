import test from "node:test";
import assert from "node:assert/strict";
import {
  STORAGE_KEY,
  MAX_STORED_REPORTS,
  loadStoredReports,
  saveStoredReports,
  appendStoredReport,
  voteOnStoredReport,
} from "../src/store.js";
import { createAggressiveDogReport } from "../src/reports.js";

const BASE_TIME = 1_700_000_000_000;

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (key) => (Object.hasOwn(data, key) ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
    _data: data,
  };
}

function makeReport(index, now = BASE_TIME + index) {
  return createAggressiveDogReport(
    {
      latitude: 22.3193,
      longitude: 114.1694,
      target: "human",
      situation: "roaming",
      severity: "warning",
      note: `report ${index}`,
    },
    now,
  );
}

test("loadStoredReports returns empty for missing or blank keys", () => {
  const storage = memoryStorage();
  assert.deepEqual(loadStoredReports(storage), []);
  storage.setItem(STORAGE_KEY, "");
  assert.deepEqual(loadStoredReports(storage), []);
});

test("loadStoredReports rejects non-arrays", () => {
  const storage = memoryStorage({ [STORAGE_KEY]: "{}" });
  assert.throws(() => loadStoredReports(storage), TypeError);
});

test("loadStoredReports rejects malformed report objects", () => {
  const storage = memoryStorage({
    [STORAGE_KEY]: JSON.stringify([{ id: "r1", latitude: 22, longitude: 114 }]),
  });
  assert.throws(() => loadStoredReports(storage), RangeError);
});

test("saveStoredReports rejects malformed report objects", () => {
  const storage = memoryStorage();
  assert.throws(
    () => saveStoredReports(storage, [{ id: "r1", latitude: 22, longitude: 114 }]),
    RangeError,
  );
  assert.equal(storage._data[STORAGE_KEY], undefined);
});

test("saveStoredReports caps at newest MAX_STORED_REPORTS", () => {
  const storage = memoryStorage();
  const reports = Array.from({ length: MAX_STORED_REPORTS + 3 }, (_, index) => makeReport(index));
  const capped = saveStoredReports(storage, reports);
  assert.equal(capped.length, MAX_STORED_REPORTS);
  assert.equal(capped[0].note, `report ${3}`);
  assert.equal(loadStoredReports(storage).length, MAX_STORED_REPORTS);
});

test("appendStoredReport persists then returns visible plus stored", () => {
  const storage = memoryStorage();
  const created = makeReport(0);
  const result = appendStoredReport(storage, created, BASE_TIME);
  assert.equal(result.stored.length, 1);
  assert.equal(result.visible.length, 1);
  assert.equal(result.visible[0].id, created.id);
  assert.equal(loadStoredReports(storage)[0].id, created.id);
});

test("voteOnStoredReport rejects an unknown id before writing", () => {
  const storage = memoryStorage();
  const report = makeReport(0);
  saveStoredReports(storage, [report]);
  const before = storage._data[STORAGE_KEY];
  assert.throws(() => voteOnStoredReport(storage, "missing", "confirm", BASE_TIME), RangeError);
  assert.equal(storage._data[STORAGE_KEY], before);
  assert.equal(loadStoredReports(storage)[0].confirms, 0);
});

test("voteOnStoredReport reloads before writing so a later append is kept", () => {
  const storage = memoryStorage();
  const first = makeReport(0);
  const second = makeReport(1);
  saveStoredReports(storage, [first]);
  appendStoredReport(storage, second, BASE_TIME + 1);
  const stored = voteOnStoredReport(storage, first.id, "confirm", BASE_TIME + 2);
  assert.equal(stored.length, 2);
  assert.equal(stored.find((report) => report.id === first.id).confirms, 1);
  assert.equal(stored.find((report) => report.id === second.id).note, "report 1");
});
