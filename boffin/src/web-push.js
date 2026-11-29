import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  ECDH,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const STORE_VERSION = 1;
const VAPID_TTL_SECONDS = 12 * 60 * 60;
const VAPID_REUSE_SECONDS = VAPID_TTL_SECONDS / 2;
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const RECORD_SIZE = 4096;
const MAX_SUBSCRIPTIONS_PER_PERSON = 10;
const MAX_ENDPOINT_CHARS = 2048;
const PUSH_TIMEOUT_MS = 10_000;

export class PushError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'PushError';
    this.status = status;
  }
}

export function pushStorePathForState(workdir, stateFile) {
  const stateId = createHash('sha256').update(path.relative(workdir, stateFile)).digest('hex');
  return path.join(workdir, '.boffin', 'push', `${stateId}.json`);
}

export function generateVapidKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x, 'base64url');
  const y = Buffer.from(jwk.y, 'base64url');
  const d = Buffer.from(jwk.d, 'base64url');
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y]);
  return {
    publicKey: uncompressed.toString('base64url'),
    privateKey: d.toString('base64url'),
  };
}

export function validateSubscription(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new PushError('Invalid push subscription.');
  }
  const endpoint = parsePushEndpoint(raw.endpoint);
  const p256dh = typeof raw.keys?.p256dh === 'string' ? raw.keys.p256dh.trim() : '';
  const auth = typeof raw.keys?.auth === 'string' ? raw.keys.auth.trim() : '';
  const p256dhBytes = decodeBase64Url(p256dh);
  const authBytes = decodeBase64Url(auth);
  if (!p256dhBytes || p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
    throw new PushError('Invalid push subscription p256dh key.');
  }
  try {
    ECDH.convertKey(p256dhBytes, 'prime256v1');
  } catch {
    throw new PushError('Invalid push subscription p256dh key.');
  }
  if (!authBytes || authBytes.length !== 16) {
    throw new PushError('Invalid push subscription auth secret.');
  }
  return {
    endpoint: endpoint.href,
    keys: {
      p256dh: p256dhBytes.toString('base64url'),
      auth: authBytes.toString('base64url'),
    },
  };
}

function parsePushEndpoint(value) {
  const endpoint = typeof value === 'string' ? value.trim() : '';
  if (!endpoint || endpoint.length > MAX_ENDPOINT_CHARS) {
    throw new PushError('Invalid push subscription endpoint.');
  }
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new PushError('Invalid push subscription endpoint.');
  }
  if (parsed.protocol !== 'https:') {
    throw new PushError('Push subscription endpoint must use HTTPS.');
  }
  const { hostname, pathname } = parsed;
  const supported =
    (hostname === 'fcm.googleapis.com' && (pathname.startsWith('/wp/') || pathname.startsWith('/fcm/send/'))) ||
    (hostname === 'updates.push.services.mozilla.com' && pathname.startsWith('/wpush/')) ||
    hostname.endsWith('.push.apple.com') ||
    hostname.endsWith('.notify.windows.com');
  if (!supported || parsed.port || parsed.username || parsed.password || parsed.hash) {
    throw new PushError('Unsupported push subscription endpoint.');
  }
  return parsed;
}

function decodeBase64Url(value) {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  return Buffer.from(value, 'base64url');
}

function vapidPrivateKeyObject(vapid) {
  const pub = Buffer.from(vapid.publicKey, 'base64url');
  const x = pub.subarray(1, 33).toString('base64url');
  const y = pub.subarray(33, 65).toString('base64url');
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: vapid.privateKey,
    },
    format: 'jwk',
  });
}

export function buildVapidAuthHeader(endpoint, vapid, { subject, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  const audience = new URL(endpoint).origin;
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      aud: audience,
      exp: nowSec + VAPID_TTL_SECONDS,
      sub: subject,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(signingInput), {
    key: vapidPrivateKeyObject(vapid),
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `vapid t=${signingInput}.${signature}, k=${vapid.publicKey}`;
}

// Encrypts a UTF-8 push payload per RFC 8291 (aes128gcm).
export function encryptPushPayload(payload, subscription, { salt = randomBytes(16), ecdh = null } = {}) {
  const uaPublic = Buffer.from(subscription.keys.p256dh, 'base64url');
  const authSecret = Buffer.from(subscription.keys.auth, 'base64url');
  const localEcdh = ecdh ?? createECDH('prime256v1');
  if (!ecdh) {
    localEcdh.generateKeys();
  }
  const asPublic = localEcdh.getPublicKey();
  const ecdhSecret = localEcdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const plaintext = Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([0x02])]);
  if (plaintext.length + 16 > RECORD_SIZE) {
    throw new PushError('Push payload is too large.');
  }
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(16 + 4 + 1 + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);

  return Buffer.concat([header, encrypted]);
}

async function sendWebPush(subscription, payload, authorize, fetchImpl) {
  const endpoint = parsePushEndpoint(subscription.endpoint);
  const body = encryptPushPayload(JSON.stringify(payload), subscription);
  const authorization = authorize(endpoint, subscription.subject);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(endpoint.href, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(PUSH_TTL_SECONDS),
      },
      body,
      signal: controller.signal,
    });
    await response.body?.cancel();
    return {
      ok: response.ok,
      status: response.status,
      gone: response.status === 404 || response.status === 410,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createPushStore(filePath, { fetchImpl = fetch, logger = console } = {}) {
  let state = null;
  let loadPromise = null;
  let writeChain = Promise.resolve();
  const authorizationCache = new Map();

  async function ensureLoaded() {
    if (state) {
      return state;
    }
    if (!loadPromise) {
      loadPromise = loadStore().then((loaded) => (state = loaded)).finally(() => {
        loadPromise = null;
      });
    }
    return loadPromise;
  }

  async function loadStore() {
    let raw;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        const fresh = { version: STORE_VERSION, vapid: generateVapidKeys(), subscriptions: {} };
        await writeAtomic(fresh);
        return fresh;
      }
      throw error;
    }
    const parsed = JSON.parse(raw);
    if (
      parsed?.version !== STORE_VERSION ||
      typeof parsed.vapid?.publicKey !== 'string' ||
      typeof parsed.vapid?.privateKey !== 'string' ||
      !parsed.subscriptions ||
      typeof parsed.subscriptions !== 'object' ||
      Array.isArray(parsed.subscriptions)
    ) {
      throw new Error('Invalid push subscription store.');
    }
    return parsed;
  }

  async function writeAtomic(snapshot) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      await fs.rename(tmp, filePath);
    } catch (error) {
      await fs.rm(tmp, { force: true });
      throw error;
    }
  }

  function updateSubscriptions(change) {
    const write = writeChain.then(async () => {
      const current = await ensureLoaded();
      const subscriptions = { ...current.subscriptions };
      if (change(subscriptions)) {
        const next = { ...current, subscriptions };
        await writeAtomic(next);
        state = next;
      }
    });
    writeChain = write.catch(() => {});
    return write;
  }

  function authorize(endpoint, subject) {
    const nowSec = Math.floor(Date.now() / 1000);
    const key = JSON.stringify([endpoint.origin, subject]);
    const cached = authorizationCache.get(key);
    if (cached && cached.refreshAt > nowSec) {
      return cached.header;
    }
    const header = buildVapidAuthHeader(endpoint, state.vapid, { subject, nowSec });
    if (authorizationCache.size >= 256) {
      authorizationCache.delete(authorizationCache.keys().next().value);
    }
    authorizationCache.set(key, { header, refreshAt: nowSec + VAPID_REUSE_SECONDS });
    return header;
  }

  return {
    async getPublicKey() {
      const current = await ensureLoaded();
      return current.vapid.publicKey;
    },

    async isSubscribed(personId, endpoint) {
      const current = await ensureLoaded();
      return subscriptionsFor(current.subscriptions, personId).some((item) => item.endpoint === endpoint);
    },

    async subscribe(personId, rawSubscription, subject) {
      const subscription = { ...validateSubscription(rawSubscription), subject };
      await updateSubscriptions((subscriptions) => {
        for (const id of Object.keys(subscriptions)) {
          if (id === personId) {
            continue;
          }
          const match = subscriptionsFor(subscriptions, id).find((item) => item.endpoint === subscription.endpoint);
          if (match) {
            if (match.keys.auth !== subscription.keys.auth || match.keys.p256dh !== subscription.keys.p256dh) {
              throw new PushError('Push subscription belongs to another account.', 409);
            }
            removeSubscription(subscriptions, id, (item) => item.endpoint === subscription.endpoint);
          }
        }
        const others = subscriptionsFor(subscriptions, personId).filter((item) => item.endpoint !== subscription.endpoint);
        subscriptions[personId] = [...others, subscription].slice(-MAX_SUBSCRIPTIONS_PER_PERSON);
        return true;
      });
    },

    async unsubscribe(personId, endpoint) {
      if (typeof endpoint !== 'string' || !endpoint.trim()) {
        throw new PushError('Invalid push subscription endpoint.');
      }
      await updateSubscriptions((subscriptions) => removeSubscription(subscriptions, personId, (item) => item.endpoint === endpoint.trim()));
    },

    async notifyPeople(personIds, payload) {
      if (!Array.isArray(personIds) || personIds.length === 0) {
        return;
      }
      const current = await ensureLoaded();
      const stale = [];
      const tasks = [];
      for (const personId of new Set(personIds)) {
        for (const subscription of subscriptionsFor(current.subscriptions, personId)) {
          tasks.push(
            sendWebPush(subscription, payload, authorize, fetchImpl)
              .then((result) => {
                if (result.gone) {
                  stale.push({ personId, subscription });
                } else if (!result.ok) {
                  logger.error(`[boffin] push delivery failed (${result.status})`);
                }
              })
              .catch((error) => {
                logger.error(`[boffin] push delivery error: ${error.message}`);
              }),
          );
        }
      }
      await Promise.all(tasks);
      if (stale.length > 0) {
        await updateSubscriptions((subscriptions) => {
          let changed = false;
          for (const { personId, subscription } of stale) {
            if (removeSubscription(subscriptions, personId, (item) => item === subscription)) {
              changed = true;
            }
          }
          return changed;
        });
      }
    },
  };
}

function subscriptionsFor(subscriptions, personId) {
  const list = subscriptions[personId];
  return Array.isArray(list) ? list : [];
}

function removeSubscription(subscriptions, personId, matches) {
  const list = subscriptionsFor(subscriptions, personId);
  const remaining = list.filter((item) => !matches(item));
  if (remaining.length === list.length) {
    return false;
  }
  if (remaining.length === 0) {
    delete subscriptions[personId];
  } else {
    subscriptions[personId] = remaining;
  }
  return true;
}
