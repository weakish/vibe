import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createInstaServer } from "../server.js";

const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0xff, 0xd9,
]);

let server;
let baseUrl;
let dataDir;
let temporaryRoot;

before(async () => {
  temporaryRoot = await mkdtemp(join(tmpdir(), "insta-test-"));
  dataDir = join(temporaryRoot, "data");
  server = await createInstaServer({
    dataDir,
    maxUploadBytes: 1024,
    photoTtlMs: 60_000,
    cleanupIntervalMs: 60_000,
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  }
  if (temporaryRoot) {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("serves the one-button app with camera-only permissions", async () => {
  const response = await fetch(`${baseUrl}/`);

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/html/);
  assert.equal(
    response.headers.get("permissions-policy"),
    "camera=(self)",
  );
  assert.match(
    response.headers.get("content-security-policy"),
    /img-src 'self' data: blob:/,
  );

  const html = await response.text();
  assert.match(html, /id="capture"/);
  assert.match(html, /id="photo"/);
  assert.match(html, /id="qr-code"/);
  assert.doesNotMatch(html, /<input[^>]+type="file"/);
});

test("uploads a JPEG, returns a QR code, and deletes after one download", async () => {
  const upload = await uploadJpeg(JPEG_BYTES);
  assert.equal(upload.response.status, 201);

  const payload = await upload.response.json();
  assert.match(payload.id, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(payload.downloadUrl, `${baseUrl}/p/${payload.id}`);
  assert.match(payload.qrCodeDataUrl, /^data:image\/svg\+xml;base64,/);

  const qrSvg = Buffer.from(
    payload.qrCodeDataUrl.split(",", 2)[1],
    "base64",
  ).toString("utf8");
  assert.match(qrSvg, /^<svg/);

  const storedPath = join(dataDir, `${payload.id}.jpg`);
  assert.equal((await stat(storedPath)).isFile(), true);
  assert.ok((await readdir(dataDir)).includes(`${payload.id}.jpg`));

  const head = await fetch(payload.downloadUrl, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "image/jpeg");
  assert.match(
    head.headers.get("content-disposition"),
    /^attachment; filename="insta-/,
  );
  assert.equal((await stat(storedPath)).isFile(), true);

  const download = await fetch(payload.downloadUrl);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-type"), "image/jpeg");
  assert.equal(download.headers.get("cache-control"), "no-store");
  assert.match(
    download.headers.get("content-disposition"),
    /^attachment; filename="insta-/,
  );
  assert.deepEqual(
    Buffer.from(await download.arrayBuffer()),
    JPEG_BYTES,
  );

  const secondDownload = await waitForGone(payload.downloadUrl);
  assert.equal(secondDownload.status, 410);
  assert.match(
    await secondDownload.text(),
    /already been downloaded/,
  );
  await waitForMissingFile(storedPath);
});

test("rejects empty, non-JPEG, and oversized uploads", async () => {
  const empty = await uploadJpeg(Buffer.alloc(0));
  assert.equal(empty.response.status, 400);

  const wrongType = await uploadJpeg(JPEG_BYTES, "text/plain");
  assert.equal(wrongType.response.status, 415);

  const wrongMagic = await uploadJpeg(Buffer.from("not a jpeg"));
  assert.equal(wrongMagic.response.status, 415);

  const oversized = await uploadJpeg(Buffer.alloc(1025, 0xff));
  assert.equal(oversized.response.status, 413);
});

test("returns 404 for unknown or malformed photo ids", async () => {
  const unknown = await fetch(`${baseUrl}/p/${"A".repeat(32)}`);
  assert.equal(unknown.status, 404);

  const malformed = await fetch(`${baseUrl}/p/nope`);
  assert.equal(malformed.status, 404);
});

async function uploadJpeg(body, contentType = "image/jpeg") {
  const response = await fetch(`${baseUrl}/api/photos`, {
    method: "POST",
    headers: {
      "Content-Type": contentType,
    },
    body,
  });
  return { response };
}

async function waitForGone(url) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetch(url);
    if (response.status !== 409) {
      return response;
    }
    await response.arrayBuffer();
  }
  throw new Error("The photo was still marked as downloading.");
}

async function waitForMissingFile(path) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await stat(path);
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }
      throw error;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("The downloaded photo file was not deleted.");
}
