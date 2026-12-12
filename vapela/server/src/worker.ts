import { createApp, createLocalPeerService, type PeerService } from "./app.ts";
import { loadEdgeDMKey, loadEdgeSigningKey } from "./dm-crypto.ts";
import { EdgeAgent, type WorkersAIRunner } from "./edge-agent.ts";
import {
  computeStrongEtag,
  FeedConflictError,
  type FeedSnapshot,
  type FeedStore,
  requireAppendOnly,
} from "./feed.ts";
import {
  type AdmitResult,
  DM_AES_256_GCM,
  type Envelope,
  type InboxBackend,
  MemoryInbox,
  parseAcceptedKeysEnv,
  replyToAdmission,
} from "./inbox.ts";
import { parsePeersEnv, PeerRegistry, type PeerSummary } from "./peers.ts";

export interface Env {
  INBOX: DurableObjectNamespace;
  FEED_BUCKET?: R2Bucket;
  AI?: WorkersAIRunner;
  VAPELA_AUTH_TOKEN: string;
  VAPELA_DM_KEYS?: string;
  VAPELA_AI_MODEL?: string;
  VAPELA_DM_PRIVATE_KEY?: string;
  VAPELA_DM_KEY_ID?: string;
  VAPELA_DM_KEM?: string;
  VAPELA_SIGNING_PRIVATE_KEY?: string;
  VAPELA_SIGNING_KEY_ID?: string;
  VAPELA_FEED_URL?: string;
  VAPELA_NICK?: string;
  VAPELA_PEERS?: string;
  VAPELA_AGENT_CRON_POST?: string;
}

/**
 * In-memory-only Durable Object holding the volatile DM queue, replay caches,
 * and discovered peer allowlist. Intentionally never calls state.storage.put()
 * to preserve DM.stela RAM-only vanish semantics.
 */
export class VapelaInboxDO implements DurableObject {
  private readonly inbox: MemoryInbox;
  private peers?: PeerRegistry;
  private peerService?: PeerService;
  private dmAgent?: EdgeAgent;

  constructor(_state: DurableObjectState, private readonly env: Env) {
    this.inbox = new MemoryInbox({ acceptedKeys: parseAcceptedKeysEnv(env.VAPELA_DM_KEYS) });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/admit") {
      const source = request.headers.get("X-Vapela-Source") ?? "unknown";
      const raw = new Uint8Array(await request.arrayBuffer());
      const result = await replyToAdmission(
        this.inbox.admit(raw, source),
        this.inbox,
        (envelope) => this.replyToEnvelope(envelope),
      );
      return Response.json(result.status === 202 ? { status: 202 } : result, {
        headers: { "Cache-Control": "no-store" },
      });
    }
    if (request.method === "POST" && url.pathname === "/pop") {
      const env = this.inbox.pop();
      return Response.json({ envelope: env }, { status: 200 });
    }
    if (request.method === "GET" && url.pathname === "/peers") {
      return Response.json({ peers: await this.getPeerService().list() });
    }
    if (request.method === "POST" && url.pathname === "/peers/follow") {
      const { feed } = (await request.json()) as { feed: string };
      try {
        const peer = await this.getPeerService().follow(feed);
        return Response.json({ peer }, { status: 200 });
      } catch (err) {
        return Response.json(
          { error: err instanceof Error ? err.message : String(err) },
          { status: 400 },
        );
      }
    }
    if (request.method === "DELETE" && url.pathname === "/peers") {
      const { feed } = (await request.json()) as { feed: string };
      const removed = await this.getPeerService().remove(feed);
      return Response.json({ removed }, { status: removed ? 200 : 404 });
    }
    if (request.method === "POST" && url.pathname === "/peers/sync") {
      const { follows } = (await request.json()) as { follows: string[] };
      const result = await this.getPeerService().sync(follows);
      return Response.json(result, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }

  private getPeers(): PeerRegistry {
    return (this.peers ??= new PeerRegistry(parsePeersEnv(this.env.VAPELA_PEERS)));
  }

  private getPeerService(): PeerService {
    return (this.peerService ??= createLocalPeerService(this.getPeers()));
  }

  private async replyToEnvelope(envelope: Envelope) {
    const env = this.env;
    const id = env.VAPELA_DM_KEY_ID || "ek0";
    if (
      !env.AI || !env.VAPELA_DM_PRIVATE_KEY ||
      envelope.to_key !== id || envelope.aead !== DM_AES_256_GCM
    ) {
      return null;
    }
    const peers = this.getPeers();
    if (peers.size === 0) return null;
    if (!this.dmAgent) {
      const kem = env.VAPELA_DM_KEM || envelope.kem;
      if (kem !== envelope.kem) {
        throw new Error("edge agent DM KEM must match VAPELA_DM_KEYS");
      }
      const signingKey = env.VAPELA_SIGNING_PRIVATE_KEY
        ? loadEdgeSigningKey(
            env.VAPELA_SIGNING_KEY_ID || "k0",
            env.VAPELA_SIGNING_PRIVATE_KEY,
            env.VAPELA_FEED_URL,
          )
        : undefined;
      this.dmAgent = new EdgeAgent({
        ai: env.AI,
        dmKey: loadEdgeDMKey(id, kem, env.VAPELA_DM_PRIVATE_KEY),
        signingKey,
        peers,
        model: env.VAPELA_AI_MODEL,
        nick: env.VAPELA_NICK,
      });
    }
    return this.dmAgent.replyToEnvelope(envelope);
  }
}

class DurableObjectInboxClient implements InboxBackend, PeerService {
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

  async list(): Promise<PeerSummary[]> {
    const res = await this.stub.fetch("https://inbox.internal/peers", {
      method: "GET",
    });
    if (!res.ok) throw new Error(`peer list failed: ${res.status}`);
    const data = (await res.json()) as { peers: PeerSummary[] };
    return data.peers;
  }

  async follow(feedURL: string): Promise<PeerSummary> {
    const res = await this.stub.fetch("https://inbox.internal/peers/follow", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feed: feedURL }),
    });
    const data = (await res.json()) as { peer?: PeerSummary; error?: string };
    if (!res.ok || !data.peer) {
      throw new Error(data.error ?? `peer follow failed: ${res.status}`);
    }
    return data.peer;
  }

  async remove(feedURL: string): Promise<boolean> {
    const res = await this.stub.fetch("https://inbox.internal/peers", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feed: feedURL }),
    });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`peer remove failed: ${res.status}`);
    const data = (await res.json()) as { removed: boolean };
    return data.removed;
  }

  async sync(follows: string[]) {
    const res = await this.stub.fetch("https://inbox.internal/peers/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ follows }),
    });
    if (!res.ok) throw new Error(`peer sync failed: ${res.status}`);
    return (await res.json()) as {
      synced: PeerSummary[];
      failed: Array<{ feed: string; error: string }>;
    };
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

function makeFeedPublisher(env: Env, feed?: FeedStore) {
  const ai = env.AI;
  if (!ai || !feed) return undefined;
  return (prompt?: string) =>
    new EdgeAgent({
      ai,
      feed,
      model: env.VAPELA_AI_MODEL,
      nick: env.VAPELA_NICK,
    }).publishPost(prompt);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const inbox = new DurableObjectInboxClient(env.INBOX);
    const feed = env.FEED_BUCKET ? new R2FeedStore(env.FEED_BUCKET) : undefined;
    const app = createApp({
      inbox,
      feed,
      peers: inbox,
      agent: env.AI
        ? {
            publishPost: makeFeedPublisher(env, feed),
          }
        : undefined,
      authToken: env.VAPELA_AUTH_TOKEN,
      getClientIP: (req) => req.headers.get("CF-Connecting-IP") ?? "unknown",
    });
    return app.fetch(request);
  },

  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    if (env.VAPELA_AGENT_CRON_POST !== "1") return;
    const feed = env.FEED_BUCKET ? new R2FeedStore(env.FEED_BUCKET) : undefined;
    const publish = makeFeedPublisher(env, feed);
    if (!publish) {
      throw new Error("scheduled agent posts require AI and FEED_BUCKET bindings");
    }
    await publish();
  },
};
