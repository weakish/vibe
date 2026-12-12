import { Hono } from "hono";
import type { InboxBackend } from "./inbox.ts";
import {
  FeedConflictError,
  type FeedStore,
  serveFeedRequest,
  validateFeedUpload,
} from "./feed.ts";

export const DEFAULT_MAX_INBOX_BODY_BYTES = 256 * 1024; // 256 KiB per DM.stela #sec_dos
export const DEFAULT_MAX_FEED_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MiB

export interface AppConfig {
  inbox: InboxBackend;
  feed?: FeedStore;
  authToken: string;
  maxInboxBodyBytes?: number;
  maxFeedUploadBytes?: number;
  getClientIP?: (req: Request, env?: unknown) => string;
}

export function createApp(cfg: AppConfig): Hono {
  if (!cfg.authToken) {
    throw new Error("vapela-server: authToken is required");
  }
  const maxInbox = cfg.maxInboxBodyBytes ?? DEFAULT_MAX_INBOX_BODY_BYTES;
  const maxFeed = cfg.maxFeedUploadBytes ?? DEFAULT_MAX_FEED_UPLOAD_BYTES;
  const getClientIP = cfg.getClientIP ?? (() => "unknown");

  const app = new Hono();

  app.get("/healthz", (c) => {
    return c.text("ok\n", 200);
  });

  app.get("/feed.stela", async (c) => {
    if (!cfg.feed) {
      return c.text("feed hosting disabled\n", 404);
    }
    const snap = await cfg.feed.get();
    if (!snap) {
      return c.text("feed not published yet\n", 404);
    }
    return serveFeedRequest(c.req.raw, snap);
  });

  app.post("/inbox", async (c) => {
    c.header("Cache-Control", "no-store");

    if (!isJSONContentType(c.req.header("Content-Type"))) {
      return c.body(null, 415);
    }

    const body = await readBodyLimited(c.req.raw, maxInbox);
    if (!body.ok) {
      return c.body(null, body.tooLarge ? 413 : 400);
    }

    const res = await cfg.inbox.admit(body.bytes, getClientIP(c.req.raw, c.env));
    return c.body(null, res.status);
  });

  app.post("/api/inbox/pop", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!(await isAuthorized(c.req.header("Authorization"), cfg.authToken))) {
      c.header("WWW-Authenticate", "Bearer");
      return c.body(null, 401);
    }
    const env = await cfg.inbox.pop();
    if (!env) {
      return c.body(null, 204);
    }
    return c.json(env, 200);
  });

  app.put("/api/feed", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!(await isAuthorized(c.req.header("Authorization"), cfg.authToken))) {
      c.header("WWW-Authenticate", "Bearer");
      return c.body(null, 401);
    }
    if (!cfg.feed) {
      return c.json({ error: "feed hosting disabled" }, 404);
    }
    const body = await readBodyLimited(c.req.raw, maxFeed);
    if (!body.ok) {
      return c.json(
        { error: body.tooLarge ? "feed too large" : "invalid body" },
        body.tooLarge ? 413 : 400,
      );
    }
    const err = validateFeedUpload(body.bytes);
    if (err) {
      return c.json({ error: err }, 400);
    }
    try {
      const snap = await cfg.feed.put(body.bytes);
      return c.json({ etag: snap.etag, bytes: snap.bytes.byteLength }, 200);
    } catch (err) {
      if (err instanceof FeedConflictError) {
        return c.json({ error: err.message }, 409);
      }
      throw err;
    }
  });

  return app;
}

function isJSONContentType(ct: string | undefined): boolean {
  if (!ct) return false;
  const parts = ct.split(";").map((p) => p.trim());
  if (parts[0].toLowerCase() !== "application/json") {
    return false;
  }
  for (const param of parts.slice(1)) {
    if (!param) continue;
    const eq = param.indexOf("=");
    if (eq <= 0) return false;
    const name = param.slice(0, eq).trim().toLowerCase();
    const val = param
      .slice(eq + 1)
      .trim()
      .replace(/^"|"$/g, "");
    if (name === "charset" && val.toLowerCase() !== "utf-8") {
      return false;
    }
  }
  return true;
}

async function isAuthorized(
  hdr: string | undefined,
  expected: string,
): Promise<boolean> {
  const actual = hdr?.match(/^Bearer +(.+)$/i)?.[1];
  if (!actual) return false;
  const enc = new TextEncoder();
  // Hash both sides so length differences do not leak via early return.
  const [aHash, bHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(actual)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const a = new Uint8Array(aHash);
  const b = new Uint8Array(bHash);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function readBodyLimited(
  req: Request,
  limit: number,
): Promise<
  { ok: true; bytes: Uint8Array } | { ok: false; tooLarge: boolean }
> {
  const cl = req.headers.get("Content-Length");
  if (cl !== null && /^\d+$/.test(cl) && Number(cl) > limit) {
    return { ok: false, tooLarge: true };
  }
  if (!req.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        return { ok: false, tooLarge: true };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, tooLarge: total > limit };
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}
