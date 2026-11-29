import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildVapidAuthHeader,
  createPushStore,
  encryptPushPayload,
  generateVapidKeys,
  pushStorePathForState,
  validateSubscription,
} from '../src/web-push.js';
import { Conversation } from '../src/conversation.js';
import { resolveWorkspaceFile } from '../src/media.js';
import { createServer } from '../src/server.js';

function makeTestSubscription(endpoint = 'https://fcm.googleapis.com/wp/test') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    subscription: {
      endpoint,
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: auth.toString('base64url'),
      },
    },
  };
}

function decryptAes128Gcm(body, ecdh, authSecret) {
  const salt = body.subarray(0, 16);
  const idLen = body.readUInt8(20);
  const asPublic = body.subarray(21, 21 + idLen);
  const ciphertextWithTag = body.subarray(21 + idLen);
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);

  const uaPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(decrypted[decrypted.length - 1], 0x02);
  return decrypted.subarray(0, decrypted.length - 1).toString('utf8');
}

test('VAPID JWT signs and verifies with the generated P-256 keypair', () => {
  const vapid = generateVapidKeys();
  const header = buildVapidAuthHeader('https://push.example.test/send/abc', vapid, { nowSec: 1700000000 });
  const match = /^vapid t=([^,]+), k=([^\s]+)$/.exec(header);
  assert.ok(match);
  assert.equal(match[2], vapid.publicKey);

  const [h, p, sig] = match[1].split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  assert.equal(claims.aud, 'https://push.example.test');
  assert.equal(claims.exp, 1700000000 + 12 * 60 * 60);
  assert.equal(Object.hasOwn(claims, 'sub'), false);

  const pubBytes = Buffer.from(vapid.publicKey, 'base64url');
  const pubKey = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubBytes.subarray(1, 33).toString('base64url'),
      y: pubBytes.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
  assert.equal(
    verify('sha256', Buffer.from(`${h}.${p}`), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')),
    true,
  );
});

test('encryptPushPayload produces valid RFC 8291 aes128gcm ciphertext', () => {
  const { ecdh, auth, subscription } = makeTestSubscription();
  const payload = JSON.stringify({ title: 'Alice mentioned you', body: 'Hey @Bob', url: '/' });
  const encrypted = encryptPushPayload(payload, subscription);
  assert.equal(decryptAes128Gcm(encrypted, ecdh, auth), payload);
  assert.throws(() => encryptPushPayload('a'.repeat(4080), subscription), /too large/);
});

test('validateSubscription accepts known push services and rejects unsupported endpoints and keys', () => {
  const { subscription } = makeTestSubscription('http://insecure.example/sub');
  assert.throws(() => validateSubscription(subscription), /HTTPS/);
  for (const endpoint of [
    'https://fcm.googleapis.com/wp/test',
    'https://updates.push.services.mozilla.com/wpush/v2/test',
    'https://web.push.apple.com/test',
    'https://example.notify.windows.com/test',
  ]) {
    assert.equal(validateSubscription({ ...subscription, endpoint }).endpoint, endpoint);
  }
  for (const endpoint of ['https://other.example/wp/test', 'https://fcm.googleapis.com:444/wp/test']) {
    assert.throws(() => validateSubscription({ ...subscription, endpoint }), /Unsupported/);
  }
  const malformedPublicKey = Buffer.alloc(65);
  malformedPublicKey[0] = 4;
  assert.throws(() => validateSubscription({
    ...makeTestSubscription().subscription,
    keys: { ...subscription.keys, p256dh: malformedPublicKey.toString('base64url') },
  }), /p256dh/);
});

test('push stores for sibling state files have separate keys and stay private', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const firstFile = pushStorePathForState(dir, path.join(dir, 'state-a.json'));
  const secondFile = pushStorePathForState(dir, path.join(dir, 'state-b.json'));
  const first = createPushStore(firstFile);
  const second = createPushStore(secondFile);
  const { subscription } = makeTestSubscription();

  await first.subscribe('owner', subscription);
  assert.notEqual(await first.getPublicKey(), await second.getPublicKey());
  assert.equal(await second.isSubscribed('owner', subscription.endpoint), false);
  assert.equal(resolveWorkspaceFile(dir, firstFile), null);
});

test('createPushStore persists subscriptions and prunes 410 Gone endpoints', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const storeFile = path.join(dir, 'push.json');
  const { subscription } = makeTestSubscription();

  const calls = [];
  const store = createPushStore(storeFile, {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: false, status: 410 };
    },
    logger: { error() {} },
  });

  const pubKey = await store.getPublicKey();
  assert.ok(pubKey.length > 0);
  await store.subscribe('owner', subscription);
  const reloaded = createPushStore(storeFile);
  assert.equal(await reloaded.getPublicKey(), pubKey);
  assert.equal(await reloaded.isSubscribed('owner', subscription.endpoint), true);
  await store.notifyPeople(['owner', 'owner'], { title: 'Test', body: 'Hello' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, 'error');

  // Second notify should not call fetch because the 410 subscription was pruned.
  await store.notifyPeople(['owner'], { title: 'Test', body: 'Again' });
  assert.equal(calls.length, 1);
});

test('a failed subscription write preserves the last saved state and can be retried', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const storeFile = path.join(dir, 'push.json');
  const { subscription } = makeTestSubscription();
  const store = createPushStore(storeFile);

  await store.getPublicKey();
  await fs.rename(storeFile, `${storeFile}.backup`);
  await fs.mkdir(storeFile);
  await assert.rejects(store.subscribe('owner', subscription));
  assert.equal(await store.isSubscribed('owner', subscription.endpoint), false);

  await fs.rmdir(storeFile);
  await fs.rename(`${storeFile}.backup`, storeFile);
  await store.subscribe('owner', subscription);
  assert.equal(await createPushStore(storeFile).isSubscribed('owner', subscription.endpoint), true);
});

test('a late Gone response preserves a renewed subscription and VAPID authorization is reused', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { subscription } = makeTestSubscription();
  let finishFirstDelivery;
  const firstDelivery = new Promise((resolve) => { finishFirstDelivery = resolve; });
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const headers = [];
  const store = createPushStore(path.join(dir, 'push.json'), {
    fetchImpl: async (_url, init) => {
      headers.push(init.headers.Authorization);
      if (headers.length === 1) {
        markStarted();
        return firstDelivery;
      }
      return { ok: true, status: 201 };
    },
  });
  await store.subscribe('owner', subscription);
  const delivery = store.notifyPeople(['owner'], { title: 'Old' });
  await started;
  await store.subscribe('owner', subscription);
  finishFirstDelivery({ ok: false, status: 410 });
  await delivery;
  await store.notifyPeople(['owner'], { title: 'New' });
  assert.equal(headers.length, 2);
  assert.equal(headers[0], headers[1]);
});

test('an endpoint moves to another account only with matching subscription keys', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = createPushStore(path.join(dir, 'push.json'));
  const { subscription } = makeTestSubscription();
  await store.subscribe('owner', subscription);
  await assert.rejects(store.subscribe('member', makeTestSubscription().subscription), /another account/);
  assert.equal(await store.isSubscribed('owner', subscription.endpoint), true);
  assert.equal(await store.isSubscribed('member', subscription.endpoint), false);
  await store.subscribe('member', subscription);
  assert.equal(await store.isSubscribed('owner', subscription.endpoint), false);
  assert.equal(await store.isSubscribed('member', subscription.endpoint), true);
});

test('server serves /sw.js, manages push subscriptions, and notifies on @mention', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'boffin-push-server-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'data', 'state.json');

  const conversation = new Conversation({
    model: 'composer-2.5',
    workdir: dir,
    agentBin: 'agent',
    force: true,
    stateFile,
    runAgent: ({ onEvent }) => ({
      done: (async () => {
        onEvent({
          type: 'assistant',
          timestamp_ms: 1,
          message: { content: [{ type: 'text', text: 'Done, please take a look.' }] },
        });
        onEvent({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Done, @Alice please take a look.' }] },
        });
        return { code: 0, signal: null };
      })(),
      cancel() {},
    }),
  });

  const delivered = [];
  const { ecdh, auth, subscription } = makeTestSubscription('https://web.push.apple.com/test');
  const server = createServer({
    conversation,
    username: 'Alice',
    password: 'password123',
    logger: { error() {}, log() {} },
    pushFetch: async (url, init) => {
      delivered.push({ url, authorization: init.headers.Authorization, body: Buffer.from(init.body) });
      return { ok: true, status: 201 };
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const authHeader = `Basic ${Buffer.from('Alice:password123').toString('base64')}`;
  const endpoint = { endpoint: subscription.endpoint };
  async function readPushStatus() {
    const response = await fetch(`${base}/api/push/status`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify(endpoint),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const swRes = await fetch(`${base}/sw.js`);
  assert.equal(swRes.status, 200);
  assert.match(swRes.headers.get('content-type') || '', /javascript/);

  const cfgRes = await fetch(`${base}/api/push/config`, { headers: { Authorization: authHeader } });
  assert.equal(cfgRes.status, 200);
  const { publicKey } = await cfgRes.json();
  assert.ok(typeof publicKey === 'string' && publicKey.length > 40);
  assert.deepEqual(await readPushStatus(), { enabled: false });

  const subscribeStatus = await new Promise((resolve, reject) => {
    const request = http.request(`${base}/api/push/subscribe`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        Host: 'boffin.example.org',
        Origin: 'https://boffin.example.org',
      },
    }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on('error', reject);
    request.end(JSON.stringify(subscription));
  });
  assert.equal(subscribeStatus, 200);
  assert.deepEqual(await readPushStatus(), { enabled: true });

  const msgRes = await fetch(`${base}/api/messages`, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Please ping me when done' }),
  });
  assert.equal(msgRes.status, 200);
  await msgRes.text();

  // Give the fire-and-forget notification microtask a tick to finish.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(delivered.length, 1);
  const [, claims] = delivered[0].authorization.split('.');
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).sub, 'https://boffin.example.org');
  const decrypted = JSON.parse(decryptAes128Gcm(delivered[0].body, ecdh, auth));
  assert.equal(decrypted.title, 'Boffin mentioned you');
  assert.match(decrypted.body, /@Alice/);

  const unsubRes = await fetch(`${base}/api/push/subscribe`, {
    method: 'DELETE',
    headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
    body: JSON.stringify(endpoint),
  });
  assert.equal(unsubRes.status, 200);
  assert.deepEqual(await readPushStatus(), { enabled: false });
});
