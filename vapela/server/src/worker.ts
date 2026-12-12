import { createApp } from "./app.ts";
import {
  computeStrongEtag,
  FeedConflictError,
  type FeedSnapshot,
  type FeedStore,
  requireAppendOnly,
} from "./feed.ts";
import {
  type AdmitResult,
  type Envelope,
  type InboxBackend,
  MemoryInbox,
  parseAcceptedKeysEnv,
} from "./inbox.ts";

export interface Env {
  INBOX: DurableObjectNamespace;
  FEED_BUCKET?: R2Bucket;
  VAPELA_AUTH_TOKEN: string;
  VAPELA_DM_KEYS?: string;
}

/**
 * In-memory-only Durable Object holding the volatile RAM DM queue and replay cache.
 * Intentionally never calls state.storage.put() to preserve DM.stela RAM-only vanish semantics.
 */
export class VapelaInboxDO implements DurableObject {
  private readonly inbox: MemoryInbox;

  constructor(_state: DurableObjectState, env: Env) {
    this.inbox = new MemoryInbox({
      acceptedKeys: parseAcceptedKeysEnv(env.VAPELA_DM_KEYS),
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/admit") {
      const source = request.headers.get("X-Vapela-Source") ?? "unknown";
      const raw = new Uint8Array(await request.arrayBuffer());
      const res = this.inbox.admit(raw, source);
      return Response.json(res, { status: 200 });
    }
    if (request.method === "POST" && url.pathname === "/pop") {
      const env = this.inbox.pop();
      return Response.json({ envelope: env }, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }
}

class DurableObjectInboxClient implements InboxBackend {
  private readonly stub: DurableObjectStub;

  constructor(ns: DurableObjectNamespace) {
    this.stub = ns.get(ns.idFromName("default"));
  }

  async admit(raw: Uint8Array, source: string): Promise<AdmitResult> {
    const res = await this.stub.fetch("https://inbox.internal/admit", {
      method: "POST",
      headers: { "X-Vapela-Source": source },
      body: new Uint8Array(raw),
    });
    if (!res.ok) throw new Error(`inbox admission failed: ${res.status}`);
    return (await res.json()) as AdmitResult;
  }

  async pop(): Promise<Envelope | null> {
    const res = await this.stub.fetch("https://inbox.internal/pop", {
      method: "POST",
    });
    if (!res.ok) throw new Error(`inbox pop failed: ${res.status}`);
    const data = (await res.json()) as { envelope: Envelope | null };
    return data.envelope;
  }
}

class R2FeedStore implements FeedStore {
  private readonly bucket: R2Bucket;
  private readonly key = "feed.stela";

  constructor(bucket: R2Bucket) {
    this.bucket = bucket;
  }

  async get(): Promise<FeedSnapshot | null> {
    const obj = await this.bucket.get(this.key);
    if (!obj) return null;
    const bytes = new Uint8Array(await obj.arrayBuffer());
    const etag = obj.customMetadata?.etag ?? (await computeStrongEtag(bytes));
    return { bytes, etag };
  }

  async put(bytes: Uint8Array): Promise<FeedSnapshot> {
    const copy = new Uint8Array(bytes);
    const current = await this.bucket.get(this.key);
    const previous = current ? new Uint8Array(await current.arrayBuffer()) : undefined;
    requireAppendOnly(previous, copy);
    const etag = await computeStrongEtag(copy);
    const onlyIf = new Headers(
      current ? { "If-Match": current.httpEtag } : { "If-None-Match": "*" },
    );
    const written = await this.bucket.put(this.key, copy, {
      onlyIf,
      httpMetadata: { contentType: "text/stela; charset=utf-8" },
      customMetadata: { etag },
    });
    if (!written) throw new FeedConflictError("feed changed during upload");
    return { bytes: copy, etag };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const app = createApp({
      inbox: new DurableObjectInboxClient(env.INBOX),
      feed: env.FEED_BUCKET ? new R2FeedStore(env.FEED_BUCKET) : undefined,
      authToken: env.VAPELA_AUTH_TOKEN,
      getClientIP: (req) => req.headers.get("CF-Connecting-IP") ?? "unknown",
    });
    return app.fetch(request);
  },
};
