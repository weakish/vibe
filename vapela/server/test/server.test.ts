import { describe, expect, test, vi } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp } from "../src/app.ts";
import { MemoryFeedStore } from "../src/feed.ts";
import {
  type Envelope,
  KEM_CIPHERTEXT_SIZES,
  MemoryInbox,
  parseAcceptedKeysEnv,
  parseEnvelopeStrict,
  parseStrictRFC3339UTC,
} from "../src/inbox.ts";

function b64urlZeroes(byteLen: number): string {
  const bytes = new Uint8Array(byteLen);
  return Buffer.from(bytes).toString("base64url");
}

function makeEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  const idBytes = new Uint8Array(16);
  crypto.getRandomValues(idBytes);
  return {
    proto: "vapela-dm/1",
    id: Buffer.from(idBytes).toString("base64url"),
    to_key: "ek0",
    kem: "x25519-ml-kem-768",
    aead: "aes-256-gcm",
    enc: b64urlZeroes(KEM_CIPHERTEXT_SIZES["x25519-ml-kem-768"]),
    nonce: b64urlZeroes(12),
    expires_at: "2026-12-11T19:05:00Z",
    ct: b64urlZeroes(32),
    ...overrides,
  };
}

describe("feed serving & range polling", () => {
  test("PUT /api/feed, ETag/304, Range/206, suffix range, If-Range, 416, HEAD", async () => {
    const inbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
    });
    const feed = new MemoryFeedStore();
    const app = createApp({ inbox, feed, authToken: "secret" });

    // Before publish -> 404
    const missing = await app.request("/feed.stela");
    expect(missing.status).toBe(404);

    // Unauthorized upload -> 401 with WWW-Authenticate: Bearer
    const unauth = await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer wrong-length-token" },
      body: "@stela/1\n#profile ! feed.nick=\"alice\"\n",
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toBe("Bearer");

    // Invalid feed (no @stela/1 or missing trailing LF) -> 400
    const bad = await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer secret" },
      body: "not a stela doc\n",
    });
    expect(bad.status).toBe(400);

    const noTrailingLF = await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer secret" },
      body: "@stela/1",
    });
    expect(noTrailingLF.status).toBe(400);

    const v1 = " % feed comment\n\t@stela/1\t$dom:spec@1\n#profile ! feed.nick=\"alice\"\n";
    const bom = await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer secret" },
      body: "\uFEFF" + v1,
    });
    expect(bom.status).toBe(400);

    const put1 = await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "bearer  secret" },
      body: v1,
    });
    expect(put1.status).toBe(200);
    const { etag } = (await put1.json()) as { etag: string };

    // Full GET
    const get1 = await app.request("/feed.stela");
    expect(get1.status).toBe(200);
    expect(get1.headers.get("ETag")).toBe(etag);
    expect(await get1.text()).toBe(v1);

    // HEAD returns headers and empty body
    const head1 = await app.request("/feed.stela", {
      method: "HEAD",
      headers: { Range: "bytes=0-1" },
    });
    expect(head1.status).toBe(200);
    expect(head1.headers.get("Content-Length")).toBe(String(v1.length));
    expect(await head1.text()).toBe("");

    // If-None-Match (strong and weak) -> 304
    const res304 = await app.request("/feed.stela", {
      headers: { "If-None-Match": `W/${etag}` },
    });
    expect(res304.status).toBe(304);

    const failedPrecondition = await app.request("/feed.stela", {
      headers: { "If-Match": `W/${etag}`, "If-None-Match": etag },
    });
    expect(failedPrecondition.status).toBe(412);

    // Append new line and upload v2
    const delta = "#1 ! cache.hit=0.95 ^2026-12-11T19:00:00Z :ops\n";
    const v2 = v1 + delta;
    await app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer secret" },
      body: v2,
    });

    // Incremental Range poll -> 206
    const res206 = await app.request("/feed.stela", {
      headers: { Range: `bytes=${v1.length}-`, "If-None-Match": etag },
    });
    expect(res206.status).toBe(206);
    expect(res206.headers.get("Content-Range")).toBe(
      `bytes ${v1.length}-${v2.length - 1}/${v2.length}`,
    );
    expect(await res206.text()).toBe(delta);

    // Suffix range (including case-insensitive unit and oversized suffix) -> 206
    const resSuffix = await app.request("/feed.stela", {
      headers: { Range: "Bytes=-5" },
    });
    expect(resSuffix.status).toBe(206);
    expect(await resSuffix.text()).toBe(v2.slice(-5));

    const resHugeSuffix = await app.request("/feed.stela", {
      headers: { Range: "bytes=-99999999999999999999" },
    });
    expect(resHugeSuffix.status).toBe(206);
    expect(await resHugeSuffix.text()).toBe(v2);

    const resHugeEnd = await app.request("/feed.stela", {
      headers: { Range: `bytes=${v1.length}-99999999999999999999` },
    });
    expect(resHugeEnd.status).toBe(206);
    expect(await resHugeEnd.text()).toBe(delta);

    const resUnknownUnit = await app.request("/feed.stela", {
      headers: { Range: "statements=0-1" },
    });
    expect(resUnknownUnit.status).toBe(200);
    expect(await resUnknownUnit.text()).toBe(v2);

    // If-Range mismatch -> full 200
    const resIfRange = await app.request("/feed.stela", {
      headers: { Range: `bytes=${v1.length}-`, "If-Range": etag },
    });
    expect(resIfRange.status).toBe(200);
    expect(await resIfRange.text()).toBe(v2);

    // Out-of-bounds Range -> 416
    const res416 = await app.request("/feed.stela", {
      headers: { Range: "bytes=99999-" },
    });
    expect(res416.status).toBe(416);
  });

  test("only one divergent feed revision can extend the published prefix", async () => {
    const initial = '@stela/1\n#profile ! feed.nick="alice"\n';
    const feed = new MemoryFeedStore(new TextEncoder().encode(initial));
    const inbox = new MemoryInbox({ acceptedKeys: {} });
    const app = createApp({ inbox, feed, authToken: "secret" });
    const upload = (body: string) => app.request("/api/feed", {
      method: "PUT",
      headers: { Authorization: "Bearer secret" },
      body,
    });
    const revisions = [initial + "#1 ! count=1\n", initial + "#1 ! count=2\n"];
    const responses = await Promise.all(revisions.map(upload));
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    const published = revisions[responses.findIndex((res) => res.ok)];
    expect((await upload(initial)).status).toBe(409);
    expect((await upload(published)).status).toBe(200);
    expect(await (await app.request("/feed.stela")).text()).toBe(published);
  });
});

describe("keyless volatile RAM inbox", () => {
  test("returns 413 for oversized bodies before cancellation settles", async () => {
    const inbox = new MemoryInbox({ acceptedKeys: {} });
    const app = createApp({ inbox, authToken: "secret", maxInboxBodyBytes: 4 });

    for (const contentLength of [undefined, "5"]) {
      const headers = new Headers({ "Content-Type": "application/json" });
      if (contentLength !== undefined) headers.set("Content-Length", contentLength);
      let rejectCancellation: ((cause: Error) => void) | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(5));
        },
        cancel() {
          return new Promise<void>((_resolve, reject) => {
            rejectCancellation = reject;
          });
        },
      });
      try {
        const response = await app.request("/inbox", { method: "POST", headers, body });
        expect(response.status).toBe(413);
        expect(rejectCancellation).toBeDefined();
      } finally {
        rejectCancellation?.(new Error("stream disconnected"));
      }
    }
  });

  test("keeps a request queued when its immediate reply expires before removal", async () => {
    let nowMs = Date.UTC(2026, 11, 11, 19, 0, 0);
    const inbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
      now: () => nowMs,
    });
    const app = createApp({
      inbox,
      authToken: "secret",
      agent: {
        async replyToEnvelope(envelope) {
          const deadlineMs = nowMs + 500;
          nowMs = deadlineMs;
          return { reply: envelope, deadlineMs };
        },
      },
    });

    try {
      const envelope = makeEnvelope();
      const response = await app.request("/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(envelope),
      });
      expect(response.status).toBe(202);
      expect(await response.text()).toBe("");
      expect(inbox.pop()).toEqual(envelope);
    } finally {
      inbox.close();
    }
  });

  test("status codes, strict JSON validation, replay, TTL eviction, and pop-once", async () => {
    let nowMs = Date.UTC(2026, 11, 11, 19, 0, 0);
    const inbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
      maxQueue: 1,
      maxReplay: 10,
      maxTtlMs: 3600_000,
      skewAllowanceMs: 30_000,
      ratePerMinute: 20,
      now: () => nowMs,
    });
    const app = createApp({ inbox, authToken: "secret" });

    // Strict JSON checks: duplicate key & lone surrogate
    const dupRes = parseEnvelopeStrict(
      new TextEncoder().encode('{"proto":"vapela-dm/1","proto":"vapela-dm/1"}'),
    );
    expect(dupRes.ok).toBe(false);

    const surrRes = parseEnvelopeStrict(
      new TextEncoder().encode('{"proto":"\\uD800"}'),
    );
    expect(surrRes.ok).toBe(false);

    // 415 wrong content type
    const env1 = makeEnvelope({ expires_at: "2026-12-11T19:05:00Z" });
    const res415 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(env1),
    });
    expect(res415.status).toBe(415);
    expect(res415.headers.get("Cache-Control")).toBe("no-store");

    // 413 exceeds 256 KiB
    const res413 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "a".repeat(256 * 1024 + 1),
    });
    expect(res413.status).toBe(413);

    // 202 Accepted
    const withBOM = parseEnvelopeStrict(
      new TextEncoder().encode("\uFEFF" + JSON.stringify(env1)),
    );
    expect(withBOM.ok).toBe(false);

    const res202 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(env1),
    });
    expect(res202.status).toBe(202);
    expect(res202.headers.get("Cache-Control")).toBe("no-store");

    // 409 Conflict (replay)
    const res409 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(env1),
    });
    expect(res409.status).toBe(409);

    // 503 Queue full
    const env2 = makeEnvelope({ expires_at: "2026-12-11T19:05:00Z" });
    const res503 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(env2),
    });
    expect(res503.status).toBe(503);

    // 410 Gone (expired)
    const envExpired = makeEnvelope({ expires_at: "2026-12-11T18:59:59Z" });
    const res410 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envExpired),
    });
    expect(res410.status).toBe(410);

    // 400 exceeds max_ttl
    const envTooLong = makeEnvelope({ expires_at: "2026-12-11T21:00:00Z" });
    const res400 = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envTooLong),
    });
    expect(res400.status).toBe(400);

    // Pop unauthorized -> 401
    const popUnauth = await app.request("/api/inbox/pop", { method: "POST" });
    expect(popUnauth.status).toBe(401);

    // Pop authorized -> 200 raw encrypted envelope
    const pop1 = await app.request("/api/inbox/pop", {
      method: "POST",
      headers: { Authorization: "Bearer secret" },
    });
    expect(pop1.status).toBe(200);
    expect(pop1.headers.get("Cache-Control")).toBe("no-store");
    expect(await pop1.json()).toEqual(env1);

    // Second pop -> 204 empty
    const pop2 = await app.request("/api/inbox/pop", {
      method: "POST",
      headers: { Authorization: "Bearer secret" },
    });
    expect(pop2.status).toBe(204);

    // TTL eviction before pop
    const env3 = makeEnvelope({ expires_at: "2026-12-11T19:00:10Z" });
    const res202b = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(env3),
    });
    expect(res202b.status).toBe(202);
    nowMs += 11_000;
    const pop3 = await app.request("/api/inbox/pop", {
      method: "POST",
      headers: { Authorization: "Bearer secret" },
    });
    expect(pop3.status).toBe(204);
  });

  test("expires queued messages, replay IDs and rate windows while idle", () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 11, 19, 0, 0) });
    const inbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
      skewAllowanceMs: 0,
    });
    try {
      const env = makeEnvelope({ expires_at: "2026-12-11T19:00:00.000000001Z" });
      const raw = new TextEncoder().encode(JSON.stringify(env));
      expect(inbox.admit(raw, "local").status).toBe(202);
      vi.advanceTimersByTime(1);
      expect(inbox).toHaveProperty("queue", []);
      expect(inbox).toHaveProperty("replay", new Map());
      vi.advanceTimersByTime(59_999);
      expect(inbox).toHaveProperty("rates", new Map());
    } finally {
      inbox.close();
      vi.useRealTimers();
    }
  });

  test("rate limiter ignores spoofed proxy headers by default and config validates skew/duplicates", async () => {
    expect(() =>
      parseAcceptedKeysEnv("ek0=x25519,ek0=ml-kem-768"),
    ).toThrow();
    expect(() =>
      new MemoryInbox({
        acceptedKeys: { ek0: "x25519" },
        skewAllowanceMs: 60_001,
      }),
    ).toThrow();
    expect(parseStrictRFC3339UTC("0099-01-01T00:00:00Z")).toBe(
      Date.parse("0099-01-01T00:00:00Z"),
    );

    // skewAllowanceMs: 0 is honored (replay entry expires exactly at expires_at).
    let nowMs = Date.UTC(2026, 11, 11, 19, 0, 0);
    const inbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
      skewAllowanceMs: 0,
      ratePerMinute: 1,
      now: () => nowMs,
    });
    const app = createApp({ inbox, authToken: "secret" });

    const env1 = makeEnvelope({ expires_at: "2026-12-11T19:00:10Z" });
    const r1 = await app.request("/inbox", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "1.1.1.1",
        "X-Forwarded-For": "1.1.1.1",
      },
      body: JSON.stringify(env1),
    });
    expect(r1.status).toBe(202);

    // Spoofing different proxy headers must still hit the same default bucket -> 429
    const r2 = await app.request("/inbox", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "2.2.2.2",
        "X-Forwarded-For": "2.2.2.2",
      },
      body: JSON.stringify(makeEnvelope({ expires_at: "2026-12-11T19:00:10Z" })),
    });
    expect(r2.status).toBe(429);

    // With maxReplay=1 and skewAllowanceMs=0, replay entry is evicted right at expires_at.
    let replayNowMs = Date.UTC(2026, 11, 11, 19, 0, 0);
    const tightInbox = new MemoryInbox({
      acceptedKeys: { ek0: "x25519-ml-kem-768" },
      maxReplay: 1,
      skewAllowanceMs: 0,
      now: () => replayNowMs,
    });
    expect(
      tightInbox.admit(
        new TextEncoder().encode(
          JSON.stringify(makeEnvelope({ expires_at: "2026-12-11T19:00:10Z" })),
        ),
        "127.0.0.1",
      ).status,
    ).toBe(202);
    expect(tightInbox.pop()).not.toBeNull();
    replayNowMs = Date.UTC(2026, 11, 11, 19, 0, 10);
    expect(
      tightInbox.admit(
        new TextEncoder().encode(
          JSON.stringify(makeEnvelope({ expires_at: "2026-12-11T19:00:20Z" })),
        ),
        "127.0.0.1",
      ).status,
    ).toBe(202);
  });
});

describe("Go CLI <-> Hono keyless server interop", () => {
  test("encrypt with Go CLI -> POST /inbox -> pop raw envelope -> decrypt with Go CLI", async () => {
    const cliDir = resolve(import.meta.dir, "../../cli");
    const work = mkdtempSync(join(tmpdir(), "vapela-interop-"));
    const aliceDir = join(work, "alice");
    const bobDir = join(work, "bob");
    const bin = join(work, "vapela");

    try {
      const build = Bun.spawnSync(["go", "build", "-o", bin, "./cmd/vapela"], {
        cwd: cliDir,
      });
      if (build.exitCode !== 0) {
        throw new Error(`go build failed: ${build.stderr.toString()}`);
      }

      const runCLI = (args: string[], stdin?: string) => {
        const proc = Bun.spawnSync([bin, ...args], {
          stdin: stdin ? new TextEncoder().encode(stdin) : undefined,
        });
        if (proc.exitCode !== 0) {
          throw new Error(
            `vapela ${args.join(" ")} failed: ${proc.stderr.toString()}`,
          );
        }
        return proc.stdout.toString();
      };

      const alice = JSON.parse(
        runCLI([
          "init",
          "-data",
          aliceDir,
          "-nick",
          "alice",
          "-public-url",
          "https://alice.example",
        ]),
      );
      const bob = JSON.parse(
        runCLI([
          "init",
          "-data",
          bobDir,
          "-nick",
          "bob",
          "-public-url",
          "https://bob.example",
        ]),
      );

      // Encrypt signed hybrid PQ DM with Go CLI
      const envJSON = runCLI([
        "dm",
        "encrypt",
        "-data",
        aliceDir,
        "--to-key",
        bob.dm_key.id,
        "--kem",
        bob.dm_key.alg,
        "--to-pub",
        bob.dm_key.pub,
        "--kind",
        "vapor",
        "--body",
        "$a=cache; !a.hit=0.98",
        "--sign",
        "--feed-url",
        "https://alice.example/feed.stela",
      ]);

      // Deliver ciphertext to keyless Hono server
      const inbox = new MemoryInbox({
        acceptedKeys: { [bob.dm_key.id]: bob.dm_key.alg },
      });
      const app = createApp({ inbox, authToken: "bob-secret" });

      const deliver = await app.request("/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: envJSON,
      });
      expect(deliver.status).toBe(202);

      // Bob pops raw ciphertext envelope from keyless Hono server
      const popped = await app.request("/api/inbox/pop", {
        method: "POST",
        headers: { Authorization: "Bearer bob-secret" },
      });
      expect(popped.status).toBe(200);
      const poppedJSON = await popped.text();

      // Bob decrypts & verifies sealed-sender signature locally with Go CLI
      const decrypted = JSON.parse(
        runCLI(
          [
            "dm",
            "decrypt",
            "-data",
            bobDir,
            "--sender-pub",
            alice.signing_key.pub,
          ],
          poppedJSON,
        ),
      );
      expect(decrypted.plaintext.kind).toBe("vapor");
      expect(decrypted.plaintext.body).toBe("$a=cache; !a.hit=0.98");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
