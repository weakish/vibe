import { type Context, Hono } from "hono";
import type { PublishedPost } from "./edge-agent.ts";
import {
  BodyTooLargeError,
  DEFAULT_MAX_FEED_UPLOAD_BYTES,
  FeedConflictError,
  type FeedStore,
  readBodyBytesLimited,
  serveFeedRequest,
  validateFeedUpload,
} from "./feed.ts";
import {
  type Envelope,
  type ImmediateReply,
  type InboxBackend,
  replyToAdmission,
} from "./inbox.ts";
import {
  discoverPeerFromFeedURL,
  type FetchFn,
  parseFollowsFromFeed,
  type PeerRegistry,
  type PeerSummary,
  toPeerSummary,
} from "./peers.ts";

export const DEFAULT_MAX_INBOX_BODY_BYTES = 256 * 1024; // 256 KiB per DM.stela #sec_dos
export { DEFAULT_MAX_FEED_UPLOAD_BYTES } from "./feed.ts";

export interface PeerService {
  list(): Promise<PeerSummary[]> | PeerSummary[];
  follow(feedURL: string): Promise<PeerSummary>;
  remove(feedURL: string): Promise<boolean> | boolean;
  sync(follows: string[]): Promise<{
    synced: PeerSummary[];
    failed: Array<{ feed: string; error: string }>;
  }>;
}

export function createLocalPeerService(
  registry: PeerRegistry,
  fetchFn: FetchFn = fetch,
): PeerService {
  const pending = new Map<string, symbol>();

  function beginDiscovery(feeds: Iterable<string>): symbol {
    const attempt = Symbol();
    for (const feedURL of feeds) pending.set(feedURL, attempt);
    return attempt;
  }

  async function follow(feedURL: string, attempt: symbol): Promise<PeerSummary> {
    const requireCurrent = () => {
      if (pending.get(feedURL) !== attempt) {
        throw new Error("peer discovery superseded by a newer owner action");
      }
    };
    try {
      requireCurrent();
      const peer = await discoverPeerFromFeedURL(feedURL, fetchFn);
      requireCurrent();
      registry.upsert(peer);
      return toPeerSummary(peer);
    } finally {
      if (pending.get(feedURL) === attempt) pending.delete(feedURL);
    }
  }

  return {
    list: () => registry.list(),
    follow: (feedURL) => follow(feedURL, beginDiscovery([feedURL])),
    remove(feedURL: string) {
      const cancelled = pending.delete(feedURL);
      return registry.remove(feedURL) || cancelled;
    },
    async sync(follows: string[]) {
      const synced: PeerSummary[] = [];
      const failed: Array<{ feed: string; error: string }> = [];
      const feeds = new Set(follows);
      const attempt = beginDiscovery(feeds);
      for (const feedURL of feeds) {
        try {
          synced.push(await follow(feedURL, attempt));
        } catch (err) {
          failed.push({
            feed: feedURL,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return { synced, failed };
    },
  };
}

export interface AppConfig {
  inbox: InboxBackend;
  feed?: FeedStore;
  peers?: PeerService;
  agent?: {
    replyToEnvelope?: (env: Envelope) => Promise<ImmediateReply | null>;
    publishPost?: (prompt?: string) => Promise<PublishedPost>;
  };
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
  const replyToEnvelope = cfg.agent?.replyToEnvelope?.bind(cfg.agent);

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

    const admitted = await cfg.inbox.admit(body.bytes, getClientIP(c.req.raw, c.env));
    const result = await replyToAdmission(admitted, cfg.inbox, replyToEnvelope);
    if (result.status === 200) {
      return Date.now() < result.deadlineMs
        ? c.json(result.reply, 200)
        : c.body(null, 202);
    }
    return c.body(null, result.status);
  });

  app.post("/api/inbox/pop", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    const env = await cfg.inbox.pop();
    if (!env) {
      return c.body(null, 204);
    }
    return c.json(env, 200);
  });

  app.put("/api/feed", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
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

  app.get("/api/peers", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    if (!cfg.peers) {
      return c.json({ error: "peer allowlist not configured" }, 404);
    }
    return c.json({ peers: await cfg.peers.list() }, 200);
  });

  app.post("/api/peers/follow", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    if (!cfg.peers) {
      return c.json({ error: "peer allowlist not configured" }, 404);
    }
    const parsed = await readJSONObjectBody(c.req.raw, 4096);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }
    const feedURL = parsed.obj.feed;
    if (typeof feedURL !== "string" || !feedURL) {
      return c.json({ error: "feed must be a non-empty HTTPS URL string" }, 400);
    }
    try {
      const peer = await cfg.peers.follow(feedURL);
      return c.json({ peer }, 200);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
  });

  app.delete("/api/peers", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    if (!cfg.peers) {
      return c.json({ error: "peer allowlist not configured" }, 404);
    }
    const parsed = await readJSONObjectBody(c.req.raw, 4096);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }
    const feedURL = parsed.obj.feed;
    if (typeof feedURL !== "string" || !feedURL) {
      return c.json({ error: "feed must be a non-empty string" }, 400);
    }
    const removed = await cfg.peers.remove(feedURL);
    if (!removed) {
      return c.json({ error: "peer not found" }, 404);
    }
    return c.json({ removed: true }, 200);
  });

  app.post("/api/peers/sync", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    if (!cfg.peers || !cfg.feed) {
      return c.json({ error: "peer sync requires peers and feed" }, 404);
    }
    const snap = await cfg.feed.get();
    if (!snap || snap.bytes.byteLength === 0) {
      return c.json({ synced: [], failed: [] }, 200);
    }
    const feedText = new TextDecoder("utf-8", { fatal: true }).decode(snap.bytes);
    let follows: string[];
    try {
      follows = parseFollowsFromFeed(feedText);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        400,
      );
    }
    const result = await cfg.peers.sync(follows);
    return c.json(result, 200);
  });

  app.post("/api/agent/post", async (c) => {
    c.header("Cache-Control", "no-store");
    const denied = await requireOwnerAuth(c, cfg.authToken);
    if (denied) return denied;
    const agent = cfg.agent;
    if (!agent) {
      return c.json({ error: "edge agent not configured" }, 404);
    }
    if (!agent.publishPost) {
      return c.json({ error: "edge agent feed publishing not configured" }, 404);
    }
    const parsed = await readJSONObjectBody(c.req.raw, 4096, {
      allowEmpty: true,
      tooLargeError: "prompt too large",
    });
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, parsed.status);
    }
    const value = parsed.obj.prompt;
    if (value !== undefined && typeof value !== "string") {
      return c.json({ error: "prompt must be a string" }, 400);
    }
    const prompt = value;
    try {
      const post = await agent.publishPost(prompt);
      return c.json(post, 201);
    } catch (err) {
      if (err instanceof FeedConflictError) {
        return c.json({ error: err.message }, 409);
      }
      throw err;
    }
  });

  return app;
}

async function readJSONObjectBody(
  req: Request,
  limit: number,
  opts?: { allowEmpty?: boolean; tooLargeError?: string },
): Promise<
  | { ok: true; obj: Record<string, unknown> }
  | { ok: false; status: 400 | 413; error: string }
> {
  const raw = await readBodyLimited(req, limit);
  if (!raw.ok) {
    return {
      ok: false,
      status: raw.tooLarge ? 413 : 400,
      error: raw.tooLarge ? (opts?.tooLargeError ?? "body too large") : "invalid body",
    };
  }
  if (opts?.allowEmpty && raw.bytes.byteLength === 0) {
    return { ok: true, obj: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes),
    );
  } catch {
    return { ok: false, status: 400, error: "invalid JSON body" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "body must be a JSON object" };
  }
  return { ok: true, obj: parsed as Record<string, unknown> };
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

async function requireOwnerAuth(
  c: Context,
  expected: string,
): Promise<Response | null> {
  if (await isAuthorized(c.req.header("Authorization"), expected)) {
    return null;
  }
  c.header("WWW-Authenticate", "Bearer");
  return c.body(null, 401);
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
  try {
    return { ok: true, bytes: await readBodyBytesLimited(req, limit) };
  } catch (err) {
    return { ok: false, tooLarge: err instanceof BodyTooLargeError };
  }
}
