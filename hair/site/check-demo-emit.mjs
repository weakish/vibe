import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const siteDir = dirname(fileURLToPath(import.meta.url));
const bin = (name) => join(siteDir, "node_modules", ".bin", name);

function run(file, args) {
  const result = spawnSync(file, args, { cwd: siteDir, stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

const emitDir = mkdtempSync(join(tmpdir(), "hair-site-emit-"));
let status = 0;
try {
  status = run(bin("tsc"), ["--outDir", emitDir]);
  if (status === 0) status = run(bin("oxfmt"), [join(emitDir, "demo.js")]);
  if (status === 0) {
    status = run("diff", ["-q", join(siteDir, "demo.js"), join(emitDir, "demo.js")]);
  }
} finally {
  rmSync(emitDir, { recursive: true, force: true });
}
if (status !== 0) process.exit(status);
