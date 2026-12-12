import { createApp } from "./app.ts";
import { MemoryFeedStore } from "./feed.ts";
import { MemoryInbox, parseAcceptedKeysEnv } from "./inbox.ts";

const authToken = process.env.VAPELA_AUTH_TOKEN;
if (!authToken) {
  console.error("vapela-server: VAPELA_AUTH_TOKEN is required");
  process.exit(1);
}

const inbox = new MemoryInbox({
  acceptedKeys: parseAcceptedKeysEnv(process.env.VAPELA_DM_KEYS),
});
const feed = new MemoryFeedStore();
const app = createApp({
  inbox,
  feed,
  authToken,
  getClientIP: (req, env) =>
    (
      env as
        | { requestIP?: (r: Request) => { address?: string } | null }
        | undefined
    )?.requestIP?.(req)?.address ?? "unknown",
});

const port = Number(process.env.PORT ?? "8080");
const hostname = process.env.HOST ?? "127.0.0.1";

console.log(`vapela-server (bun) listening on http://${hostname}:${port}`);

export default {
  port,
  hostname,
  fetch: app.fetch,
};
