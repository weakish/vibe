import { describe, expect, test } from 'bun:test';
import {
  approveDevice,
  createHttpEncryptedRelayClient,
  createWebSocketSignalingTransport,
  createYouTubeApiMetadataProvider,
  createYouTubeJsMetadataProvider,
  deriveVaultAuthToken,
  encryptOpEnvelope,
  exportEncryptedBackup,
  generateDeviceIdentity,
  generateVaultKey,
  HlcClock,
  materializeOpLog,
  restoreBackupAndMerge,
  syncWithDirectPeer,
  syncWithEncryptedRelay,
  syncWithSelfHostedServer,
  type OpEnvelope,
} from '@tracker/core';
import { createTrackerServer } from '../src/server.ts';

describe('Tracker Server — E2EE Public Relay, WS P2P Signaling & Self-Hosted Modes', () => {
  test('Public E2EE mode enforces per-vault auth, strips extra fields, stores only ciphertext, and delivers async', async () => {
    const srv = createTrackerServer({ mode: 'public_e2ee' });
    try {
      // Plaintext self-hosted endpoint is blocked in public_e2ee mode
      const blocked = await fetch(`${srv.url}/api/selfhosted/totals`);
      expect(blocked.status).toBe(403);

      const devA = generateDeviceIdentity('dev-A');
      const devB = generateDeviceIdentity('dev-B');
      const vault = approveDevice(
        generateVaultKey('vault-e2ee-1', devA),
        devB.deviceId,
        devB.signingPublicKeyHex,
      );
      const clockA = new HlcClock(devA.deviceId);

      const opA: OpEnvelope = {
        opId: 'op-secret-1',
        deviceId: devA.deviceId,
        hlc: clockA.tick(1000),
        payload: {
          type: 'add_evidence',
          evidence: {
            id: 'ev:secretVid01:takeout_history:watch_history:2026-11-10T10:00:00.000Z:',
            videoId: 'secretVid01',
            method: 'takeout_history',
            eventType: 'watch_history',
            dateKind: 'recorded_watch',
            timestamp: '2026-11-10T10:00:00.000Z',
            hasTimeZone: true,
            importedAt: '2026-11-10T10:05:00.000Z',
            importOrder: 1,
            importBatchId: 'b1',
            metadata: { title: 'Top Secret Spanish Podcast', durationSeconds: 1200, audioLanguage: 'es' },
          },
        },
      };

      // Unauthenticated request rejected with 401
      const unauth = await fetch(`${srv.url}/api/e2ee/envelopes/${encodeURIComponent(vault.vaultId)}`);
      expect(unauth.status).toBe(401);

      // Extra unexpected fields rejected with 400
      const envWithExtra = { ...encryptOpEnvelope(opA, vault, devA), leakedPlaintext: 'nope' };
      const badShape = await fetch(`${srv.url}/api/e2ee/envelopes/${encodeURIComponent(vault.vaultId)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deriveVaultAuthToken(vault)}`,
        },
        body: JSON.stringify({ envelopes: [envWithExtra] }),
      });
      expect(badShape.status).toBe(400);
      expect(srv.db.query('SELECT vault_id FROM vault_auth').all()).toEqual([]);

      // Authenticated push via shared relay client
      const relayClient = createHttpEncryptedRelayClient(srv.url, vault);
      const emptySync = await syncWithEncryptedRelay([], vault, devA, relayClient);
      expect(emptySync.status.lastError).toBeUndefined();
      expect(emptySync.status.lastSuccessAt).toBeDefined();
      expect(emptySync.mergedOps).toEqual([]);

      const resA = await syncWithEncryptedRelay([opA], vault, devA, relayClient);
      expect(resA.status.lastSuccessAt).toBeDefined();

      // Wrong vault token rejected with 403
      const wrongAuth = await fetch(`${srv.url}/api/e2ee/envelopes/${encodeURIComponent(vault.vaultId)}`, {
        headers: { Authorization: 'Bearer 00000000000000000000000000000000' },
      });
      expect(wrongAuth.status).toBe(403);

      // Inspect raw SQLite storage on server: ZERO plaintext video title or videoId!
      const rawRows = srv.db.query(`SELECT payload_json FROM encrypted_envelopes`).all() as Array<{
        payload_json: string;
      }>;
      expect(rawRows).toHaveLength(1);
      expect(rawRows[0]!.payload_json).not.toContain('Top Secret Spanish Podcast');
      expect(rawRows[0]!.payload_json).not.toContain('secretVid01');

      // Device B comes online later and pulls + decrypts
      const resB = await syncWithEncryptedRelay([], vault, devB, relayClient);
      expect(resB.receivedCount).toBe(1);
      const stateB = materializeOpLog(resB.mergedOps, devB.deviceId);
      expect(Object.keys(stateB.evidenceById)).toHaveLength(1);

      // Repeat sync on Device B after pulling A's op MUST succeed (does not try to re-sign A's op!)
      const resB2 = await syncWithEncryptedRelay(resB.mergedOps, resB.updatedVault, devB, relayClient);
      expect(resB2.status.lastError).toBeUndefined();
      expect(resB2.status.lastSuccessAt).toBeDefined();

      // Fresh device restores backup, rejoins original vault via relay, and notifies Device A!
      const devC = generateDeviceIdentity('dev-C-fresh');
      const clockC = new HlcClock(devC.deviceId);
      const backup = exportEncryptedBackup({ vault, ops: [opA] }, 'restore-secret', 1024);
      const restoredC = restoreBackupAndMerge([], null, devC, backup, 'restore-secret', clockC);
      const relayClientC = createHttpEncryptedRelayClient(srv.url, restoredC.vault);
      const syncC = await syncWithEncryptedRelay(restoredC.mergedOps, restoredC.vault, devC, relayClientC);
      expect(syncC.status.lastError).toBeUndefined();

      // Device A syncs again, accepts C via restoreCert, and sees restore/inherit notification
      const syncA2 = await syncWithEncryptedRelay([opA], vault, devA, relayClient);
      expect(syncA2.status.lastError).toBeUndefined();
      expect(syncA2.updatedVault.approvedDevices[devC.deviceId]).toBe(devC.signingPublicKeyHex);
      const stateA2 = materializeOpLog(syncA2.mergedOps, devA.deviceId);
      expect(stateA2.notifications.some((n) => n.kind === 'device_restore_inherit' && n.deviceId === 'dev-C-fresh')).toBe(true);
    } finally {
      srv.stop();
    }
  });

  test('Live WebSocket non-storing relay exchanges encrypted ops between two online peers', async () => {
    const srv = createTrackerServer({ mode: 'public_e2ee' });
    try {
      const devA = generateDeviceIdentity('ws-A');
      const devB = generateDeviceIdentity('ws-B');
      const vault = approveDevice(
        generateVaultKey('vault-ws-1', devA),
        devB.deviceId,
        devB.signingPublicKeyHex,
      );

      const opA: OpEnvelope = {
        opId: 'op-ws-1',
        deviceId: devA.deviceId,
        hlc: new HlcClock(devA.deviceId).tick(1000),
        payload: { type: 'set_video_language', videoId: 'wsVid000001', language: 'es' },
      };
      const opB: OpEnvelope = {
        opId: 'op-ws-2',
        deviceId: devB.deviceId,
        hlc: new HlcClock(devB.deviceId).tick(1000),
        payload: { type: 'set_video_duration', videoId: 'wsVid000001', durationSeconds: 600 },
      };
      const syncA = (ops: OpEnvelope[]) =>
        syncWithDirectPeer(ops, vault, devA, createWebSocketSignalingTransport(srv.url, vault, devA, { timeoutMs: 1000 }));
      const syncB = (ops: OpEnvelope[]) =>
        syncWithDirectPeer(ops, vault, devB, createWebSocketSignalingTransport(srv.url, vault, devB, { timeoutMs: 1000 }));

      const [resultA, resultB] = await Promise.all([syncA([opA]), syncB([opB])]);
      for (const result of [resultA, resultB]) {
        expect(result.status.lastError).toBeUndefined();
        expect(result.status.lastSuccessAt).toBeDefined();
        expect(result.status.pendingChanges).toBe(0);
        expect(result.mergedOps).toEqual([opA, opB]);
      }
      const emptyExchange = await Promise.all([syncA([]), syncB([])]);
      expect(emptyExchange.every((result) => result.status.lastSuccessAt)).toBe(true);

      const offline = await syncWithDirectPeer([opA], vault, devA,
        createWebSocketSignalingTransport(srv.url, vault, devA, { timeoutMs: 100 }));
      expect(offline.status.lastError).toContain('No peer confirmed');
      expect(offline.status.lastSuccessAt).toBeUndefined();
      expect(offline.status.pendingChanges).toBe(1);
      expect(offline.mergedOps).toEqual([opA]);

      const rows = srv.db.query(`SELECT COUNT(*) as cnt FROM encrypted_envelopes`).get() as { cnt: number };
      expect(rows.cnt).toBe(0);
    } finally {
      srv.stop();
    }
  });

  test('Self-hosted unencrypted mode runs shared @tracker/core totals on the server', async () => {
    const srv = createTrackerServer({ mode: 'self_hosted_unencrypted' });
    try {
      const clock = new HlcClock('self-dev-1');
      const op: OpEnvelope = {
        opId: 'op-sh-1',
        deviceId: 'self-dev-1',
        hlc: clock.tick(1000),
        payload: {
          type: 'add_evidence',
          evidence: {
            id: 'ev:shVid000001:public_playlist:playlist_addition:2026-11-11T12:00:00.000Z:PL1',
            videoId: 'shVid000001',
            method: 'public_playlist',
            eventType: 'playlist_addition',
            dateKind: 'assumed_completion_playlist',
            timestamp: '2026-11-11T12:00:00.000Z',
            hasTimeZone: true,
            importedAt: '2026-11-11T12:05:00.000Z',
            importOrder: 1,
            importBatchId: 'b1',
            sourceRef: 'PL1',
            metadata: { title: 'Thai Listening', durationSeconds: 1800, audioLanguage: 'th' },
          },
        },
      };

      const shClient = {
        async pushPlaintextOps(ops: OpEnvelope[]) {
          const res = await fetch(`${srv.url}/api/selfhosted/ops`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ops }),
          });
          return (await res.json()) as { accepted: number };
        },
        async pullPlaintextOps() {
          const res = await fetch(`${srv.url}/api/selfhosted/ops`);
          const data = (await res.json()) as { ops: OpEnvelope[] };
          return data.ops;
        },
      };

      await syncWithSelfHostedServer([op], shClient);
      const totalsRes = await fetch(`${srv.url}/api/selfhosted/totals`);
      const totals = (await totalsRes.json()) as { byLanguage: Record<string, { lifetimeMinutes: number }> };
      expect(totals.byLanguage['th']!.lifetimeMinutes).toBe(30);

      // Malformed percent-encoding and malformed JSON bodies return 400 rather than 500
      const badVaultRes = await fetch(`${srv.url}/api/e2ee/envelopes/%E0%A4%A`);
      expect(badVaultRes.status).toBe(400);
      const badSelfHostedRes = await fetch(`${srv.url}/api/selfhosted/ops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{bad-json',
      });
      expect(badSelfHostedRes.status).toBe(400);

      // Op missing payload must be rejected with 400 so /totals never crashes with 500
      const missingPayloadRes = await fetch(`${srv.url}/api/selfhosted/ops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: [{ opId: 'bad-1', hlc: '001:000:d', deviceId: 'd' }] }),
      });
      expect(missingPayloadRes.status).toBe(400);

      // Invalid keyVersion in E2EE envelope must be rejected with 400
      const badEnvRes = await fetch(`${srv.url}/api/e2ee/envelopes/vault-bad`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer 0123456789abcdef0123456789abcdef',
        },
        body: JSON.stringify({
          envelopes: [{
            version: 1,
            vaultId: 'vault-bad',
            keyVersion: 0,
            opId: 'op-1',
            deviceId: 'dev-1',
            hlc: '001:000:dev-1',
            nonceHex: 'aa',
            ciphertextHex: 'bb',
            signatureHex: 'cc',
          }],
        }),
      });
      expect(badEnvRes.status).toBe(400);
    } finally {
      srv.stop();
    }
  });

  test('Stateless metadata proxy supports YouTube Data API (server key) and YouTube.js', async () => {
    const noKeySrv = createTrackerServer({ mode: 'public_e2ee' });
    try {
      const unconfigured = await fetch(`${noKeySrv.url}/api/metadata/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'youtube_api', videoIds: ['proxyVid001'] }),
      });
      expect(unconfigured.status).toBe(503);

      const badProvider = await fetch(`${noKeySrv.url}/api/metadata/lookup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'piped', videoIds: ['proxyVid001'] }),
      });
      expect(badProvider.status).toBe(400);
    } finally {
      noKeySrv.stop();
    }

    const srv = createTrackerServer({
      mode: 'public_e2ee',
      youtubeApiKey: 'server-secret-api-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            items: [
              {
                id: 'proxyVid001',
                snippet: { title: 'Proxied API Video', defaultAudioLanguage: 'es' },
                contentDetails: { duration: 'PT10M' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      loadYouTubeJsClient: async () => ({
        async getBasicInfo(videoId) {
          return {
            basic_info: { title: `InnerTube ${videoId}`, duration: 480, is_live: false },
            playability_status: { status: 'OK' },
            streaming_data: { adaptive_formats: [{ language: 'ja', is_original: true }] },
          };
        },
      }),
    });

    try {
      const apiProvider = createYouTubeApiMetadataProvider({ mode: 'proxy', proxyUrl: srv.url });
      const apiRes = await apiProvider.fetchVideos(['proxyVid001']);
      expect(apiRes[0]!.metadata?.title).toBe('Proxied API Video');
      expect(apiRes[0]!.metadata?.durationSeconds).toBe(600);
      expect(apiRes[0]!.metadata?.audioLanguage).toBe('es');

      const ytJsProvider = createYouTubeJsMetadataProvider({ mode: 'proxy', proxyUrl: srv.url });
      const ytJsRes = await ytJsProvider.fetchVideos(['proxyVid002']);
      expect(ytJsRes[0]!.metadata?.title).toBe('InnerTube proxyVid002');
      expect(ytJsRes[0]!.metadata?.durationSeconds).toBe(480);
      expect(ytJsRes[0]!.metadata?.audioLanguage).toBe('ja');

      const ids = Array.from({ length: 101 }, (_, i) => `proxy${String(i).padStart(6, '0')}`);
      const bulk = await ytJsProvider.fetchVideos(ids);
      expect(bulk.map(({ videoId }) => videoId)).toEqual(ids);
      expect(bulk.at(-1)?.metadata?.title).toBe('InnerTube proxy000100');
    } finally {
      srv.stop();
    }
  });
});
