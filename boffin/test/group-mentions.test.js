import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Conversation } from '../src/conversation.js';
import { createServer } from '../src/server.js';
import { createPushStore, pushStorePathForState } from '../src/web-push.js';
import { findMentionedPeople, mentionSuggestions } from '../shared/mentions.js';

test('completion finds active names at the cursor, including names with spaces', () => {
  const people = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob Smith' }, { id: 'c', name: 'Bobby' }];
  assert.deepEqual(mentionSuggestions('Hi @bo', 6, people, 'a').matches, people.slice(1));
  assert.deepEqual(mentionSuggestions('@bob s', 6, people, 'a').matches, [people[1]]);
  assert.equal(mentionSuggestions('mail@bob', 8, people, 'a'), null);
  assert.equal(mentionSuggestions('𐐀@bob', 6, people, 'a'), null);
  assert.equal(mentionSuggestions('@alice', 6, people, 'a'), null);
  assert.equal(mentionSuggestions('@bob\n', 5, people, 'a'), null);
  assert.equal(mentionSuggestions('@bob', 0, people, 'a'), null);
  assert.equal(mentionSuggestions('@bob', 99, people, 'a'), null);
  assert.equal(mentionSuggestions('@bob', 4, null, 'a'), null);
});

test('completion and delivery agree on Unicode case folds and names containing @', () => {
  const people = [{ id: 'a', name: 'ΟΣ' }, { id: 'b', name: 'Éva-@Lee' }];
  assert.deepEqual(mentionSuggestions('@οσ', 3, people).matches, [people[0]]);
  assert.deepEqual(findMentionedPeople('@οσ', people), [people[0]]);
  const draft = 'Hi @E\u0301va-@L';
  assert.deepEqual(mentionSuggestions(draft, draft.length, people), {
    at: 3, cursor: draft.length, end: draft.length, matches: [people[1]],
  });
  assert.deepEqual(findMentionedPeople('@E\u0301va-@Lee', people), [people[1]]);
});

test('completion replaces the existing name around the caret', () => {
  const people = [{ id: 'b', name: 'Bob' }, { id: 's', name: 'Bob Smith' }];
  assert.equal(mentionSuggestions('Hi @Bob Smith!', 6, people).end, 13);
  assert.equal(mentionSuggestions('Hi @Bob Smit!', 9, people).end, 12);
  assert.equal(mentionSuggestions('Hi @Bob, how are you?', 6, people).end, 7);
});

test('completion omits names that delivery cannot disambiguate', () => {
  const people = [{ id: 'a', name: 'Éva' }, { id: 'b', name: 'E\u0301va' }];
  assert.equal(mentionSuggestions('@', 1, people, 'a'), null);
  assert.deepEqual(findMentionedPeople('@Éva', people), []);
});

test('a member message skips the agent and notifies only after saving', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-group-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, 'state.json');
  let runs = 0;
  const conversation = new Conversation({
    model: 'composer-2.5', workdir: dir, agentBin: 'agent', force: true, stateFile,
    runAgent: () => { runs += 1; return { done: Promise.resolve({ code: 0, signal: null }), cancel() {} }; },
    logger: { error() {} },
  });
  conversation.members.push('bob');
  conversation.identities.push({ id: 'bob', name: 'Bob Smith' });
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const store = createPushStore(pushStorePathForState(dir, stateFile));
  await store.subscribe('bob', { endpoint: 'https://web.push.apple.com/test', keys: {
    p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url'),
  } });
  let notify;
  let notifications = 0;
  let savedAtNotification;
  const notification = new Promise((resolve) => { notify = resolve; });
  const server = createServer({ conversation, username: 'Alice', password: 'password123',
    logger: { error() {} }, pushFetch: async () => {
      notifications += 1;
      savedAtNotification = JSON.parse(fs.readFileSync(stateFile)).items.at(-1);
      notify();
      return { ok: true, status: 201 };
    } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function send(text, { attachments, status = 200 } = {}) {
    const response = await fetch(`${base}/api/messages`, { method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from('Alice:password123').toString('base64')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, attachments }) });
    assert.equal(response.status, status);
    const body = await response.text();
    return status === 200 ? body.trim().split('\n').map(JSON.parse) : JSON.parse(body);
  }
  const ops = await send('Hi @Bob Smith!', {
    attachments: [{ name: 'notes.txt', data: Buffer.from('Hi Bob').toString('base64') }],
  });
  await notification;
  assert.equal(runs, 0);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].item.text, 'Hi @Bob Smith!');
  assert.deepEqual(savedAtNotification, ops[0].item);
  assert.equal(conversation.readMedia(savedAtNotification.attachments[0].id).bytes.toString(), 'Hi Bob');
  await send('@Alice and @unknown');
  assert.equal(runs, 1);
  // Block the next atomic write while preserving the last successful save.
  fs.mkdirSync(stateFile + '.tmp');
  await send('Unsaved message to @Bob Smith', { status: 500 });
  assert.equal(conversation.items.some(({ text }) => text === 'Unsaved message to @Bob Smith'), false);
  assert.equal(notifications, 1);
  assert.equal(runs, 1);
  fs.rmdirSync(stateFile + '.tmp');
  conversation.members = [];
  await send('@Bob Smith');
  assert.equal(runs, 2);
  assert.equal(JSON.parse(fs.readFileSync(stateFile)).items.some(({ text }) => text === 'Unsaved message to @Bob Smith'), false);
});
