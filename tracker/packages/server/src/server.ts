import { Database } from 'bun:sqlite';
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  computeTotals,
  createYouTubeApiMetadataProvider,
  createYouTubeJsMetadataProvider,
  materializeOpLog,
  METADATA_PROXY_BATCH_SIZE,
  projectLibrary,
  type EncryptedOpEnvelope,
  type MetadataFetch,
  type OpEnvelope,
  type YouTubeJsClientLoader,
} from '@tracker/core';

export type ServerMode = 'public_e2ee' | 'self_hosted_unencrypted';

export interface TrackerServerOptions {
  port?: number;
  mode: ServerMode;
  dbPath?: string; // ':memory:' or file path
  youtubeApiKey?: string;
  fetchImpl?: MetadataFetch;
  loadYouTubeJsClient?: YouTubeJsClientLoader;
}

interface SignalSocketData {
  vaultId: string;
  deviceId: string;
}

const ALLOWED_ENVELOPE_KEYS = new Set([
  'version',
  'vaultId',
  'keyVersion',
  'opId',
  'deviceId',
  'hlc',
  'nonceHex',
  'ciphertextHex',
  'signatureHex',
  'restoreCert',
]);

const ALLOWED_RESTORE_CERT_KEYS = new Set([
  'version',
  'vaultId',
  'newDeviceId',
  'newDeviceSigningPublicKeyHex',
  'inheritedAt',
  'recoverySignatureHex',
]);

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function tokensEqual(aHex: string, bHex: string): boolean {
  const bufA = Buffer.from(aHex, 'hex');
  const bufB = Buffer.from(bHex, 'hex');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function decodeVaultId(raw: string): string | null {
  if (!raw) return null;
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.trim() ? decoded : null;
  } catch {
    return null;
  }
}

async function parseJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function validateAndSanitizeEnvelope(raw: unknown, expectedVaultId: string): EncryptedOpEnvelope | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(key)) return null;
  }
  if (
    obj.version !== 1 ||
    obj.vaultId !== expectedVaultId ||
    typeof obj.keyVersion !== 'number' ||
    !Number.isInteger(obj.keyVersion) ||
    obj.keyVersion < 1 ||
    typeof obj.opId !== 'string' ||
    typeof obj.deviceId !== 'string' ||
    typeof obj.hlc !== 'string' ||
    typeof obj.nonceHex !== 'string' ||
    typeof obj.ciphertextHex !== 'string' ||
    typeof obj.signatureHex !== 'string' ||
    !obj.opId ||
    !obj.deviceId ||
    !obj.hlc ||
    !obj.nonceHex ||
    !obj.ciphertextHex ||
    !obj.signatureHex
  ) {
    return null;
  }
  const env: EncryptedOpEnvelope = {
    version: 1,
    vaultId: obj.vaultId,
    keyVersion: obj.keyVersion,
    opId: obj.opId,
    deviceId: obj.deviceId,
    hlc: obj.hlc,
    nonceHex: obj.nonceHex,
    ciphertextHex: obj.ciphertextHex,
    signatureHex: obj.signatureHex,
  };
  if (obj.restoreCert !== undefined) {
    if (!obj.restoreCert || typeof obj.restoreCert !== 'object' || Array.isArray(obj.restoreCert)) {
      return null;
    }
    const cert = obj.restoreCert as Record<string, unknown>;
    for (const k of Object.keys(cert)) {
      if (!ALLOWED_RESTORE_CERT_KEYS.has(k)) return null;
    }
    if (
      cert.version !== 1 ||
      cert.vaultId !== expectedVaultId ||
      typeof cert.newDeviceId !== 'string' ||
      typeof cert.newDeviceSigningPublicKeyHex !== 'string' ||
      typeof cert.inheritedAt !== 'string' ||
      typeof cert.recoverySignatureHex !== 'string' ||
      !cert.newDeviceId ||
      !cert.newDeviceSigningPublicKeyHex ||
      !cert.inheritedAt ||
      !cert.recoverySignatureHex
    ) {
      return null;
    }
    env.restoreCert = {
      version: 1,
      vaultId: cert.vaultId,
      newDeviceId: cert.newDeviceId,
      newDeviceSigningPublicKeyHex: cert.newDeviceSigningPublicKeyHex,
      inheritedAt: cert.inheritedAt,
      recoverySignatureHex: cert.recoverySignatureHex,
    };
  }
  return env;
}

export function createTrackerServer(options: TrackerServerOptions) {
  const db = new Database(options.dbPath ?? ':memory:');
  db.run(`
    CREATE TABLE IF NOT EXISTS vault_auth (
      vault_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS encrypted_envelopes (
      vault_id TEXT NOT NULL,
      op_id TEXT NOT NULL,
      hlc TEXT NOT NULL,
      device_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      received_at TEXT NOT NULL,
      PRIMARY KEY (vault_id, op_id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS selfhosted_ops (
      op_id TEXT PRIMARY KEY,
      hlc TEXT NOT NULL,
      device_id TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
  };

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });

  const authorizeVault = (vaultId: string, req: Request, allowRegister: boolean): { ok: boolean; status: number } => {
    const authHeader = req.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token || token.length < 16) {
      return { ok: false, status: 401 };
    }
    const providedHash = hashToken(token);
    const existing = db
      .query(`SELECT token_hash FROM vault_auth WHERE vault_id = ?`)
      .get(vaultId) as { token_hash: string } | null;

    if (!existing) {
      if (!allowRegister) return { ok: false, status: 401 };
      db.prepare(`INSERT INTO vault_auth (vault_id, token_hash, created_at) VALUES (?, ?, ?)`).run(
        vaultId,
        providedHash,
        new Date().toISOString(),
      );
      return { ok: true, status: 200 };
    }

    if (!tokensEqual(existing.token_hash, providedHash)) {
      return { ok: false, status: 403 };
    }
    return { ok: true, status: 200 };
  };

  // Active non-storing signaling peers by vaultId
  const rooms = new Map<string, Set<Bun.ServerWebSocket<SignalSocketData>>>();

  const server = Bun.serve<SignalSocketData>({
    port: options.port ?? 0,
    async fetch(req, srv) {
      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: corsHeaders });
      }
      const url = new URL(req.url);

      // WebSocket non-storing signaling/relay for direct P2P pairing & sync
      if (url.pathname.startsWith('/ws/signal/')) {
        const vaultId = decodeVaultId(url.pathname.slice('/ws/signal/'.length));
        if (!vaultId) {
          return json({ error: 'Invalid or empty vaultId' }, 400);
        }
        const deviceId = url.searchParams.get('deviceId') ?? 'unknown';
        if (srv.upgrade(req, { data: { vaultId, deviceId } })) {
          return undefined;
        }
        return json({ error: 'WebSocket upgrade failed' }, 400);
      }

      if (url.pathname === '/health') {
        return json({
          ok: true,
          mode: options.mode,
          e2eeRequired: options.mode === 'public_e2ee',
          metadataProxy: {
            youtubeApi: Boolean(options.youtubeApiKey?.trim()),
            youtubeJs: true,
          },
        });
      }

      if (url.pathname === '/api/metadata/lookup' && req.method === 'POST') {
        const body = await parseJsonObject(req);
        if (!body) {
          return json({ error: 'Request body must be a JSON object.' }, 400);
        }
        const providerKind = body.provider;
        if (providerKind !== 'youtube_api' && providerKind !== 'youtube_js') {
          return json({ error: 'provider must be "youtube_api" or "youtube_js".' }, 400);
        }
        if (
          !Array.isArray(body.videoIds) ||
          body.videoIds.length === 0 ||
          body.videoIds.length > METADATA_PROXY_BATCH_SIZE ||
          !body.videoIds.every((id) => typeof id === 'string' && id.trim().length > 0)
        ) {
          return json({ error: `videoIds must be a non-empty array of up to ${METADATA_PROXY_BATCH_SIZE} strings.` }, 400);
        }
        const videoIds = body.videoIds as string[];

        if (providerKind === 'youtube_api' && !options.youtubeApiKey?.trim()) {
          return json(
            { error: 'Server YouTube Data API key is not configured (set YOUTUBE_API_KEY).' },
            503,
          );
        }

        const provider =
          providerKind === 'youtube_api'
            ? createYouTubeApiMetadataProvider({ mode: 'api_key', apiKey: options.youtubeApiKey })
            : createYouTubeJsMetadataProvider(
                { mode: 'direct' },
                { loadClient: options.loadYouTubeJsClient },
              );

        try {
          const results = await provider.fetchVideos(videoIds, { fetchImpl: options.fetchImpl });
          return json({ provider: providerKind, results });
        } catch (err) {
          return json({ error: (err as Error).message }, 502);
        }
      }

      // Ciphertext-only storing relay (per-vault Bearer auth + strict envelope schema)
      if (url.pathname.startsWith('/api/e2ee/envelopes/')) {
        const vaultId = decodeVaultId(url.pathname.slice('/api/e2ee/envelopes/'.length));
        if (!vaultId) {
          return json({ error: 'Invalid or empty vaultId' }, 400);
        }
        if (req.method === 'POST') {
          const body = await parseJsonObject(req);
          if (!body || !Array.isArray(body.envelopes)) {
            return json({ error: 'Request body must be a JSON object with an envelopes array' }, 400);
          }
          const sanitized: EncryptedOpEnvelope[] = [];
          for (const rawEnv of body.envelopes) {
            const clean = validateAndSanitizeEnvelope(rawEnv, vaultId);
            if (!clean) {
              return json({ error: 'Invalid or non-conforming ciphertext envelope' }, 400);
            }
            sanitized.push(clean);
          }

          const auth = authorizeVault(vaultId, req, true);
          if (!auth.ok) {
            return json({ error: 'Vault authorization required or invalid token' }, auth.status);
          }
          const stmt = db.prepare(
            `INSERT OR IGNORE INTO encrypted_envelopes (vault_id, op_id, hlc, device_id, payload_json, received_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          );
          const now = new Date().toISOString();
          let accepted = 0;
          for (const env of sanitized) {
            const res = stmt.run(vaultId, env.opId, env.hlc, env.deviceId, JSON.stringify(env), now);
            accepted += res.changes;
          }
          return json({ accepted });
        }
        if (req.method === 'GET') {
          const auth = authorizeVault(vaultId, req, false);
          if (!auth.ok) {
            return json({ error: 'Vault authorization required or invalid token' }, auth.status);
          }
          const sinceHlc = url.searchParams.get('sinceHlc');
          const rows = sinceHlc
            ? (db
                .query(
                  `SELECT payload_json FROM encrypted_envelopes WHERE vault_id = ? AND hlc > ? ORDER BY hlc ASC`,
                )
                .all(vaultId, sinceHlc) as Array<{ payload_json: string }>)
            : (db
                .query(
                  `SELECT payload_json FROM encrypted_envelopes WHERE vault_id = ? ORDER BY hlc ASC`,
                )
                .all(vaultId) as Array<{ payload_json: string }>);
          return json({ envelopes: rows.map((r) => JSON.parse(r.payload_json)) });
        }
      }

      // Optional unencrypted single-user self-hosted mode (runs shared @tracker/core on server)
      if (url.pathname.startsWith('/api/selfhosted/')) {
        if (options.mode !== 'self_hosted_unencrypted') {
          return json(
            { error: 'Plaintext self-hosted endpoints are disabled in public_e2ee mode.' },
            403,
          );
        }

        if (url.pathname === '/api/selfhosted/ops' && req.method === 'POST') {
          const body = await parseJsonObject(req);
          if (!body || !Array.isArray(body.ops)) {
            return json({ error: 'Request body must be a JSON object with an ops array' }, 400);
          }
          const ops: OpEnvelope[] = [];
          for (const rawOp of body.ops) {
            if (
              !rawOp ||
              typeof rawOp !== 'object' ||
              Array.isArray(rawOp) ||
              typeof (rawOp as OpEnvelope).opId !== 'string' ||
              typeof (rawOp as OpEnvelope).hlc !== 'string' ||
              typeof (rawOp as OpEnvelope).deviceId !== 'string' ||
              !(rawOp as OpEnvelope).opId ||
              !(rawOp as OpEnvelope).hlc ||
              !(rawOp as OpEnvelope).deviceId ||
              !(rawOp as OpEnvelope).payload ||
              typeof (rawOp as OpEnvelope).payload !== 'object' ||
              Array.isArray((rawOp as OpEnvelope).payload) ||
              typeof (rawOp as OpEnvelope).payload.type !== 'string' ||
              !(rawOp as OpEnvelope).payload.type
            ) {
              return json({ error: 'Invalid op envelope in ops array' }, 400);
            }
            ops.push(rawOp as OpEnvelope);
          }
          const stmt = db.prepare(
            `INSERT OR IGNORE INTO selfhosted_ops (op_id, hlc, device_id, payload_json) VALUES (?, ?, ?, ?)`,
          );
          let accepted = 0;
          for (const op of ops) {
            const res = stmt.run(op.opId, op.hlc, op.deviceId, JSON.stringify(op));
            accepted += res.changes;
          }
          return json({ accepted });
        }

        if (url.pathname === '/api/selfhosted/ops' && req.method === 'GET') {
          const rows = db
            .query(`SELECT payload_json FROM selfhosted_ops ORDER BY hlc ASC`)
            .all() as Array<{ payload_json: string }>;
          return json({ ops: rows.map((r) => JSON.parse(r.payload_json)) });
        }

        if (url.pathname === '/api/selfhosted/totals' && req.method === 'GET') {
          const rows = db
            .query(`SELECT payload_json FROM selfhosted_ops ORDER BY hlc ASC`)
            .all() as Array<{ payload_json: string }>;
          const ops = rows.map((r) => JSON.parse(r.payload_json) as OpEnvelope);
          const state = materializeOpLog(ops, 'self-hosted-server');
          return json(computeTotals(state));
        }

        if (url.pathname === '/api/selfhosted/library' && req.method === 'GET') {
          const rows = db
            .query(`SELECT payload_json FROM selfhosted_ops ORDER BY hlc ASC`)
            .all() as Array<{ payload_json: string }>;
          const ops = rows.map((r) => JSON.parse(r.payload_json) as OpEnvelope);
          const state = materializeOpLog(ops, 'self-hosted-server');
          return json({ items: projectLibrary(state) });
        }
      }

      return json({ error: 'Not found' }, 404);
    },
    websocket: {
      open(ws) {
        const { vaultId } = ws.data;
        const set = rooms.get(vaultId) ?? new Set();
        set.add(ws);
        rooms.set(vaultId, set);
      },
      message(ws, message) {
        // Non-storing relay: forward only to other currently online peers in the same vault room.
        const peers = rooms.get(ws.data.vaultId);
        if (!peers) return;
        for (const peer of peers) {
          if (peer !== ws) {
            peer.send(message);
          }
        }
      },
      close(ws) {
        const peers = rooms.get(ws.data.vaultId);
        if (peers) {
          peers.delete(ws);
          if (peers.size === 0) rooms.delete(ws.data.vaultId);
        }
      },
    },
  });

  return {
    server,
    db,
    url: `http://127.0.0.1:${server.port}`,
    wsUrl: `ws://127.0.0.1:${server.port}`,
    stop() {
      server.stop(true);
      db.close();
    },
  };
}
