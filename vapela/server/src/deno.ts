import { createApp } from "./app.ts";
import { MemoryFeedStore } from "./feed.ts";
import { MemoryInbox, parseAcceptedKeysEnv } from "./inbox.ts";

// Minimal Deno ambient declaration so TypeScript typechecks cleanly outside Deno.
declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(
    options: { hostname?: string; port?: number },
    handler: (
      req: Request,
      info: { remoteAddr?: { hostname?: string } },
    ) => Response | Promise<Response>,
  ): unknown;
  exit(code?: number): never;
};

const authToken = Deno.env.get("VAPELA_AUTH_TOKEN");
if (!authToken) {
  console.error("vapela-server: VAPELA_AUTH_TOKEN is required");
  Deno.exit(1);
}

const inbox = new MemoryInbox({
  acceptedKeys: parseAcceptedKeysEnv(Deno.env.get("VAPELA_DM_KEYS")),
});
const feed = new MemoryFeedStore();
const app = createApp({
  inbox,
  feed,
  authToken,
  getClientIP: (_req, env) =>
    (env as { remoteAddr?: { hostname?: string } } | undefined)?.remoteAddr
      ?.hostname ?? "unknown",
});

const port = Number(Deno.env.get("PORT") ?? "8080");
const hostname = Deno.env.get("HOST") ?? "127.0.0.1";

console.log(`vapela-server (deno) listening on http://${hostname}:${port}`);
Deno.serve({ hostname, port }, (req, info) => app.fetch(req, info));
