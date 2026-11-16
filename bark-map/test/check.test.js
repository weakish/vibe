import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function runCheckScript(files) {
  const directory = mkdtempSync(join(tmpdir(), "bark-map-check-"));
  try {
    mkdirSync(join(directory, "src"));
    mkdirSync(join(directory, "test"));
    writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(join(directory, name), source);
    }
    return spawnSync("sh", ["-c", packageJson.scripts.check], {
      cwd: directory,
      encoding: "utf8",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("check script rejects a syntax error after the first file", () => {
  const result = runCheckScript({
    "src/a.js": "export const a = 1;\n",
    "src/b.js": "export const b = 1;\n",
    "test/z.test.js": "export const z = ;\n",
    "test/zz-ok.test.js": "export const ok = 1;\n",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SyntaxError/);
});

test("check script accepts valid src and test files", () => {
  const result = runCheckScript({
    "src/a.js": "export const a = 1;\n",
    "src/b.js": "export const b = 1;\n",
    "test/ok.test.js": "export const ok = 1;\n",
  });
  assert.equal(result.status, 0, result.stderr);
});
