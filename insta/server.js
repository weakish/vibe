import { randomBytes } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import QRCode from "qrcode";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");
const ID_BYTES = 24;
const ID_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const DEFAULT_HOST = "0.0.0.0";
const DEFAULT_PORT = 3000;
const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
const DEFAULT_PHOTO_TTL_MS = 60 * 60 * 1000;
const MAX_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];

const STATIC_FILES = new Map([
  ["/", { name: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { name: "index.html", type: "text/html; charset=utf-8" }],
  ["/app.js", { name: "app.js", type: "text/javascript; charset=utf-8" }],
  ["/styles.css", { name: "styles.css", type: "text/css; charset=utf-8" }],
  ["/favicon.svg", { name: "favicon.svg", type: "image/svg+xml" }],
]);

const BASE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(self)",
};

const APP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function createInstaServer(options = {}) {
  const photoTtlMs = positiveInteger(
    options.photoTtlMs ?? process.env.PHOTO_TTL_MS,
    DEFAULT_PHOTO_TTL_MS,
    "PHOTO_TTL_MS",
  );
  const config = {
    dataDir:
      options.dataDir ?? process.env.DATA_DIR ?? join(ROOT, ".data"),
    publicOrigin: normalizeOrigin(
      options.publicOrigin ?? process.env.PUBLIC_ORIGIN,
    ),
    maxUploadBytes: positiveInteger(
      options.maxUploadBytes ?? process.env.MAX_UPLOAD_BYTES,
      DEFAULT_MAX_UPLOAD_BYTES,
      "MAX_UPLOAD_BYTES",
    ),
    photoTtlMs,
    cleanupIntervalMs: positiveInteger(
      options.cleanupIntervalMs,
      Math.min(photoTtlMs, MAX_CLEANUP_INTERVAL_MS),
      "cleanupIntervalMs",
    ),
  };

  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });

  const activeDownloads = new Set();
  const downloaded = new Map();

  await cleanupExpired(config, activeDownloads, downloaded);

  const cleanupTimer = setInterval(() => {
    cleanupExpired(config, activeDownloads, downloaded).catch((error) => {
      console.error("Photo cleanup failed.", error);
    });
  }, config.cleanupIntervalMs);
  cleanupTimer.unref();

  const server = createServer((request, response) => {
    routeRequest(
      request,
      response,
      config,
      activeDownloads,
      downloaded,
    ).catch((error) => {
      handleRequestFailure(request, response, error);
    });
  });

  server.on("close", () => {
    clearInterval(cleanupTimer);
  });

  return server;
}

async function routeRequest(
  request,
  response,
  config,
  activeDownloads,
  downloaded,
) {
  const pathname = new URL(
    request.url ?? "/",
    "http://insta.invalid",
  ).pathname;

  if (request.method === "GET" || request.method === "HEAD") {
    const staticFile = STATIC_FILES.get(pathname);
    if (staticFile) {
      await serveStatic(request, response, staticFile);
      return;
    }

    const photoMatch = /^\/p\/([^/]+)$/.exec(pathname);
    if (photoMatch) {
      await servePhoto(
        request,
        response,
        config,
        activeDownloads,
        downloaded,
        photoMatch[1],
      );
      return;
    }
  }

  if (request.method === "POST" && pathname === "/api/photos") {
    await uploadPhoto(request, response, config);
    return;
  }

  if (pathname === "/api/photos") {
    response.setHeader("Allow", "POST");
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }

  sendText(response, 404, "Not found.\n");
}

async function serveStatic(request, response, staticFile) {
  const body = await readFile(join(PUBLIC_DIR, staticFile.name));
  response.writeHead(200, {
    ...BASE_HEADERS,
    "Content-Type": staticFile.type,
    "Content-Length": String(body.length),
    "Cache-Control": "no-cache",
    "Content-Security-Policy": APP_CONTENT_SECURITY_POLICY,
  });
  response.end(request.method === "HEAD" ? undefined : body);
}

async function uploadPhoto(request, response, config) {
  const contentType = String(request.headers["content-type"] ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();

  if (contentType !== "image/jpeg") {
    throw new HttpError(415, "Send a JPEG image.");
  }

  const body = await readRequestBody(request, config.maxUploadBytes);
  if (body.length === 0) {
    throw new HttpError(400, "The photo is empty.");
  }
  if (!isJpeg(body)) {
    throw new HttpError(415, "The upload is not a JPEG image.");
  }

  const id = randomBytes(ID_BYTES).toString("base64url");
  const finalPath = photoPath(config.dataDir, id);
  const temporaryPath = `${finalPath}.uploading`;

  try {
    await writeFile(temporaryPath, body, { flag: "wx", mode: 0o600 });
    await rename(temporaryPath, finalPath);
  } catch (error) {
    await unlink(temporaryPath).catch((cleanupError) => {
      if (cleanupError.code !== "ENOENT") {
        console.error("Could not remove a partial upload.", cleanupError);
      }
    });
    throw error;
  }

  const downloadUrl = `${requestOrigin(request, config.publicOrigin)}/p/${id}`;
  let qrCodeDataUrl;

  try {
    const qrSvg = await QRCode.toString(downloadUrl, {
      type: "svg",
      width: 640,
      margin: 1,
      errorCorrectionLevel: "M",
      color: {
        dark: "#151411",
        light: "#fffdf7",
      },
    });
    qrCodeDataUrl = `data:image/svg+xml;base64,${Buffer.from(qrSvg).toString("base64")}`;
  } catch (error) {
    await unlink(finalPath).catch((cleanupError) => {
      console.error("Could not remove a photo after QR failure.", cleanupError);
    });
    throw error;
  }

  sendJson(response, 201, {
    id,
    downloadUrl,
    qrCodeDataUrl,
  });
}

async function servePhoto(
  request,
  response,
  config,
  activeDownloads,
  downloaded,
  id,
) {
  if (!ID_PATTERN.test(id)) {
    sendText(response, 404, "Photo not found.\n");
    return;
  }

  if (downloaded.has(id)) {
    sendText(response, 410, "This photo has already been downloaded.\n");
    return;
  }

  if (request.method === "HEAD") {
    await servePhotoHead(request, response, config, id);
    return;
  }

  if (activeDownloads.has(id)) {
    sendText(response, 409, "This photo is already being downloaded.\n");
    return;
  }

  activeDownloads.add(id);

  let fileHandle;
  try {
    fileHandle = await open(photoPath(config.dataDir, id), "r");
    const fileInfo = await fileHandle.stat();

    response.writeHead(200, downloadHeaders(fileInfo));
    await pipeline(fileHandle.createReadStream(), response);

    downloaded.set(id, Date.now());
    activeDownloads.delete(id);

    await unlink(photoPath(config.dataDir, id)).catch((error) => {
      if (error.code !== "ENOENT") {
        console.error("Could not delete a downloaded photo.", error);
      }
    });
  } catch (error) {
    activeDownloads.delete(id);
    if (fileHandle) {
      await fileHandle.close().catch(() => {});
    }

    if (!response.headersSent) {
      if (error.code === "ENOENT") {
        throw new HttpError(404, "Photo not found.");
      }
      throw error;
    }

    if (!response.destroyed) {
      response.destroy();
    }
    if (
      error.code !== "ERR_STREAM_PREMATURE_CLOSE" &&
      error.code !== "ECONNRESET"
    ) {
      console.error("Photo download failed.", error);
    }
  }
}

async function servePhotoHead(request, response, config, id) {
  let fileHandle;
  try {
    fileHandle = await open(photoPath(config.dataDir, id), "r");
    const fileInfo = await fileHandle.stat();
    response.writeHead(200, downloadHeaders(fileInfo));
    response.end();
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new HttpError(404, "Photo not found.");
    }
    throw error;
  } finally {
    if (fileHandle) {
      await fileHandle.close().catch(() => {});
    }
  }
}

function downloadHeaders(fileInfo) {
  return {
    ...BASE_HEADERS,
    "Content-Type": "image/jpeg",
    "Content-Length": String(fileInfo.size),
    "Content-Disposition": `attachment; filename="${downloadFilename(fileInfo.mtime)}"`,
    "Cache-Control": "no-store",
    "Accept-Ranges": "none",
    "X-Robots-Tag": "noindex, nofollow",
    "Content-Security-Policy": "default-src 'none'",
  };
}

function downloadFilename(mtime) {
  const timestamp = new Date(mtime)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  return `insta-${timestamp}.jpg`;
}

async function readRequestBody(request, limit) {
  const contentLengthHeader = request.headers["content-length"];
  if (contentLengthHeader !== undefined) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      throw new HttpError(400, "Invalid Content-Length.");
    }
    if (contentLength > limit) {
      throw new HttpError(413, "The photo is too large.");
    }
  }

  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      throw new HttpError(413, "The photo is too large.");
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks, size);
}

function isJpeg(buffer) {
  return (
    buffer.length >= JPEG_SIGNATURE.length &&
    JPEG_SIGNATURE.every((byte, index) => buffer[index] === byte)
  );
}

function requestOrigin(request, publicOrigin) {
  if (publicOrigin) {
    return publicOrigin;
  }

  const host = request.headers.host;
  if (!host) {
    throw new HttpError(400, "Missing Host header.");
  }

  const protocol = request.socket.encrypted ? "https" : "http";
  return `${protocol}://${host}`;
}

async function cleanupExpired(config, activeDownloads, downloaded) {
  const cutoff = Date.now() - config.photoTtlMs;

  for (const [id, downloadedAt] of downloaded) {
    if (downloadedAt < cutoff) {
      downloaded.delete(id);
    }
  }

  const entries = await readdir(config.dataDir, { withFileTypes: true });

  await Promise.all(
    entries.map(async (entry) => {
      if (
        !entry.isFile() ||
        (!entry.name.endsWith(".jpg") &&
          !entry.name.endsWith(".uploading"))
      ) {
        return;
      }

      if (entry.name.endsWith(".jpg")) {
        const id = entry.name.slice(0, -4);
        if (activeDownloads.has(id)) {
          return;
        }
      }

      const filePath = join(config.dataDir, entry.name);
      let fileInfo;
      try {
        fileInfo = await stat(filePath);
      } catch (error) {
        if (error.code === "ENOENT") {
          return;
        }
        throw error;
      }

      if (fileInfo.mtimeMs >= cutoff) {
        return;
      }

      await unlink(filePath).catch((error) => {
        if (error.code !== "ENOENT") {
          throw error;
        }
      });
    }),
  );
}

function photoPath(dataDir, id) {
  return join(dataDir, `${id}.jpg`);
}

function sendJson(response, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    ...BASE_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function sendText(response, status, text) {
  const body = Buffer.from(text);
  response.writeHead(status, {
    ...BASE_HEADERS,
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function handleRequestFailure(request, response, error) {
  if (response.headersSent) {
    if (!response.destroyed) {
      response.destroy();
    }
    return;
  }

  const status = error instanceof HttpError ? error.status : 500;
  if (status === 500) {
    console.error("Request failed.", error);
  }

  const message =
    status === 500 ? "Server error." : error.message || "Request failed.";
  const pathname = new URL(
    request.url ?? "/",
    "http://insta.invalid",
  ).pathname;

  if (pathname.startsWith("/api/")) {
    sendJson(response, status, { error: message });
  } else {
    sendText(response, status, `${message}\n`);
  }
}

function positiveInteger(value, fallback, name) {
  if (value === undefined || value === "") {
    return fallback;
  }

  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return parsed;
}

function normalizeOrigin(value) {
  if (value === undefined || value === "") {
    return null;
  }

  const url = new URL(value);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("PUBLIC_ORIGIN must be an HTTP(S) origin without a path.");
  }
  return url.origin;
}

function networkUrls(port) {
  const urls = new Set();

  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) {
        urls.add(`http://${address.address}:${port}`);
      }
    }
  }

  return [...urls];
}

async function start() {
  const port = positiveInteger(process.env.PORT, DEFAULT_PORT, "PORT");
  const host = process.env.HOST || DEFAULT_HOST;
  const server = await createInstaServer();

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolve();
    });
  });

  server.on("error", (error) => {
    console.error("Server error.", error);
  });

  const address = server.address();
  const actualPort =
    typeof address === "object" && address ? address.port : port;

  console.log(`insta: http://localhost:${actualPort}`);
  if (host === "0.0.0.0" || host === "::") {
    for (const url of networkUrls(actualPort)) {
      console.log(`LAN:   ${url}`);
    }
  }
  if (!process.env.PUBLIC_ORIGIN) {
    console.log(
      "QR links use the request host; set PUBLIC_ORIGIN if a proxy changes it.",
    );
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  start().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
