import { ed25519 } from "@noble/curves/ed25519.js";
import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createApp, createLocalPeerService } from "../src/app.ts";
import {
  decryptEnvelope,
  encryptEnvelope,
  loadEdgeDMKey,
  loadEdgeSigningKey,
} from "../src/dm-crypto.ts";
import {
  DEFAULT_WORKERS_AI_MODEL,
  EdgeAgent,
  type WorkersAIRunner,
} from "../src/edge-agent.ts";
import { DEFAULT_MAX_FEED_UPLOAD_BYTES, MemoryFeedStore } from "../src/feed.ts";
import { type AdmitResult, type Envelope, MemoryInbox } from "../src/inbox.ts";
import {
  discoverPeerFromFeedURL,
  isSafePublicHTTPSURL,
  parseFollowsFromFeed,
  parsePeersEnv,
  PeerRegistry,
  peerFromFeedText,
} from "../src/peers.ts";
import worker, { type Env, VapelaInboxDO } from "../src/worker.ts";

describe("Option 1 immediate 200 OK encrypted replies + social discovery", () => {
  test("social discovery via /api/peers/follow + Go CLI <-> Edge Agent immediate 200 encrypted reply round-trip", async () => {
    const cliDir = resolve(import.meta.dir, "../../cli");
    const work = mkdtempSync(join(tmpdir(), "vapela-edge-reply-"));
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
          "bob-edge",
          "-public-url",
          "https://bob.example",
        ]),
      );

      const aliceFeedText = readFileSync(join(aliceDir, "feed.stela"), "utf-8");
      const bobDMSeed = readFileSync(
        join(bobDir, "dm.x25519-ml-kem-768.key"),
        "utf-8",
      ).trim();
      const bobSignSeed = readFileSync(
        join(bobDir, "feed.ed25519.key"),
        "utf-8",
      ).trim();

      const bobEdgeKey = loadEdgeDMKey("ek0", "x25519-ml-kem-768", bobDMSeed);
      const bobSignKey = loadEdgeSigningKey(
        "k0",
        bobSignSeed,
        "https://bob.example/feed.stela",
      );

      const aiCalls: Array<{ model: string; user: string }> = [];
      const mockAI: WorkersAIRunner = {
        async run(model, input) {
          const user = input.messages.find((m) => m.role === "user")?.content ?? "";
          aiCalls.push({ model, user });
          if (user.startsWith("peer_dm ")) {
            return { response: "+; >a.ttl->300s" };
          }
          return { response: "edge heartbeat ok" };
        },
      };

      const inbox = new MemoryInbox({
        acceptedKeys: { ek0: "x25519-ml-kem-768" },
      });
      const feed = new MemoryFeedStore();
      const registry = new PeerRegistry();
      const fetchedURLs: string[] = [];
      const peers = createLocalPeerService(registry, async (url) => {
        fetchedURLs.push(url);
        if (url === "https://alice.example/feed.stela") {
          return new Response(aliceFeedText, {
            status: 200,
            headers: { "Content-Type": "text/stela; charset=utf-8" },
          });
        }
        return new Response("not found", { status: 404 });
      });
      const agent = new EdgeAgent({
        ai: mockAI,
        feed,
        dmKey: bobEdgeKey,
        signingKey: bobSignKey,
        peers: registry,
        nick: "bob-edge",
      });
      const app = createApp({
        inbox,
        feed,
        peers,
        agent: {
          replyToEnvelope: (env) => agent.replyToEnvelope(env),
          publishPost: (prompt) => agent.publishPost(prompt),
        },
        authToken: "bob-secret",
      });

      // 1. Before Alice is allowlisted, her signed DM gets 202 Accepted with ZERO Workers AI calls.
      const dm1JSON = runCLI([
        "dm",
        "encrypt",
        "-data",
        aliceDir,
        "--to-key",
        "ek0",
        "--kem",
        "x25519-ml-kem-768",
        "--to-pub",
        bob.dm_key.pub,
        "--kind",
        "vapor",
        "--body",
        "$a=cache; !a.hit=0.41?",
        "--sign",
        "--feed-url",
        "https://alice.example/feed.stela",
      ]);
      const resUnlisted = await app.request("/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: dm1JSON,
      });
      expect(resUnlisted.status).toBe(202);
      expect(aiCalls.length).toBe(0);
      // Still available for manual owner pop.
      const manualPop = await app.request("/api/inbox/pop", {
        method: "POST",
        headers: { Authorization: "Bearer bob-secret" },
      });
      expect(manualPop.status).toBe(200);

      // 2. Owner follows Alice via social discovery (POST /api/peers/follow).
      const followRes = await app.request("/api/peers/follow", {
        method: "POST",
        headers: {
          Authorization: "Bearer bob-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ feed: "https://alice.example/feed.stela" }),
      });
      expect(followRes.status).toBe(200);
      const followBody = (await followRes.json()) as {
        peer: { feed: string; nick: string; enc_key: { id: string; kem: string } };
      };
      expect(followBody.peer.feed).toBe("https://alice.example/feed.stela");
      expect(followBody.peer.nick).toBe("alice");
      expect(followBody.peer.enc_key).toEqual({
        id: "ek0",
        kem: "x25519-ml-kem-768",
      });

      // List peers
      const listRes = await app.request("/api/peers", {
        headers: { Authorization: "Bearer bob-secret" },
      });
      expect(listRes.status).toBe(200);
      expect(((await listRes.json()) as { peers: unknown[] }).peers.length).toBe(1);

      // 3. Now Alice sends a signed DM -> Bob immediately returns 200 OK with an encrypted reply!
      const dm2JSON = runCLI([
        "dm",
        "encrypt",
        "-data",
        aliceDir,
        "--to-key",
        "ek0",
        "--kem",
        "x25519-ml-kem-768",
        "--to-pub",
        bob.dm_key.pub,
        "--kind",
        "vapor",
        "--body",
        "$a=cache; !a.hit=0.41; >a.ttl->300s?",
        "--sign",
        "--feed-url",
        "https://alice.example/feed.stela",
      ]);
      const dm2 = JSON.parse(dm2JSON) as Envelope;

      const replyRes = await app.request("/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: dm2JSON,
      });
      expect(replyRes.status).toBe(200);
      expect(replyRes.headers.get("Cache-Control")).toBe("no-store");
      expect(aiCalls.length).toBe(1);
      expect(aiCalls[0].model).toBe(DEFAULT_WORKERS_AI_MODEL);

      const replyEnvJSON = await replyRes.text();
      // Alice decrypts Bob's TS-encrypted immediate reply using the Go CLI and verifies Bob's sealed-sender signature!
      const aliceDecrypted = JSON.parse(
        runCLI(
          [
            "dm",
            "decrypt",
            "-data",
            aliceDir,
            "--sender-pub",
            bob.signing_key.pub,
          ],
          replyEnvJSON,
        ),
      );
      expect(aliceDecrypted.plaintext.kind).toBe("vapor");
      expect(aliceDecrypted.plaintext.body).toBe("+; >a.ttl->300s");
      expect(aliceDecrypted.plaintext.reply_to).toBe(dm2.id);
      expect(aliceDecrypted.plaintext.from.feed).toBe(
        "https://bob.example/feed.stela",
      );

      // The answered request was removed from the queue (pop returns 204),
      // and replaying dm2 still returns 409 Conflict!
      expect(
        (
          await app.request("/api/inbox/pop", {
            method: "POST",
            headers: { Authorization: "Bearer bob-secret" },
          })
        ).status,
      ).toBe(204);
      expect(
        (
          await app.request("/inbox", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: dm2JSON,
          })
        ).status,
      ).toBe(409);

      // 4. Remove Alice from allowlist -> DELETE /api/peers
      const delRes = await app.request("/api/peers", {
        method: "DELETE",
        headers: {
          Authorization: "Bearer bob-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ feed: "https://alice.example/feed.stela" }),
      });
      expect(delRes.status).toBe(200);
      expect(registry.size).toBe(0);

      // 5. Sync from own feed.stela feed.follows via POST /api/peers/sync
      const bobFeedWithFollow =
        `@stela/1\n#profile ! feed.nick="bob-edge"; ! feed.follows=["https://alice.example/feed.stela", "https://missing.example/feed.stela", "https://alice.example/feed.stela"] ^2026-12-12T00:00:00Z\n`;
      await feed.put(new TextEncoder().encode(bobFeedWithFollow));
      const syncRes = await app.request("/api/peers/sync", {
        method: "POST",
        headers: { Authorization: "Bearer bob-secret" },
      });
      expect(syncRes.status).toBe(200);
      const syncBody = (await syncRes.json()) as {
        synced: Array<{ feed: string }>;
        failed: Array<{ feed: string; error: string }>;
      };
      expect(syncBody.synced.map((p) => p.feed)).toEqual([
        "https://alice.example/feed.stela",
      ]);
      expect(syncBody.failed.length).toBe(1);
      expect(fetchedURLs).toEqual([
        "https://alice.example/feed.stela",
        "https://alice.example/feed.stela",
        "https://missing.example/feed.stela",
      ]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("SSRF guard blocks private/loopback feed URLs and parses profile key descriptors", async () => {
    expect(isSafePublicHTTPSURL("https://alice.example/feed.stela")).toBe(true);
    expect(isSafePublicHTTPSURL("http://alice.example/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://localhost/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://127.0.0.1/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://169.254.169.254/latest")).toBe(false);
    expect(isSafePublicHTTPSURL("https://10.0.0.1/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://[::1]/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://user:pass@alice.example/feed.stela")).toBe(false);

    await expect(
      discoverPeerFromFeedURL("https://127.0.0.1/feed.stela"),
    ).rejects.toThrow(/public absolute HTTPS URL/);

    const feedText =
      `@stela/1\n#profile ! feed.nick="carol"; ! feed.keys=[{id:"k0", alg:"ed25519", pub:"hex:${"11".repeat(32)}"}]; ! feed.enc_keys=[{id:"ek0", alg:"x25519", pub:"hex:${"22".repeat(32)}"}]; ! feed.follows=["https://dave.example/feed.stela"] ^2026-12-12T00:00:00Z\n`;
    const peer = peerFromFeedText(feedText, "https://carol.example/feed.stela");
    expect(peer.nick).toBe("carol");
    expect(peer.signingKeys.length).toBe(1);
    expect(peer.encKey.kem).toBe("x25519");
    expect(parseFollowsFromFeed(feedText)).toEqual(["https://dave.example/feed.stela"]);

    // Static VAPELA_PEERS parsing
    const staticPeers = parsePeersEnv(
      JSON.stringify([
        {
          feed: "https://carol.example/feed.stela",
          nick: "carol",
          signing_key_id: "k0",
          signing_pub: `hex:${"11".repeat(32)}`,
          enc_key_id: "ek0",
          enc_kem: "x25519",
          enc_pub: `hex:${"22".repeat(32)}`,
        },
      ]),
    );
    expect(staticPeers.length).toBe(1);
    expect(() =>
      parsePeersEnv(
        JSON.stringify([
          {
            feed: "https://carol.example/feed.stela",
            inbox: "http://carol.example/inbox",
            signing_key_id: "k0",
            signing_pub: `hex:${"11".repeat(32)}`,
            enc_key_id: "ek0",
            enc_kem: "x25519",
            enc_pub: `hex:${"22".repeat(32)}`,
          },
        ]),
      ),
    ).toThrow(/inbox must be an HTTPS URL/);
  });

  test("encryptEnvelope <-> decryptEnvelope across all 4 KEMs and fallback to 202 on unsigned/AI failure/expired deadline", async () => {
    let nowMs = Date.UTC(2026, 11, 12, 3, 0, 0);
    const aliceSign = loadEdgeSigningKey(
      "k0",
      "11".repeat(32),
      "https://alice.example/feed.stela",
    );
    const aliceDM = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));

    for (const [kem, seedHex] of [
      ["x25519", "33".repeat(32)],
      ["ml-kem-768", "44".repeat(64)],
      ["x25519-ml-kem-768", "55".repeat(96)],
      ["ml-kem-1024", "66".repeat(64)],
    ] as const) {
      const bobDM = loadEdgeDMKey("ek0", kem, seedHex);
      const env = await encryptEnvelope({
        toKey: "ek0",
        kem,
        toPub: bobDM.publicKey,
        expiresAtMs: nowMs + 60_123,
        plaintext: { kind: "vapor", body: "+; ok" },
        signingKey: aliceSign,
      });
      const dec = await decryptEnvelope(env, bobDM, {
        now: () => nowMs,
        resolveSenderKey: (f, k) =>
          f === "https://alice.example/feed.stela" && k === "k0"
            ? aliceSign.publicKey
            : null,
      });
      expect(dec.verifiedSender).toBe(true);
      expect(dec.plaintext.body).toBe("+; ok");
      expect(dec.expiresAtMs).toBe(nowMs + 60_123);
    }

    // Unsigned DM -> replyToEnvelope returns null without calling AI
    const bobDM = loadEdgeDMKey("ek0", "x25519", "77".repeat(32));
    const registry = new PeerRegistry([
      {
        feed: "https://alice.example/feed.stela",
        signingKeys: [{ id: "k0", pub: aliceSign.publicKey }],
        encKey: { id: "ek0", kem: "x25519", pub: aliceDM.publicKey },
      },
    ]);
    let aiCount = 0;
    const agent = new EdgeAgent({
      ai: {
        async run(_model, _input, options) {
          aiCount++;
          expect(options?.signal).toBeInstanceOf(AbortSignal);
          if (aiCount === 2) throw new Error("transient inference failure");
          nowMs += 2000; // expire short ttl_ms during inference
          return { response: "too late" };
        },
      },
      dmKey: bobDM,
      peers: registry,
      now: () => nowMs,
    });

    const unsignedEnv = await encryptEnvelope({
      toKey: "ek0",
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: nowMs + 60_000,
      plaintext: { kind: "vapor", body: "anon" },
    });
    expect(await agent.replyToEnvelope(unsignedEnv)).toBeNull();
    expect(aiCount).toBe(0);

    // Signed DM whose ttl_ms expires during Workers AI inference -> returns null (202 fallback)
    const shortEnv = await encryptEnvelope({
      toKey: "ek0",
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: nowMs + 60_000,
      plaintext: { kind: "vapor", body: "urgent", ttl_ms: 500 },
      signingKey: aliceSign,
    });
    expect(await agent.replyToEnvelope(shortEnv)).toBeNull();
    expect(aiCount).toBe(1);

    const failedEnv = await encryptEnvelope({
      toKey: "ek0",
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: nowMs + 60_000,
      plaintext: { kind: "vapor", body: "?" },
      signingKey: aliceSign,
    });
    expect(await agent.replyToEnvelope(failedEnv)).toBeNull();
    expect(aiCount).toBe(2);

    const unterminatedStela = await encryptEnvelope({
      toKey: "ek0",
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: nowMs + 60_000,
      plaintext: { kind: "stela", body: "@stela/1\n% trailing comment" },
      signingKey: aliceSign,
    });
    await expect(
      decryptEnvelope(unterminatedStela, bobDM, { now: () => nowMs }),
    ).rejects.toThrow(/missing terminating LF/);
  });

  test("PeerRegistry.resolveSender enforces exact key IDs and inline ed25519 keys", () => {
    const seed0 = new Uint8Array(32).fill(0x11);
    const seed1 = new Uint8Array(32).fill(0x22);
    const seed2 = new Uint8Array(32).fill(0x33);
    const pub0 = ed25519.getPublicKey(seed0);
    const pub1 = ed25519.getPublicKey(seed1);
    const pub2 = ed25519.getPublicKey(seed2);
    const encPub = new Uint8Array(32).fill(0x44);

    const registry = new PeerRegistry([
      {
        feed: "https://alice.example/feed.stela",
        signingKeys: [
          { id: "k0", pub: pub0 },
          { id: "k1", pub: pub1 },
        ],
        encKey: { id: "ek0", kem: "x25519", pub: encPub },
      },
      {
        feed: "https://bob.example/feed.stela",
        signingKeys: [{ id: "k0", pub: pub2 }],
        encKey: { id: "ek0", kem: "x25519", pub: encPub },
      },
    ]);

    expect(
      registry.resolveSender("https://alice.example/feed.stela", "k1")?.signingPub,
    ).toEqual(pub1);
    expect(
      registry.resolveSender("https://alice.example/feed.stela", "k999"),
    ).toBeNull();

    const hex1 = Array.from(pub1, (b) => b.toString(16).padStart(2, "0")).join("");
    expect(
      registry.resolveSender(
        "https://alice.example/feed.stela",
        `ed25519:${hex1}`,
      )?.signingPub,
    ).toEqual(pub1);

    // Omitted feed: k0 is ambiguous across Alice and Bob, k1 uniquely resolves to Alice.
    expect(registry.resolveSender("", "k0")).toBeNull();
    expect(registry.resolveSender("", "k1")?.peer.feed).toBe(
      "https://alice.example/feed.stela",
    );
    expect(registry.resolveSender("", "k999")).toBeNull();
  });

  test("SSRF trailing-dot/special IPv4, STELA #profile whitespace/key rules, and parseFollowsFromFeed", () => {
    expect(isSafePublicHTTPSURL("https://localhost./feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://foo.local./feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://foo.internal./feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://router.home.arpa/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://127.0.0.1./feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://192.0.2.1/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://224.0.0.1/feed.stela")).toBe(false);
    expect(isSafePublicHTTPSURL("https://alice.example/feed.stela#")).toBe(false);

    // Tabs and multiple spaces outside strings are valid STELA v1 whitespace.
    const spacedFeed =
      `@stela/1\n#profile\t!\tfeed.nick="carol";\t!  feed.keys=[{id:"k0", alg:"ed25519", pub:"hex:${"11".repeat(32)}"}]; ! feed.enc_keys=[{id:"ek0", alg:"x25519", pub:"hex:${"22".repeat(32)}"}] ^2026-12-12T00:00:00Z\n`;
    expect(peerFromFeedText(spacedFeed, "https://carol.example/feed.stela").nick).toBe(
      "carol",
    );

    // #profile must be the first statement; bare hex in #profile is rejected.
    const lateProfile =
      `@stela/1\n#1 ! note="first"\n#profile ! feed.keys=[{id:"k0", alg:"ed25519", pub:"hex:${"11".repeat(32)}"}]; ! feed.enc_keys=[{id:"ek0", alg:"x25519", pub:"hex:${"22".repeat(32)}"}]\n`;
    expect(() => peerFromFeedText(lateProfile, "https://carol.example/feed.stela")).toThrow(
      /no #profile/,
    );

    const bareHexProfile =
      `@stela/1\n#profile ! feed.keys=[{id:"k0", alg:"ed25519", pub:"${"11".repeat(32)}"}]; ! feed.enc_keys=[{id:"ek0", alg:"x25519", pub:"hex:${"22".repeat(32)}"}]\n`;
    expect(() =>
      peerFromFeedText(bareHexProfile, "https://carol.example/feed.stela"),
    ).toThrow(/hex: or base64url:/);

    expect(parseFollowsFromFeed("@stela/1\n#1 ! note=\"no profile\"\n")).toEqual([]);
    expect(() =>
      parseFollowsFromFeed("@stela/1\n#profile ! feed.follows=[123]\n"),
    ).toThrow(/invalid string in list/);
  });

  test("discovers expanded profile fields only from a complete feed with usable keys", async () => {
    const feedURL = "https://alice.example/feed.stela";
    const aliceKey = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));
    const encPub = Buffer.from(aliceKey.publicKey).toString("hex");
    const signPub = Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(0x11))).toString("hex");
    const signPub2 = Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(0x22))).toString("hex");
    const profile = [
      "@stela/1",
      "$def f=tw.feed",
      "$def tw=twstela",
      "$def other=https://other.example/feed.stela",
      "$def followsURL=other",
      "$def inboxURL=https://alice.example/inbox",
      `$def dmPub=hex:${encPub}`,
      "$tbl keys(alg, pub, id)",
      `#profile ! "role=peer"; ! "role=operator"; ! f.keys=keys["ed25519", "hex:${signPub}", "k0" | "ed25519", "hex:${signPub2}", "k1"]; ! f.enc_keys=keys["x25519", dmPub, "ek0"]; ! f.follows=[followsURL]; ! f.inbox=inboxURL`,
    ].join("\n");
    const peer = peerFromFeedText(`${profile}\n`, feedURL);
    expect(peer.signingKeys.map((key) => key.id)).toEqual(["k0", "k1"]);
    expect(peer.encKey.pub).toEqual(aliceKey.publicKey);
    expect(peer.inbox).toBe("https://alice.example/inbox");
    expect(parseFollowsFromFeed(`${profile}\n`)).toEqual(["https://other.example/feed.stela"]);
    expect(() => peerFromFeedText(`${profile}; ! feed.keys=[]\n`, feedURL)).toThrow(
      "duplicate #profile assignment feed.keys",
    );

    const registry = new PeerRegistry();
    const partial = createLocalPeerService(registry, async () =>
      new Response(`${profile}\n`, { status: 206 }),
    );
    await expect(partial.follow(feedURL)).rejects.toThrow("expected complete peer feed");
    const invalidEncKey = createLocalPeerService(registry, async () =>
      new Response(`${profile.replace(encPub, "00".repeat(32))}\n`),
    );
    await expect(invalidEncKey.follow(feedURL)).rejects.toThrow("peer encryption key ek0 is unusable");
    const invalidSigningKey = createLocalPeerService(registry, async () =>
      new Response(`${profile.replace(signPub, "00".repeat(32))}\n`),
    );
    await expect(invalidSigningKey.follow(feedURL)).rejects.toThrow("peer signing key k0 is unusable");
    expect(registry.size).toBe(0);

    const largeFeed = createLocalPeerService(registry, async () =>
      new Response(`${profile}\n%${"a".repeat(1024 * 1024)}\n`),
    );
    expect((await largeFeed.follow(feedURL)).feed).toBe(feedURL);
    await expect(
      discoverPeerFromFeedURL(feedURL, async () =>
        new Response("too big", {
          status: 200,
          headers: { "Content-Length": String(5 * 1024 * 1024) },
        }),
      ),
    ).rejects.toThrow("peer feed exceeds size limit");
    expect(() => new PeerRegistry([peer, peer])).toThrow("duplicate static peer feed");
  });

  test("peer removal takes precedence over pending sync work", async () => {
    const aliceFeed = "https://alice.example/feed.stela";
    const bobFeed = "https://bob.example/feed.stela";
    const signingPub = Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(0x11))).toString("hex");
    const dm = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));
    const encPub = Buffer.from(dm.publicKey).toString("hex");
    const profile = `@stela/1\n#profile ! feed.keys=[{id:"k0", alg:"ed25519", pub:"hex:${signingPub}"}]; ! feed.enc_keys=[{id:"ek0", alg:"x25519", pub:"hex:${encPub}"}]\n`;
    const registry = new PeerRegistry([peerFromFeedText(profile, aliceFeed)]);
    let finishFetch!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { finishFetch = resolve; });
    const fetched: string[] = [];
    const service = createLocalPeerService(registry, (url) => {
      fetched.push(url);
      return response;
    });

    const sync = service.sync([aliceFeed, bobFeed]);
    expect(service.remove(aliceFeed)).toBe(true);
    expect(service.remove(bobFeed)).toBe(true);
    finishFetch(new Response(profile));
    const result = await sync;
    expect(result.synced).toEqual([]);
    expect(result.failed.map(({ feed }) => feed)).toEqual([aliceFeed, bobFeed]);
    expect(fetched).toEqual([aliceFeed]);
    expect(registry.size).toBe(0);
  });

  test("keeps in-flight replies tied to the current sender keys and deadline", async () => {
    let nowMs = Date.UTC(2026, 11, 12, 3, 0, 0);
    const feed = "https://alice.example/feed.stela";
    const signer = loadEdgeSigningKey("k0", "11".repeat(32), feed);
    const alice = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));
    const bob = loadEdgeDMKey("ek0", "x25519", "33".repeat(32));
    const peer = {
      feed,
      signingKeys: [{ id: signer.id, pub: signer.publicKey }],
      encKey: { id: alice.id, kem: alice.kem, pub: alice.publicKey },
    };
    const registry = new PeerRegistry([peer]);
    const makeRequest = () => encryptEnvelope({
      toKey: bob.id,
      kem: bob.kem,
      toPub: bob.publicKey,
      expiresAtMs: nowMs + 60_000,
      plaintext: { kind: "vapor", body: "?", ttl_ms: 500 },
      signingKey: signer,
    });
    let aiCalls = 0;
    let duringInference: (() => void) | undefined;
    const agent = new EdgeAgent({
      ai: {
        async run() {
          aiCalls++;
          duringInference?.();
          return { response: "+; ok" };
        },
      },
      dmKey: bob,
      peers: registry,
      now: () => nowMs,
    });

    const resolveSender = registry.resolveSender.bind(registry);
    const lookup = spyOn(registry, "resolveSender").mockImplementationOnce((feed, key) => {
      const authorized = resolveSender(feed, key);
      queueMicrotask(() => registry.upsert({
        ...peer,
        encKey: { id: bob.id, kem: bob.kem, pub: bob.publicKey },
      }));
      return authorized;
    });
    try {
      expect(await agent.replyToEnvelope(await makeRequest())).toBeNull();
      expect(aiCalls).toBe(0);
    } finally {
      lookup.mockRestore();
    }

    registry.upsert(peer);
    duringInference = () => registry.upsert({
      ...peer,
      nick: "alice",
      signingKeys: [{ id: signer.id, pub: new Uint8Array(signer.publicKey) }],
      encKey: { ...peer.encKey, pub: new Uint8Array(alice.publicKey) },
    });
    expect(await agent.replyToEnvelope(await makeRequest())).not.toBeNull();
    expect(registry.get(feed)?.nick).toBe("alice");
    expect(aiCalls).toBe(1);

    duringInference = () => { registry.remove(feed); };
    expect(await agent.replyToEnvelope(await makeRequest())).toBeNull();
    expect(aiCalls).toBe(2);

    registry.upsert(peer);
    duringInference = undefined;
    const request = await makeRequest();
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const delayedEncryption = spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      nowMs += 500;
      return encrypt(...args);
    });
    try {
      expect(await agent.replyToEnvelope(request)).toBeNull();
      expect(delayedEncryption).toHaveBeenCalledTimes(1);
      expect(aiCalls).toBe(3);
    } finally {
      delayedEncryption.mockRestore();
    }
  });

  test("removeQueued race guard prevents double-handling when owner pops during reply generation", async () => {
    const aliceSign = loadEdgeSigningKey(
      "k0",
      "11".repeat(32),
      "https://alice.example/feed.stela",
    );
    const aliceDM = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));
    const bobDM = loadEdgeDMKey("ek0", "x25519", "33".repeat(32));
    const inbox = new MemoryInbox({ acceptedKeys: { ek0: "x25519" } });
    const registry = new PeerRegistry([
      {
        feed: "https://alice.example/feed.stela",
        signingKeys: [{ id: "k0", pub: aliceSign.publicKey }],
        encKey: { id: "ek0", kem: "x25519", pub: aliceDM.publicKey },
      },
    ]);
    let aiCalls = 0;
    const agent = new EdgeAgent({
      ai: {
        async run() {
          aiCalls++;
          // Simulate owner popping the DM while AI inference is in flight.
          expect(inbox.pop()).not.toBeNull();
          return { response: "+; ok" };
        },
      },
      dmKey: bobDM,
      peers: registry,
    });
    const app = createApp({
      inbox,
      agent: { replyToEnvelope: (env) => agent.replyToEnvelope(env) },
      authToken: "secret",
    });

    const reqEnv = await encryptEnvelope({
      toKey: "ek0",
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: Date.now() + 60_000,
      plaintext: { kind: "vapor", body: "?" },
      signingKey: aliceSign,
    });
    const res = await app.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqEnv),
    });
    expect(res.status).toBe(202);
    expect(aiCalls).toBe(1);

    const popOnlyInbox = new MemoryInbox({ acceptedKeys: { ek0: "x25519" } });
    const replyToEnvelope = async () => {
      aiCalls++;
      return { reply: reqEnv, deadlineMs: Date.now() + 60_000 };
    };
    const appWithoutAtomicRemoval = createApp({
      inbox: {
        admit: popOnlyInbox.admit.bind(popOnlyInbox),
        pop: popOnlyInbox.pop.bind(popOnlyInbox),
      },
      agent: { replyToEnvelope },
      authToken: "secret",
    });
    const accepted = await appWithoutAtomicRemoval.request("/inbox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqEnv),
    });
    expect(accepted.status).toBe(202);
    expect(popOnlyInbox.pop()).toEqual(reqEnv);
    expect(aiCalls).toBe(1);
  });

  test("publishes manual and scheduled notes independently of DM configuration", async () => {
    const event = {} as ScheduledEvent;
    const ctx = {} as ExecutionContext;
    const feed = new MemoryFeedStore();
    const env: Env = {
      VAPELA_AUTH_TOKEN: "sec",
      VAPELA_AGENT_CRON_POST: "1",
      VAPELA_DM_PRIVATE_KEY: "invalid hex",
      VAPELA_PEERS: "invalid peer config",
      AI: { async run() { return { response: "ready" }; } },
      INBOX: {
        idFromName: () => "default",
        get: () => ({
          fetch() { throw new Error("feed publishing called the inbox"); },
        }),
      } as unknown as DurableObjectNamespace,
      FEED_BUCKET: {
        async get() {
          const revision = await feed.get();
          return revision && {
            arrayBuffer: async () => new Uint8Array(revision.bytes).buffer,
            httpEtag: revision.etag,
            customMetadata: { etag: revision.etag },
          };
        },
        put(_key: string, bytes: Uint8Array) {
          return feed.put(bytes);
        },
      } as unknown as R2Bucket,
    };
    await expect(
      worker.scheduled(event, { ...env, FEED_BUCKET: undefined }, ctx),
    ).rejects.toThrow(/AI and FEED_BUCKET/);

    const post = await worker.fetch(new Request("https://bob.example/api/agent/post", {
      method: "POST",
      headers: { Authorization: "Bearer sec" },
    }), env);
    expect(post.status).toBe(201);
    await worker.scheduled(event, env, ctx);
    const response = await worker.fetch(new Request("https://bob.example/feed.stela"), env);
    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/agent\.note="ready"[^\n]*\n#[^\n]+agent\.note="ready"/);
  });

  test("chooses an unused post handle and preserves the feed context", async () => {
    const now = Date.UTC(2026, 11, 12, 3, 0, 0);
    const uuid = "07e7b349-adb2-470a-bad9-4f99afae0da7";
    const randomUUID = spyOn(crypto, "randomUUID").mockReturnValue(uuid);
    try {
      const base = `#e${Math.floor(now / 1000)}_${uuid}`;
      const text = `@stela/1\n$use ${base}=https://example.org/feed.stela#1\n` +
        `${base}_1 ! ok=true\n$ctx :checkpoint\n`;
      const feed = new MemoryFeedStore(new TextEncoder().encode(text));
      const agent = new EdgeAgent({
        ai: { async run() { return { response: "ready" }; } },
        feed,
        now: () => now,
      });
      const post = await agent.publishPost();
      expect(post.handle).toBe(`${base}_2`);
      const snapshot = await feed.get();
      expect(new TextDecoder().decode(snapshot?.bytes)).toBe(
        `${text}$ctx\n${post.line}\n$ctx :checkpoint\n`,
      );
    } finally {
      randomUUID.mockRestore();
    }
  });

  test("rejects an append that would exceed the feed size limit", async () => {
    const header = "@stela/1\n%";
    const padding = "a".repeat(DEFAULT_MAX_FEED_UPLOAD_BYTES - header.length - 2);
    const feed = new MemoryFeedStore(new TextEncoder().encode(`${header}${padding}\n`));
    const agent = new EdgeAgent({
      ai: { async run() { return { response: "ready" }; } },
      feed,
    });
    const before = await feed.get();
    await expect(agent.publishPost()).rejects.toThrow(/feed limit/);
    expect((await feed.get())?.etag).toBe(before?.etag);
  });

  test("worker.fetch routes POST /inbox through VapelaInboxDO for immediate 200 reply and peer removal", async () => {
    const aliceSign = loadEdgeSigningKey(
      "k0",
      "11".repeat(32),
      "https://alice.example/feed.stela",
    );
    const aliceDM = loadEdgeDMKey("ek0", "x25519", "22".repeat(32));
    const bobDM = loadEdgeDMKey("ek0", "x25519", "33".repeat(32));
    const bobSign = loadEdgeSigningKey(
      "k0",
      "44".repeat(32),
      "https://bob.example/feed.stela",
    );

    let doInstance: VapelaInboxDO | undefined;
    let expireReplyInTransit = false;
    const env: Env = {
      VAPELA_AUTH_TOKEN: "worker-secret",
      VAPELA_DM_KEYS: "ek0=x25519",
      VAPELA_DM_PRIVATE_KEY: "33".repeat(32),
      VAPELA_SIGNING_PRIVATE_KEY: "44".repeat(32),
      VAPELA_FEED_URL: "https://bob.example/feed.stela",
      VAPELA_PEERS: JSON.stringify([
        {
          feed: "https://alice.example/feed.stela",
          nick: "alice",
          signing_key_id: "k0",
          signing_pub: Array.from(aliceSign.publicKey, (b) =>
            b.toString(16).padStart(2, "0"),
          ).join(""),
          enc_key_id: "ek0",
          enc_kem: "x25519",
          enc_pub: Array.from(aliceDM.publicKey, (b) =>
            b.toString(16).padStart(2, "0"),
          ).join(""),
        },
      ]),
      AI: {
        async run() {
          return { response: "+; ok" };
        },
      },
      INBOX: {
        idFromName: () => "default",
        get: () => ({
          async fetch(url: string, init: RequestInit) {
            doInstance ??= new VapelaInboxDO({} as DurableObjectState, env);
            const response = await doInstance.fetch(new Request(url, init));
            if (expireReplyInTransit && new URL(url).pathname === "/admit") {
              const result = (await response.json()) as AdmitResult;
              expect(result.status).toBe(200);
              return Response.json({ ...result, deadlineMs: Date.now() });
            }
            return response;
          },
        }),
      } as unknown as DurableObjectNamespace,
    };

    const makeRequest = (toKey = "ek0") => encryptEnvelope({
      toKey,
      kem: "x25519",
      toPub: bobDM.publicKey,
      expiresAtMs: Date.now() + 60_000,
      plaintext: { kind: "vapor", body: "?" },
      signingKey: aliceSign,
    });
    const reqEnv = await makeRequest();
    const res = await worker.fetch(
      new Request("https://bob.example/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqEnv),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const replyEnv = (await res.json()) as Envelope;
    const dec = await decryptEnvelope(replyEnv, aliceDM, {
      resolveSenderKey: (feed, key) =>
        feed === "https://bob.example/feed.stela" && key === "k0"
          ? bobSign.publicKey
          : null,
    });
    expect(dec.verifiedSender).toBe(true);
    expect(dec.plaintext.reply_to).toBe(reqEnv.id);
    expect(dec.plaintext.body).toBe("+; ok");

    expireReplyInTransit = true;
    const late = await worker.fetch(
      new Request("https://bob.example/inbox", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(await makeRequest()),
      }),
      env,
    );
    expect(late.status).toBe(202);
    expect(await late.text()).toBe("");

    const pop = await worker.fetch(
      new Request("https://bob.example/api/inbox/pop", {
        method: "POST",
        headers: { Authorization: "Bearer worker-secret" },
      }),
      env,
    );
    expect(pop.status).toBe(204);

    const peers = await worker.fetch(
      new Request("https://bob.example/api/peers", {
        headers: { Authorization: "Bearer worker-secret" },
      }),
      env,
    );
    expect(peers.status).toBe(200);
    expect(((await peers.json()) as { peers: unknown[] }).peers.length).toBe(1);

    const del = await worker.fetch(
      new Request("https://bob.example/api/peers", {
        method: "DELETE",
        headers: {
          Authorization: "Bearer worker-secret",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ feed: "https://alice.example/feed.stela" }),
      }),
      env,
    );
    expect(del.status).toBe(200);

    const wrongKEM = new VapelaInboxDO({} as DurableObjectState, {
      ...env,
      VAPELA_DM_KEYS: "ek0=x25519,offline=x25519",
      VAPELA_DM_KEM: "ml-kem-768",
    });
    const admit = (envelope: Envelope) => wrongKEM.fetch(new Request("https://inbox.internal/admit", {
      method: "POST",
      body: JSON.stringify(envelope),
    }));
    const offline = await makeRequest("offline");
    expect(await (await admit(offline)).json()).toEqual({ status: 202 });
    await expect(admit(await makeRequest())).rejects.toThrow(/must match VAPELA_DM_KEYS/);
    const offlinePop = await wrongKEM.fetch(new Request("https://inbox.internal/pop", { method: "POST" }));
    expect(await offlinePop.json()).toEqual({ envelope: offline });
  });
});
