import { serve } from "@hono/node-server";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { createApp } from "./app.ts";
import {
  computeStrongEtag,
  type FeedSnapshot,
  type FeedStore,
  MemoryFeedStore,
  requireAppendOnly,
} from "./feed.ts";
import { MemoryInbox, parseAcceptedKeysEnv } from "./inbox.ts";

class NodeFileFeedStore implements FeedStore {
  private readonly path: string;
  private cached: FeedSnapshot | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(path: string) {
    this.path = path;
  }

  async get(): Promise<FeedSnapshot | null> {
    if (this.cached) return this.cached;
    try {
      const buf = await readFile(this.path);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const snapshot = { bytes, etag: await computeStrongEtag(bytes) };
      this.cached ??= snapshot;
      return this.cached;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return this.cached;
      }
      throw err;
    }
  }

  async put(bytes: Uint8Array): Promise<FeedSnapshot> {
    const copy = new Uint8Array(bytes);
    const run = async (): Promise<FeedSnapshot> => {
      const previous = await this.get();
      requireAppendOnly(previous?.bytes, copy);
      const etag = await computeStrongEtag(copy);
      const tmp = `${this.path}.tmp.${process.pid}.${randomUUID()}`;
      try {
        await writeFile(tmp, copy, { mode: 0o644 });
        await rename(tmp, this.path);
      } catch (err) {
        try {
          await rm(tmp, { force: true });
        } catch (cleanupErr) {
          throw new AggregateError([err, cleanupErr], "could not publish or clean up feed");
        }
        throw err;
      }
      this.cached = { bytes: copy, etag };
      return this.cached;
    };
    const next = this.writeChain.then(run);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

const authToken = process.env.VAPELA_AUTH_TOKEN;
if (!authToken) {
  console.error("vapela-server: VAPELA_AUTH_TOKEN is required");
  process.exit(1);
}

const inbox = new MemoryInbox({
  acceptedKeys: parseAcceptedKeysEnv(process.env.VAPELA_DM_KEYS),
});
const feed: FeedStore = process.env.VAPELA_FEED_FILE
  ? new NodeFileFeedStore(process.env.VAPELA_FEED_FILE)
  : new MemoryFeedStore();

const app = createApp({
  inbox,
  feed,
  authToken,
  getClientIP: (_req, env) =>
    (
      env as
        | { incoming?: { socket?: { remoteAddress?: string } } }
        | undefined
    )?.incoming?.socket?.remoteAddress ?? "unknown",
});
const port = Number(process.env.PORT ?? "8080");
const hostname = process.env.HOST ?? "127.0.0.1";

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`vapela-server (node) listening on http://${info.address}:${info.port}`);
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    inbox.close();
    server.close(() => process.exit(0));
  });
}
