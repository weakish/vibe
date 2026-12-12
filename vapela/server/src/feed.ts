export const DEFAULT_MAX_FEED_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MiB
export const STELA_V1_HEADER_RE =
  /^[ \t]*@stela\/0*1(?:[ \t]+\$dom:[A-Za-z_][A-Za-z0-9_-]*@\d+)*[ \t]*$/;

export function trimStelaLine(line: string): string {
  let start = 0;
  let end = line.length;
  while (line[start] === " " || line[start] === "\t") start++;
  while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return line.slice(start, end);
}

/** Collapse runs of space/tab outside JSON strings to a single 0x20 space per STELA v1. */
export function collapseHorizontalWSOutsideStrings(line: string): string {
  let out = "";
  let inStr = false;
  let escaped = false;
  let prevSpace = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (!prevSpace) {
        out += " ";
        prevSpace = true;
      }
      continue;
    }
    prevSpace = false;
    if (ch === '"') {
      inStr = true;
    }
    out += ch;
  }
  return out;
}

export interface FeedSnapshot {
  bytes: Uint8Array;
  etag: string;
}

export interface FeedStore {
  get(): Promise<FeedSnapshot | null>;
  /** Publishes a complete revision and rejects changes to the published prefix. */
  put(bytes: Uint8Array): Promise<FeedSnapshot>;
}

export class FeedConflictError extends Error {}

export class BodyTooLargeError extends Error {}

/** Reads a Request or Response body into memory, enforcing a maximum byte limit. */
export async function readBodyBytesLimited(
  msg: Request | Response,
  limit: number,
  tooLargeMessage = "body exceeds size limit",
): Promise<Uint8Array> {
  const cl = msg.headers.get("Content-Length");
  if (cl !== null && /^\d+$/.test(cl) && Number(cl) > limit) {
    rejectOversizedBody(msg.body, tooLargeMessage);
  }
  if (!msg.body) {
    return new Uint8Array(0);
  }
  const reader = msg.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        rejectOversizedBody(reader, tooLargeMessage);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function rejectOversizedBody(
  body: { cancel(): Promise<void> } | null,
  message: string,
): never {
  const error = new BodyTooLargeError(message);
  // Cancellation of a cloned stream can wait for the other branch to finish.
  void body?.cancel().catch((cause) => {
    error.cause = cause;
  });
  throw error;
}

export function requireAppendOnly(
  previous: Uint8Array | undefined,
  next: Uint8Array,
): void {
  if (
    previous &&
    (next.byteLength < previous.byteLength ||
      previous.some((byte, index) => byte !== next[index]))
  ) {
    throw new FeedConflictError("feed must retain the published bytes as a prefix");
  }
}

/** Pure in-memory FeedStore (default for tests, Bun/Deno without disk, or ephemeral runs). */
export class MemoryFeedStore implements FeedStore {
  private snap: FeedSnapshot | null = null;

  constructor(initial?: Uint8Array) {
    if (initial) {
      this.snap = { bytes: new Uint8Array(initial), etag: "" };
    }
  }

  async get(): Promise<FeedSnapshot | null> {
    const current = this.snap;
    if (!current || current.etag) return current;
    const snapshot = {
      bytes: current.bytes,
      etag: await computeStrongEtag(current.bytes),
    };
    if (this.snap === current) this.snap = snapshot;
    return snapshot;
  }

  async put(bytes: Uint8Array): Promise<FeedSnapshot> {
    const copy = new Uint8Array(bytes);
    const etag = await computeStrongEtag(copy);
    requireAppendOnly(this.snap?.bytes, copy);
    this.snap = { bytes: copy, etag };
    return this.snap;
  }
}

export async function computeStrongEtag(bytes: Uint8Array): Promise<string> {
  const buf = new Uint8Array(bytes).buffer;
  const digest = await crypto.subtle.digest("SHA-256", buf);
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `"sha256:${hex}"`;
}

/** Basic TWSTELA document sanity check on PUT /api/feed (full semantic signing stays in the Go CLI). */
export function validateFeedUpload(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0) {
    return "empty feed";
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return "feed must be valid UTF-8";
  }
  if (text.startsWith("\uFEFF")) {
    return "UTF-8 BOM is forbidden";
  }
  if (text.includes("\r")) {
    return "CR line endings are forbidden";
  }
  if (!text.endsWith("\n")) {
    return "feed must end with LF";
  }
  for (let start = 0; start < text.length; ) {
    const end = text.indexOf("\n", start);
    const line = text.slice(start, end);
    if (!/^[ \t]*(?:%|$)/.test(line)) {
      if (STELA_V1_HEADER_RE.test(line)) return null;
      break;
    }
    start = end + 1;
  }
  return "feed must start with @stela/1 header";
}

export function serveFeedRequest(
  req: Request,
  snap: FeedSnapshot,
): Response {
  const total = snap.bytes.byteLength;
  const headers = new Headers({
    "Content-Type": "text/stela; charset=utf-8",
    ETag: snap.etag,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  });

  const im = req.headers.get("If-Match");
  if (im && !etagMatches(im, snap.etag, false)) {
    return new Response(null, { status: 412, headers });
  }
  const inm = req.headers.get("If-None-Match");
  if (inm && etagMatches(inm, snap.etag, true)) {
    headers.delete("Content-Type");
    return new Response(null, { status: 304, headers });
  }

  const rangeHdr = req.headers.get("Range");
  const ifRange = req.headers.get("If-Range");
  const useRange =
    req.method === "GET" &&
    rangeHdr &&
    (!rangeHdr.includes("=") || /^bytes=/i.test(rangeHdr)) &&
    (!ifRange || ifRange.trim() === snap.etag);

  if (!useRange) {
    headers.set("Content-Length", String(total));
    return new Response(req.method === "HEAD" ? null : new Uint8Array(snap.bytes), {
      status: 200,
      headers,
    });
  }

  const parsed = parseSingleByteRange(rangeHdr, total);
  if (!parsed) {
    headers.set("Content-Range", `bytes */${total}`);
    return new Response(null, { status: 416, headers });
  }

  const slice = snap.bytes.subarray(parsed.start, parsed.end + 1);
  headers.set("Content-Range", `bytes ${parsed.start}-${parsed.end}/${total}`);
  headers.set("Content-Length", String(slice.byteLength));
  return new Response(new Uint8Array(slice), {
    status: 206,
    headers,
  });
}

export function parseSingleByteRange(
  hdr: string,
  total: number,
): { start: number; end: number } | null {
  if (total <= 0 || !/^bytes=/i.test(hdr)) {
    return null;
  }
  const spec = hdr.slice("bytes=".length).trim();
  if (!spec || spec.includes(",")) {
    return null;
  }
  const dash = spec.indexOf("-");
  if (dash < 0) return null;
  const startStr = spec.slice(0, dash);
  const endStr = spec.slice(dash + 1);

  const digitsOnly = /^\d+$/;
  if (startStr === "") {
    if (!digitsOnly.test(endStr)) return null;
    const suffix = Number(endStr);
    if (suffix === 0) return null;
    return { start: total - Math.min(suffix, total), end: total - 1 };
  }

  if (!digitsOnly.test(startStr)) return null;
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0 || start >= total) {
    return null;
  }
  if (endStr === "") {
    return { start, end: total - 1 };
  }
  if (!digitsOnly.test(endStr)) return null;
  const end = Number(endStr);
  if (end < start) {
    return null;
  }
  return { start, end: Math.min(end, total - 1) };
}

function etagMatches(header: string, etag: string, weak: boolean): boolean {
  if (header.trim() === "*") return true;
  return header.split(",").some((part) => {
    const tag = part.trim();
    return (weak && tag.startsWith("W/") ? tag.slice(2) : tag) === etag;
  });
}
