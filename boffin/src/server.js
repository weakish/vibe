import http from 'node:http';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildConversationEpub,
  buildPrintHtmlDocument,
  conversationEpubFilename,
  conversationLogFilename,
  conversationMarkdownFilename,
  conversationPrintFilename,
  formatConversationLog,
  formatConversationLogMarkdown,
} from '../shared/export.js';
import { MAX_SPEC_CHARS, DEFAULT_SPEC } from '../shared/default-spec.js';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '../shared/limits.js';
import { findMentionedPeople } from '../shared/mentions.js';
import { AttachmentError, parseAttachments } from './attachments.js';
import { listConversationFiles, listWorkdirFiles, readStashFile, readWorkdirFileForOwner } from './file-view.js';
import { buildConversationOverview, overviewPathForState, readOverviewStory } from './overview.js';
import { PushError, createPushStore, pushStorePathForState } from './web-push.js';
import { GROK, PI } from './backends.js';
import { ConfigError, DEFAULT_BUN_BIN, DEFAULT_REPO_BRANCH } from './config.js';
import { BusyError, ChoiceError, MembershipError, checkedPasskeyLabel } from './conversation.js';
import { GROK_USAGE_REFRESH_FAILED, createGrokUsage } from './grok-usage.js';
import {
  UPDATE_IN_PROGRESS,
  UpdateError,
  inspectRepoUpdate,
  pullRepoUpdate,
} from './repo-update.js';
import {
  MAX_SHOPPING_ITEMS,
  MAX_SHOPPING_NAME,
  MAX_SHOPPING_NOTE,
  MAX_SHOPPING_WHO,
  parseShoppingList,
  readShoppingList,
  shoppingListPathForState,
  writeShoppingList,
} from './shopping-list.js';
import { readSavedSpec, specPathForState, writeSavedSpec } from './spec-store.js';
import {
  PASSKEY_ATTEMPT_LIMIT,
  PASSWORD_ATTEMPT_LIMIT,
  STATUS_ATTEMPT_LIMIT,
  createAttemptLimiter,
  requestAddress,
} from './attempt-limit.js';
import {
  BundleError,
  bundleIsComplete,
  bundleStaticAssets,
  defaultStaticAssetsState,
  isManifestStale,
  readStaticAssetsState,
  resolveStaticFile,
  sourceFingerprint,
  writeStaticAssetsState,
} from './static-assets.js';
import { LOCALES } from '../public/i18n.js';
import { renderMarkdown } from '../public/markdown.js';
import {
  entityTag,
  httpDate,
  isNotModified,
} from './http-encode.js';
import {
  THEME_INIT_MARKER,
  assertProjectThemeInit,
  inlineScripts,
  renderThemeInit,
} from './theme-init.js';
import {
  creationOptions,
  passkeyOrigin,
  randomChallenge,
  requestOptions,
  verifyAssertion,
  verifyRegistration,
} from './webauthn.js';

export const MAX_MESSAGE_CHARS = 32 * 1024;
// JSON.stringify writes control characters as \uXXXX (6 bytes). The cap also has
// to fit every attachment the composer is allowed to send, base64-encoded.
const MESSAGE_ENVELOPE_BYTES = MAX_MESSAGE_CHARS * 6 + 64;
const ATTACHMENT_JSON_OVERHEAD = 512;
export const MAX_BODY_BYTES =
  MESSAGE_ENVELOPE_BYTES + MAX_ATTACHMENTS * (Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + ATTACHMENT_JSON_OVERHEAD);
// Password and passkey bodies carry no attachments. The chat cap would let one
// address pin tens of megabytes on each of the few attempts it is allowed.
export const AUTH_BODY_BYTES = 64 * 1024;
export const SMALL_BODY_BYTES = 16 * 1024;
export const SPEC_BODY_BYTES = MAX_SPEC_CHARS * 6 + 64;
export const SHOPPING_BODY_BYTES =
  MAX_SHOPPING_ITEMS * ((MAX_SHOPPING_NAME + MAX_SHOPPING_NOTE + MAX_SHOPPING_WHO * 2) * 6 + 256) + 64;
const HEARTBEAT_MS = 15000;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Distinguishes this process from the one systemd starts after an update.
const BOOT_ID = randomUUID();
// Only these exact paths are served, so request paths never reach the file system directly.
const STATIC_FILES = new Map([
  ['/', 'public/index.html'],
  ['/index.html', 'public/index.html'],
  ['/app-shell.html', 'public/app-shell.html'],
  ['/demo-shell.html', 'public/demo-shell.html'],
  ['/app.js', 'public/app.js'],
  ['/landing.js', 'public/landing.js'],
  ['/chrome.js', 'public/chrome.js'],
  ['/join-link.js', 'public/join-link.js'],
  ['/markdown.js', 'public/markdown.js'],
  ['/stream.js', 'public/stream.js'],
  ['/mention-completion.js', 'public/mention-completion.js'],
  ['/i18n.js', 'public/i18n.js'],
  ['/flags.js', 'public/flags.js'],
  ['/theme.js', 'public/theme.js'],
  ['/styles.css', 'public/styles.css'],
  ['/manifest.webmanifest', 'public/manifest.webmanifest'],
  ['/icon.svg', 'public/icon.svg'],
  ['/spec', 'public/spec.html'],
  ['/spec.html', 'public/spec.html'],
  ['/spec.js', 'public/spec.js'],
  ['/shared/transcript.js', 'shared/transcript.js'],
  ['/shared/export.js', 'shared/export.js'],
  ['/shared/log-items.js', 'shared/log-items.js'],
  ['/shared/mentions.js', 'shared/mentions.js'],
  ['/shared/export-markdown.js', 'shared/export-markdown.js'],
  ['/shared/export-html.js', 'shared/export-html.js'],
  ['/shared/export-epub.js', 'shared/export-epub.js'],
  ['/shared/zip-store.js', 'shared/zip-store.js'],
  ['/shared/limits.js', 'shared/limits.js'],
  ['/passkey.js', 'public/passkey.js'],
  ['/member-color.js', 'public/member-color.js'],
  ['/sw.js', 'public/sw.js'],
]);
for (const { id } of LOCALES) {
  STATIC_FILES.set(`/locales/${id}.js`, `public/locales/${id}.js`);
}
// O_NOFOLLOW refuses a symlink at the final path component. O_NONBLOCK keeps a FIFO
// from blocking open() and pinning a libuv thread before the regular-file check.
const STATIC_OPEN_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

assertProjectThemeInit(PROJECT_ROOT);

function contentSecurityPolicy(html = '') {
  const hashes = [];
  const seen = new Set();
  for (const source of inlineScripts(html)) {
    const token = `'sha256-${createHash('sha256').update(source).digest('base64')}'`;
    if (seen.has(token)) {
      continue;
    }
    seen.add(token);
    hashes.push(token);
  }
  const scriptSrc = ['script-src', "'self'", ...hashes].join(' ');
  return `default-src 'self'; ${scriptSrc}; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': contentSecurityPolicy(),
};

const CHALLENGE_MS = 5 * 60 * 1000;
// Names with at most this many passkeys share one mix of credential-id lengths, and
// the list is at least this long. Placeholders fill the rest, so the length and the
// mix do not show whether a name exists. A name with more passkeys lists each of them
// and is left out of that shared mix.
export const LOGIN_CREDENTIAL_SLOTS = 8;
const PASSKEY_UNAVAILABLE = 'A passkey needs HTTPS on a stable hostname.';
const PASSKEY_REJECTED = 'The passkey was not accepted.';
const PASSWORD_RETIRED = 'The password is no longer used.';
const TOO_MANY_ATTEMPTS = 'Too many attempts. Try again later.';
const PASSWORD_LIMITED = Symbol('password-limited');
const BASIC_AUTH = /^Basic\s+(\S+)$/i;
// Ceremonies that mint, consume, or check a challenge or invitation without an existing session.
const PUBLIC_PASSKEY_ROUTES = new Set([
  '/api/auth/status',
  '/api/auth/register',
  '/api/auth/options',
  '/api/auth/login',
  '/api/join',
  '/api/join/finish',
]);
const OWNER_ONLY = 'Only the owner can do that.';
const NOT_IN_CONVERSATION = 'You are not in this conversation.';
const BUNDLE_IN_PROGRESS = 'Bundling is already in progress.';
// Same text as addMember's refusal, so every language already has it.
const ALREADY_IN_CONVERSATION = 'That person is already in the conversation.';

export function createServer({
  conversation,
  username,
  password = null,
  bunBin = DEFAULT_BUN_BIN,
  repoUrl = null,
  repoBranch = DEFAULT_REPO_BRANCH,
  missingClis = [],
  gitBin = 'git',
  onRestart = null,
  inspectRepoUpdate: inspectRepoUpdateOverride,
  pullRepoUpdate: pullRepoUpdateOverride,
  projectRoot = PROJECT_ROOT,
  logger = console,
  grokUsage = createGrokUsage({
    grokEnabled: conversation.backends.ids.includes(GROK),
    grokBin: conversation.backends.bins[GROK],
    logger,
  }),
  readGrokUsage: readGrokUsageOverride,
  refreshGrokUsage: refreshGrokUsageOverride,
  pushFetch = fetch,
} = {}) {
  if (password !== null && password !== undefined && (typeof password !== 'string' || password === '')) {
    throw new ConfigError('"password" must be a non-empty string.');
  }
  const hasPassword = typeof password === 'string';
  if (!hasPassword && !conversation.hasOwnerPasskey) {
    throw new ConfigError(
      'A password is required in config.json (or BOFFIN_PASSWORD) until an owner passkey is enrolled.',
    );
  }
  const expectedUser = digest(username);
  const expectedPassword = hasPassword ? digest(password) : null;
  const specFile = specPathForState(conversation.stateFile);
  const context = {
    conversation,
    username,
    expectedUser,
    expectedPassword,
    bunBin,
    repoUrl,
    repoBranch,
    missingClis,
    gitBin,
    onRestart,
    inspectRepoUpdate:
      inspectRepoUpdateOverride ??
      (() => inspectRepoUpdate({ workdir: conversation.workdir, repoUrl, gitBin })),
    pullRepoUpdate:
      pullRepoUpdateOverride ??
      (() =>
        pullRepoUpdate({
          workdir: conversation.workdir,
          projectRoot,
          repoUrl,
          repoBranch,
          gitBin,
          logger,
        })),
    updatePromise: null,
    logger,
    readGrokUsage: readGrokUsageOverride ?? grokUsage.read,
    refreshGrokUsage: refreshGrokUsageOverride ?? grokUsage.refresh,
    specFile,
    shoppingFile: shoppingListPathForState(conversation.stateFile),
    overviewFile: overviewPathForState(conversation.stateFile),
    pushStore: createPushStore(pushStorePathForState(conversation.workdir, conversation.stateFile), {
      fetchImpl: pushFetch,
      logger,
    }),
    workdir: conversation.workdir,
    projectRoot,
    staticAssetsState: defaultStaticAssetsState(),
    staticAssetsReady: null,
    bundlePromise: null,
    sessions: new Map(),
    challenges: new Map(),
    // Kept in the state file. Not derived from the password, see coverCredentialId.
    coverKey: conversation.coverKey,
    passwordAttempts: createAttemptLimiter(PASSWORD_ATTEMPT_LIMIT),
    passkeyAttempts: createAttemptLimiter(PASSKEY_ATTEMPT_LIMIT),
    statusAttempts: createAttemptLimiter(STATUS_ATTEMPT_LIMIT),
    reloadStaticAssets: async () => {
      const state = await readStaticAssetsState(context.workdir);
      if (state.mode === 'release' && !(await bundleIsComplete(context.projectRoot, state.manifest))) {
        logger.error('[boffin] release bundle is missing from public/dist; serving development files until it is bundled again.');
        context.staticAssetsState = defaultStaticAssetsState();
        return;
      }
      context.staticAssetsState = state;
    },
  };
  context.staticAssetsReady = context.reloadStaticAssets().catch((error) => {
    logger.error(`[boffin] could not load static assets state: ${error.stack || error}`);
  });
  return http.createServer((req, res) => {
    handleRequest(req, res, context).catch((error) => {
      logger.error(`[boffin] request failed: ${error.stack || error}`);
      if (res.headersSent) {
        res.destroy();
      } else {
        sendJson(res, 500, { error: 'Internal server error.' });
      }
    });
  });
}

async function handleRequest(req, res, context) {
  await context.staticAssetsReady;
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(name, value);
  }
  res.setHeader('X-Boffin-Boot', BOOT_ID);
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    return handleApi(req, res, url, context);
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const bundled = resolveStaticFile(url.pathname, context.staticAssetsState);
    if (bundled) {
      return sendStatic(req, res, bundled.relativePath, {
        cache: bundled.cache,
        projectRoot: context.projectRoot,
      });
    }
    if (STATIC_FILES.has(url.pathname)) {
      return sendStatic(req, res, STATIC_FILES.get(url.pathname), { projectRoot: context.projectRoot });
    }
  }
  return sendJson(res, 404, { error: 'Not found.' });
}

async function handleApi(req, res, url, context) {
  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    const attempt = context.statusAttempts.record(requestAddress(req));
    if (!attempt.ok) {
      return sendTooMany(res, attempt.retryAfter);
    }
    return sendJson(res, 200, {
      started: context.conversation.hasPasskey,
      invite: null,
    });
  }
  if (req.method === 'POST' && PUBLIC_PASSKEY_ROUTES.has(url.pathname)) {
    if (rejectPasskeyAttempt(req, res, context)) {
      return;
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/status') {
    return handleAuthStatus(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/password') {
    return handlePassword(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/register') {
    return handleRegister(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/options') {
    return handleLoginOptions(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    return handleLogin(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/join') {
    return handleJoin(req, res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/join/finish') {
    return handleJoinFinish(req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/spec') {
    const reader = authenticate(req, context);
    if (reader === PASSWORD_LIMITED) {
      return sendAttemptLimit(res, context.passwordAttempts, req);
    }
    if (!reader) {
      return sendJson(res, 401, { error: 'Invalid or missing username or password.' });
    }
    if (!canEnter(reader, context.conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleSpec(req, res, context.specFile, context.logger, reader.owner);
  }

  const person = authenticate(req, context);
  if (person === PASSWORD_LIMITED) {
    return sendAttemptLimit(res, context.passwordAttempts, req);
  }
  if (!person) {
    return sendJson(res, 401, { error: 'Invalid or missing username or password.' });
  }

  const { conversation } = context;
  if (req.method === 'GET' && url.pathname === '/api/session') {
    const open = url.searchParams.get('open');
    return sendSession(res, context, person, open === 'active', open === 'list');
  }
  if (req.method === 'DELETE' && url.pathname === '/api/session') {
    if (!dropSession(req, context)) {
      return sendJson(res, 401, { error: 'Invalid or missing username or password.' });
    }
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/usage') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleUsageGet(res, context, url);
  }
  if (req.method === 'POST' && url.pathname === '/api/usage/refresh') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleUsageRefresh(res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/static-assets') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleStaticAssetsGet(res, context, person);
  }
  if (req.method === 'PUT' && url.pathname === '/api/static-assets') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return handleStaticAssetsPut(req, res, context);
  }
  if (req.method === 'GET' && url.pathname === '/api/update') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return handleUpdateGet(res, context);
  }
  if (req.method === 'POST' && url.pathname === '/api/update') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return handleUpdatePost(req, res, context);
  }
  const logId = /^\/api\/logs\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'GET' && logId) {
    return sendKeptLog(res, context, person, logId[1], url.searchParams.get('format'));
  }
  const keptId = /^\/api\/conversations\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'GET' && keptId) {
    return sendKeptConversation(res, context, person, keptId[1]);
  }
  const mediaId = /^\/api\/media\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'GET' && mediaId) {
    if (!conversation.canReadMedia(person.personId, mediaId[1], person.owner)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return sendMedia(res, conversation, mediaId[1]);
  }
  if (req.method === 'GET' && url.pathname === '/api/shopping') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleShopping(req, res, context.shoppingFile, context.logger);
  }
  if (req.method === 'GET' && url.pathname === '/api/files') {
    return handleFilesList(res, conversation, person);
  }
  if (req.method === 'GET' && url.pathname === '/api/overview') {
    return handleOverview(res, context, person);
  }
  if (req.method === 'GET' && url.pathname === '/api/files/stash') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return sendStashFile(res, conversation, url.searchParams.get('path'));
  }
  if (req.method === 'GET' && url.pathname === '/api/files/workdir') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return sendWorkdirFile(res, conversation, url.searchParams.get('path'));
  }
  if (req.method === 'POST' && url.pathname === '/api/messages') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleMessage(req, res, context, person);
  }
  if (req.method === 'GET' && url.pathname === '/api/push/config') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    const publicKey = await context.pushStore.getPublicKey();
    return sendJson(res, 200, { publicKey });
  }
  if (req.method === 'POST' && url.pathname === '/api/push/status') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    const body = await readBody(req, res, SMALL_BODY_BYTES);
    if (body === undefined) {
      return undefined;
    }
    const enabled = await context.pushStore.isSubscribed(person.personId, body?.endpoint);
    return sendJson(res, 200, { enabled });
  }
  if (req.method === 'POST' && url.pathname === '/api/push/subscribe') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handlePushSubscribe(req, res, context.pushStore, person);
  }
  if (req.method === 'DELETE' && url.pathname === '/api/push/subscribe') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handlePushUnsubscribe(req, res, context.pushStore, person);
  }
  if (req.method === 'POST' && url.pathname === '/api/cancel') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return sendJson(res, 200, { stopping: conversation.cancel() });
  }
  if (req.method === 'POST' && url.pathname === '/api/new') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return handleReset(req, res, conversation);
  }
  if (req.method === 'POST' && url.pathname === '/api/invites') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    const invite = conversation.createInvite();
    return sendJson(res, 200, { id: invite.id, path: `/#join=${invite.id}` });
  }
  const inviteId = /^\/api\/invites\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'DELETE' && inviteId) {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return runMembership(res, () => {
      conversation.cancelInvite(inviteId[1]);
      return { ok: true };
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/passkeys') {
    return sendJson(res, 200, { passkeys: conversation.listPasskeys(person.personId) });
  }
  if (req.method === 'POST' && (url.pathname === '/api/passkeys' || url.pathname === '/api/passkeys/finish')) {
    if (rejectPasskeyAttempt(req, res, context)) {
      return;
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/passkeys') {
    return handleAddPasskey(req, res, context, person);
  }
  if (req.method === 'POST' && url.pathname === '/api/passkeys/finish') {
    return handleAddPasskeyFinish(req, res, context, person);
  }
  const passkeyId = /^\/api\/passkeys\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'DELETE' && passkeyId) {
    return runMembership(res, () => {
      conversation.removePasskey(person.personId, passkeyId[1]);
      revokePasskeySessions(context, passkeyId[1]);
      return {
        passkeys: conversation.listPasskeys(person.personId),
        signedOut: person.passkeyId === passkeyId[1],
      };
    });
  }
  const memberId = /^\/api\/members\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (req.method === 'POST' && memberId) {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return runMembership(res, () => {
      conversation.addMember(memberId[1], context.username);
      return { ok: true };
    });
  }
  if (req.method === 'DELETE' && memberId) {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    return runMembership(res, () => {
      conversation.removeMember(memberId[1]);
      return { ok: true };
    });
  }
  if (req.method === 'PUT' && url.pathname === '/api/shopping') {
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleShopping(req, res, context.shoppingFile, context.logger);
  }
  if (req.method === 'PUT' && url.pathname === '/api/spec') {
    if (!person.owner) {
      return sendJson(res, 403, { error: OWNER_ONLY });
    }
    if (!canEnter(person, conversation)) {
      return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
    }
    return handleSpec(req, res, context.specFile, context.logger, true);
  }
  return sendJson(res, 404, { error: 'Not found.' });
}

async function handleShopping(req, res, shoppingFile, logger) {
  if (req.method === 'GET') {
    try {
      return sendJson(res, 200, await readShoppingList(shoppingFile));
    } catch (error) {
      logger.error(`[boffin] could not read shopping list: ${error.message}`);
      return sendJson(res, 500, { error: 'Internal server error.' });
    }
  }
  const body = await readBody(req, res, SHOPPING_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const list = parseShoppingList(body);
  if (!list) {
    return sendJson(res, 400, { error: 'The shopping list is not valid.' });
  }
  try {
    await writeShoppingList(shoppingFile, list);
  } catch (error) {
    logger.error(`[boffin] could not save shopping list: ${error.message}`);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
  return sendJson(res, 200, list);
}

async function handleSpec(req, res, specFile, logger, canEdit) {
  if (req.method === 'GET') {
    const saved = await readSavedSpec(specFile);
    return sendJson(res, 200, { text: saved ?? DEFAULT_SPEC, canEdit });
  }
  const body = await readBody(req, res, SPEC_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  if (typeof body?.text !== 'string') {
    return sendJson(res, 400, { error: 'The spec must be text.' });
  }
  if (body.text.length > MAX_SPEC_CHARS) {
    return sendJson(res, 413, { error: `The spec is limited to ${MAX_SPEC_CHARS} characters.` });
  }
  try {
    await writeSavedSpec(specFile, body.text);
  } catch (error) {
    logger.error(`[boffin] could not save spec: ${error.message}`);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
  return sendJson(res, 200, { text: body.text });
}

// Streams transcript operations as NDJSON. The run keeps going if the client disconnects;
// the transcript is the source of truth and the browser can reload it at any time.
async function handleMessage(req, res, { conversation, logger, pushStore, username }, person) {
  const body = await readBody(req, res, MAX_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }

  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  if (text.length > MAX_MESSAGE_CHARS) {
    return sendJson(res, 413, { error: `Messages are limited to ${MAX_MESSAGE_CHARS} characters.` });
  }
  let attachments;
  try {
    attachments = parseAttachments(body?.attachments);
  } catch (error) {
    if (error instanceof AttachmentError) {
      return sendJson(res, error.status, { error: error.message }, { close: error.status === 413 });
    }
    throw error;
  }
  if (!text && attachments.length === 0) {
    return sendJson(res, 400, { error: 'Send a message or attach a file.' });
  }

  // start() throws BusyError synchronously, before any await, and may also emit
  // the user turn before returning. Reserve the run first so a conflict is still
  // a 409, then flush those ops once the stream headers exist.
  const buffered = [];
  const items = conversation.items;
  const turnStart = items.length;
  const targets = mentionedPersonIds(conversation, username, text, person.personId);
  let deliver = (op) => buffered.push(op);
  let finished;
  try {
    finished = conversation.start(text, (op) => deliver(op), attachments, person.name, targets.length === 0);
  } catch (error) {
    if (error instanceof BusyError) {
      return sendJson(res, 409, { error: error.message });
    }
    throw error;
  }

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  });
  res.on('error', (error) => {
    if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET' && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      logger.error(`[boffin] response failed: ${error.message}`);
    }
  });
  res.flushHeaders();

  const writeLine = (line) => {
    if (!res.writableEnded && !res.destroyed) {
      res.write(`${line}\n`);
    }
  };
  deliver = (op) => writeLine(JSON.stringify(op));
  for (const op of buffered) {
    writeLine(JSON.stringify(op));
  }
  const heartbeat = setInterval(() => writeLine(''), HEARTBEAT_MS);
  try {
    await finished;
    notifyMentions(pushStore, targets, text, { senderName: person.name, logger });
    const replyText = items
      .slice(turnStart)
      .filter((item) => item.role === 'assistant' && item.text)
      .map((item) => item.text)
      .join('\n');
    if (replyText) {
      notifyMentions(pushStore, mentionedPersonIds(conversation, username, replyText), replyText, {
        senderName: 'Boffin',
        logger,
      });
    }
  } catch (error) {
    logger.error(`[boffin] message failed: ${error.stack || error}`);
  } finally {
    clearInterval(heartbeat);
    res.end();
  }
}

function mentionedPersonIds(conversation, ownerName, text, excludePersonId = null) {
  return findMentionedPeople(text, conversation.people(ownerName))
    .filter((entry) => entry.id !== excludePersonId)
    .map((entry) => entry.id);
}

function notifyMentions(pushStore, targets, text, { senderName, logger }) {
  if (targets.length === 0) {
    return;
  }
  const snippet = [...text.replace(/\s+/g, ' ').trim()].slice(0, 140).join('');
  const payload = {
    title: `${senderName} mentioned you`,
    body: snippet,
    url: '/',
  };
  pushStore.notifyPeople(targets, payload).catch((error) => {
    logger.error(`[boffin] mention notification failed: ${error.message}`);
  });
}

async function handlePushSubscribe(req, res, pushStore, person) {
  const body = await readBody(req, res, SMALL_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const origin = passkeyOrigin(req.headers.origin ?? '', req.headers.host ?? '')?.origin;
  const subject = origin?.startsWith('https:') ? origin : undefined;
  try {
    await pushStore.subscribe(person.personId, body, subject);
  } catch (error) {
    if (error instanceof PushError) {
      return sendJson(res, error.status, { error: error.message });
    }
    throw error;
  }
  return sendJson(res, 200, { ok: true });
}

async function handlePushUnsubscribe(req, res, pushStore, person) {
  const body = await readBody(req, res, SMALL_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  try {
    await pushStore.unsubscribe(person.personId, body?.endpoint);
  } catch (error) {
    if (error instanceof PushError) {
      return sendJson(res, error.status, { error: error.message });
    }
    throw error;
  }
  return sendJson(res, 200, { ok: true });
}

function sendMedia(res, conversation, id) {
  const file = conversation.readMedia(id);
  if (!file) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  sendFileBytes(res, file, 'private, max-age=31536000, immutable');
}

function sendFileBytes(res, file, cacheControl) {
  res.writeHead(200, {
    'Content-Type': file.mime,
    'Content-Length': file.bytes.length,
    'Cache-Control': cacheControl,
    'Content-Disposition': contentDisposition(file.name, file.inline),
  });
  res.end(file.bytes);
}

function handleFilesList(res, conversation, person) {
  if (!canEnter(person, conversation)) {
    return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
  }
  const body = { conversation: listConversationFiles(conversation) };
  if (person.owner) {
    body.workdir = listWorkdirFiles(conversation.workdir);
  }
  return sendJson(res, 200, body);
}

async function handleOverview(res, context, person) {
  const { conversation } = context;
  if (!canEnter(person, conversation)) {
    return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
  }
  let story = '';
  try {
    story = await readOverviewStory(context.overviewFile);
  } catch (error) {
    context.logger.error(`[boffin] could not read overview: ${error.message}`);
  }
  return sendJson(res, 200, buildConversationOverview({ items: conversation.items, story }));
}

function sendStashFile(res, conversation, relativePath) {
  const file = readStashFile(conversation, relativePath);
  if (!file) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  sendFileBytes(res, file, 'private, max-age=60');
}

function sendWorkdirFile(res, conversation, relativePath) {
  const file = readWorkdirFileForOwner(conversation, relativePath);
  if (!file) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  sendFileBytes(res, file, 'private, max-age=60');
}

function contentDisposition(name, inline) {
  const ascii = String(name).replace(/[^\w.\- ]+/g, '_').slice(0, 80) || 'download';
  const star = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${star}`;
}

async function handleReset(req, res, conversation) {
  const body = await readBody(req, res, SMALL_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  try {
    conversation.reset(new Date().toISOString(), {
      agent: body?.agent,
      model: body?.model,
      thinking: body?.thinking,
    });
  } catch (error) {
    if (error instanceof BusyError) {
      return sendJson(res, 409, { error: error.message });
    }
    if (error instanceof ChoiceError) {
      return sendJson(res, 400, { error: error.message });
    }
    return sendJson(res, 500, { error: 'Could not start a new chat because the conversation could not be saved.' });
  }
  return sendJson(res, 200, { ok: true });
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      throw httpError(413, 'Request body is too large.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    throw httpError(400, 'Request body must be valid JSON.');
  }
}

async function handleAuthStatus(req, res, context) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const join = typeof body?.join === 'string' ? body.join : '';
  const invite = join && context.conversation.hasInvite(join) ? { ownerName: context.username } : null;
  return sendJson(res, 200, {
    started: context.conversation.hasPasskey,
    invite,
  });
}

async function handlePassword(req, res, context) {
  // The password is already retired, so this is not a guess and must not spend an attempt.
  // Close before reading so the unread body cannot ride into the next request.
  if (context.conversation.hasOwnerPasskey) {
    return sendJson(res, 401, { error: PASSWORD_RETIRED }, { close: true });
  }
  const attempt = context.passwordAttempts.record(requestAddress(req));
  if (!attempt.ok) {
    return sendTooMany(res, attempt.retryAfter);
  }
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  if (context.conversation.hasOwnerPasskey) {
    return sendJson(res, 401, { error: PASSWORD_RETIRED });
  }
  const username = typeof body?.username === 'string' ? body.username : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const userOk = timingSafeEqual(digest(username), context.expectedUser);
  const passwordOk =
    context.expectedPassword !== null && timingSafeEqual(digest(password), context.expectedPassword);
  if (!userOk || !passwordOk) {
    return sendJson(res, 401, { error: 'Invalid or missing username or password.' });
  }
  const place = passkeyOrigin(req.headers.origin ?? '', req.headers.host ?? '');
  if (!place) {
    return sendJson(res, 400, { error: PASSKEY_UNAVAILABLE });
  }
  const pending = rememberChallenge(context, { kind: 'owner', ...place });
  return sendJson(res, 200, {
    challengeId: pending.id,
    options: creationOptions({
      challenge: pending.challenge,
      rpId: place.rpId,
      userId: Buffer.from('owner'),
      userName: context.username,
    }),
  });
}

async function handleRegister(req, res, context) {
  if (context.conversation.hasOwnerPasskey) {
    return sendJson(res, 401, { error: PASSWORD_RETIRED }, { close: true });
  }
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  if (context.conversation.hasOwnerPasskey) {
    return sendJson(res, 401, { error: PASSWORD_RETIRED });
  }
  const pending = takeChallenge(context, body?.challengeId, 'owner');
  const verified = pending && verifyRegistration(body?.credential, pending);
  if (!verified) {
    return sendJson(res, 401, { error: PASSKEY_REJECTED });
  }
  let passkey;
  try {
    passkey = context.conversation.setOwnerPasskey(verified);
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    context.logger.error(`[boffin] could not save passkey: ${error.message}`);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
  dropChallenges(context, 'owner');
  return sendJson(res, 200, finishSignIn(context, ownerPerson(context), passkey.id));
}

async function handleAddPasskey(req, res, context, person) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  let label;
  try {
    label = checkedPasskeyLabel(body?.label ?? '');
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    throw error;
  }
  const place = passkeyOrigin(req.headers.origin ?? '', req.headers.host ?? '');
  if (!place) {
    return sendJson(res, 400, { error: PASSKEY_UNAVAILABLE });
  }
  // One passkey past the sign-in slots makes sign-in list more ids, which shows how many there are.
  const warnBeforeAdd = context.conversation.listPasskeys(person.personId).length >= LOGIN_CREDENTIAL_SLOTS;
  const pending = rememberChallenge(context, { kind: 'add-passkey', ...place, personId: person.personId, label });
  return sendJson(res, 200, {
    challengeId: pending.id,
    warnBeforeAdd,
    options: creationOptions({
      challenge: pending.challenge,
      rpId: place.rpId,
      userId: Buffer.from(person.personId),
      userName: person.name,
    }),
  });
}

async function handleAddPasskeyFinish(req, res, context, person) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const pending = takeChallenge(context, body?.challengeId, 'add-passkey');
  if (!pending || pending.personId !== person.personId) {
    return sendJson(res, 401, { error: PASSKEY_REJECTED });
  }
  const verified = verifyRegistration(body?.credential, pending);
  if (!verified) {
    return sendJson(res, 401, { error: PASSKEY_REJECTED });
  }
  try {
    context.conversation.addPasskey(person.personId, verified, pending.label);
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    context.logger.error(`[boffin] could not save passkey: ${error.message}`);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
  return sendJson(res, 200, { passkeys: context.conversation.listPasskeys(person.personId) });
}

async function handleLoginOptions(req, res, context) {
  if (!context.conversation.hasPasskey) {
    return sendJson(res, 400, { error: 'Create a passkey to finish signing in.' });
  }
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  if (!username) {
    return sendJson(res, 400, { error: 'Enter a username.' });
  }
  const place = passkeyOrigin(req.headers.origin ?? '', req.headers.host ?? '');
  if (!place) {
    return sendJson(res, 400, { error: PASSKEY_UNAVAILABLE });
  }
  const people = context.conversation.peopleByName(username, context.username);
  const allowCredentials = people.flatMap((person) => context.conversation.assertionIds(person.personId));
  const pending = rememberChallenge(context, {
    kind: 'login',
    personIds: people.map((person) => person.personId),
    ...place,
  });
  return sendJson(res, 200, {
    challengeId: pending.id,
    options: requestOptions({
      challenge: pending.challenge,
      rpId: place.rpId,
      allowCredentials: loginAllowList(context, username, allowCredentials),
    }),
  });
}

// Real ids and placeholders share one length mix for every name with at most
// LOGIN_CREDENTIAL_SLOTS passkeys. Each length appears as often as the fullest such
// account has of that length, and placeholders fill shorter lengths until the list
// has at least that many ids. A keyed hash orders the list, so a real id is not
// pinned to one slot. The same username gets the same list after a restart. A name
// past that cap lists each of its ids and is left out of the mix, so the extra ids
// show only on that name. The sign-in warning is that case.
function loginAllowList(context, username, realIds) {
  if (realIds.length > LOGIN_CREDENTIAL_SLOTS) {
    return orderAllowList(context, username, realIds);
  }
  const slots = [...realIds];
  const seen = new Set(realIds);
  const lengths = coverLengths(storedCredentialLengths(context));
  const counts = lengthCounts(realIds, lengths);
  const targets = sharedCoverTargets(context, lengths);
  let index = 0;
  while (lengthBelowTarget(counts, lengths, targets)) {
    const length = rarestOpenLength(counts, targets);
    const cover = coverCredentialId(context, username, index, length);
    index += 1;
    if (seen.has(cover)) {
      continue;
    }
    seen.add(cover);
    counts.set(length, counts.get(length) + 1);
    slots.push(cover);
  }
  return orderAllowList(context, username, slots);
}

function lengthBelowTarget(counts, lengths, targets) {
  for (const length of lengths) {
    if (counts.get(length) < targets.get(length)) {
      return true;
    }
  }
  return false;
}

// Per-length maxima among accounts that still fit in the sign-in cap, then padded
// to LOGIN_CREDENTIAL_SLOTS. An account past the cap is omitted so its extra ids
// do not lengthen every other name.
function sharedCoverTargets(context, lengths) {
  const byPerson = new Map();
  for (const passkey of context.conversation.passkeys) {
    const owned = byPerson.get(passkey.personId) ?? [];
    owned.push(passkey.credentialId);
    byPerson.set(passkey.personId, owned);
  }
  const targets = new Map(lengths.map((length) => [length, 0]));
  for (const ids of byPerson.values()) {
    if (ids.length > LOGIN_CREDENTIAL_SLOTS) {
      continue;
    }
    for (const [length, count] of lengthCounts(ids, lengths)) {
      if (count > targets.get(length)) {
        targets.set(length, count);
      }
    }
  }
  let total = 0;
  for (const count of targets.values()) {
    total += count;
  }
  while (total < LOGIN_CREDENTIAL_SLOTS) {
    const length = rarestLength(targets);
    targets.set(length, targets.get(length) + 1);
    total += 1;
  }
  return targets;
}

function lengthCounts(ids, lengths) {
  const counts = new Map(lengths.map((length) => [length, 0]));
  for (const id of ids) {
    const length = credentialIdByteLength(id);
    if (counts.has(length)) {
      counts.set(length, counts.get(length) + 1);
    }
  }
  return counts;
}

function coverLengths(storedLengths) {
  return storedLengths.length > 0 ? storedLengths : [16];
}

function orderAllowList(context, username, ids) {
  const keyed = ids.map((id) => ({
    id,
    key: createHash('sha256')
      .update(context.coverKey)
      .update('\0order\0')
      .update(username)
      .update('\0')
      .update(id)
      .digest('hex'),
  }));
  keyed.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
  return keyed.map((entry) => entry.id);
}

function storedCredentialLengths(context) {
  return uniqueLengths(context.conversation.passkeys.map((passkey) => passkey.credentialId));
}

function uniqueLengths(ids) {
  const lengths = [];
  for (const id of ids) {
    const length = credentialIdByteLength(id);
    if (length > 0 && !lengths.includes(length)) {
      lengths.push(length);
    }
  }
  return lengths;
}

function credentialIdByteLength(id) {
  if (typeof id !== 'string' || !id) {
    return 0;
  }
  try {
    return Buffer.from(id, 'base64url').length;
  } catch {
    return 0;
  }
}

function rarestLength(counts) {
  return rarestOpenLength(counts, null);
}

function rarestOpenLength(counts, targets) {
  let best = null;
  let bestCount = Infinity;
  for (const [length, count] of counts) {
    if (targets && count >= targets.get(length)) {
      continue;
    }
    if (count < bestCount || (count === bestCount && length < best)) {
      best = length;
      bestCount = count;
    }
  }
  return best;
}

// Keyed with the random key stored in the state file. A key derived from the password would
// let anyone check a password guess offline against a placeholder.
function coverCredentialId(context, username, index, length) {
  const out = Buffer.alloc(length);
  let filled = 0;
  let block = 0;
  while (filled < length) {
    const digest = createHash('sha256')
      .update(context.coverKey)
      .update('\0')
      .update(username)
      .update('\0')
      .update(String(index))
      .update('\0')
      .update(String(block))
      .digest();
    const take = Math.min(digest.length, length - filled);
    digest.copy(out, filled, 0, take);
    filled += take;
    block += 1;
  }
  return out.toString('base64url');
}

async function handleLogin(req, res, context) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const pending = takeChallenge(context, body?.challengeId, 'login');
  const credentialId = typeof body?.credential?.id === 'string' ? body.credential.id : '';
  const stored = credentialId ? context.conversation.credentialById(credentialId) : null;
  const verified = pending
    && stored
    && pending.personIds?.includes(stored.personId)
    && verifyAssertion(body.credential, pending, stored.record);
  if (!verified) {
    return sendJson(res, 401, { error: PASSKEY_REJECTED });
  }
  context.conversation.noteSignCount(verified.credentialId, verified.signCount);
  const person = stored.owner ? ownerPerson(context) : { personId: stored.personId, name: stored.name, owner: false };
  return sendJson(res, 200, finishSignIn(context, person, stored.record.id));
}

async function handleJoin(req, res, context) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  // Someone already in the conversation cannot make a second identity from a link.
  const signedIn = bearerPerson(context, req);
  if (signedIn && canEnter(signedIn, context.conversation)) {
    return sendJson(res, 403, { error: ALREADY_IN_CONVERSATION });
  }
  const place = passkeyOrigin(req.headers.origin ?? '', req.headers.host ?? '');
  if (!place) {
    return sendJson(res, 400, { error: PASSKEY_UNAVAILABLE });
  }
  const personId = randomUUID();
  let name;
  try {
    name = context.conversation.prepareJoin(body?.inviteId, body?.name, context.username);
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    throw error;
  }
  const pending = rememberChallenge(context, {
    kind: 'join',
    ...place,
    inviteId: body.inviteId,
    personId,
    name,
  });
  return sendJson(res, 200, {
    challengeId: pending.id,
    options: creationOptions({
      challenge: pending.challenge,
      rpId: place.rpId,
      userId: Buffer.from(personId),
      userName: name,
      excludeCredentials: context.conversation.joinExcludeIds(),
    }),
  });
}

async function handleJoinFinish(req, res, context) {
  const body = await readBody(req, res, AUTH_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const pending = takeChallenge(context, body?.challengeId, 'join');
  const verified = pending && verifyRegistration(body?.credential, pending);
  if (!verified) {
    return sendJson(res, 401, { error: PASSKEY_REJECTED });
  }
  let joined;
  try {
    joined = context.conversation.completeJoin({
      inviteId: pending.inviteId,
      personId: pending.personId,
      name: pending.name,
      credential: verified,
      ownerName: context.username,
    });
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    context.logger.error(`[boffin] could not save member: ${error.message}`);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
  const person = { personId: pending.personId, name: joined.name, owner: false };
  return sendJson(res, 200, finishSignIn(context, person, joined.passkeyId));
}

function sendSession(res, context, person, openActive, openList) {
  if (openActive && !canEnter(person, context.conversation)) {
    return sendJson(res, 403, { error: NOT_IN_CONVERSATION });
  }
  const list =
    person.owner ||
    (!openList && (openActive || context.conversation.homeFor(person.personId) === 'chat'));
  return sendJson(res, 200, sessionPayload(context, person, !list, null));
}

function sendKeptConversation(res, context, person, recordId) {
  const record = context.conversation.keptFor(person.personId, recordId, person.owner);
  if (!record) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  return sendJson(res, 200, {
    id: record.id,
    at: record.at,
    agent: record.agent,
    model: record.model,
    items: record.items,
    shopping: { version: 1, items: record.shopping },
    files: listConversationFiles(context.conversation, record.items),
    overview: buildConversationOverview({ items: record.items, story: record.overview }),
  });
}

const KEPT_CACHE_CONTROL = 'private, max-age=31536000, immutable';

function keptExportCachePath(stateFile, recordId, ext) {
  return path.join(path.dirname(stateFile), 'exports', `${recordId}.${ext}`);
}

function readOrWriteKeptExport(file, buildBuffer) {
  try {
    return fsSync.readFileSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
  const bytes = Buffer.from(buildBuffer());
  try {
    fsSync.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    fsSync.writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
    fsSync.renameSync(temp, file);
  } catch {
    // Serving the generated export still succeeds if the cache directory is read-only.
  }
  return bytes;
}

function buildServerImageHrefs(conversation, items) {
  const map = new Map();
  const seen = new Set();
  for (const item of items ?? []) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    for (const list of [item.attachments, item.images]) {
      if (!Array.isArray(list)) {
        continue;
      }
      for (const file of list) {
        if (!file?.id || !file?.name) {
          continue;
        }
        const key = `${file.id}:${file.name}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        const media = conversation.readMedia(file.id);
        if (!media || !media.mime.startsWith('image/')) {
          continue;
        }
        map.set(key, `data:${media.mime};base64,${media.bytes.toString('base64')}`);
      }
    }
  }
  return map;
}

function sendCachedJson(res, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': KEPT_CACHE_CONTROL,
  });
  res.end(body);
}

function sendKeptLog(res, context, person, recordId, format) {
  const record = context.conversation.keptFor(person.personId, recordId, person.owner);
  if (!record) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  const { conversation } = context;
  const exportedAt = record.at;
  const meta = { agent: record.agent, model: record.model, exportedAt };
  const when = new Date(record.at);

  if (format === 'source') {
    return sendCachedJson(res, { ...meta, items: record.items });
  }

  if (format === 'markdown' || format === 'md') {
    const file = keptExportCachePath(conversation.stateFile, recordId, 'md');
    const bytes = readOrWriteKeptExport(file, () =>
      Buffer.from(formatConversationLogMarkdown(record.items, meta), 'utf8'),
    );
    return sendCachedJson(res, { filename: conversationMarkdownFilename(when), text: bytes.toString('utf8') });
  }

  if (format === 'print') {
    const file = keptExportCachePath(conversation.stateFile, recordId, 'html');
    const bytes = readOrWriteKeptExport(file, () =>
      Buffer.from(
        buildPrintHtmlDocument(record.items, meta, {
          renderMarkdown,
          imageHrefs: buildServerImageHrefs(conversation, record.items),
        }),
        'utf8',
      ),
    );
    return sendCachedJson(res, { filename: conversationPrintFilename(when), text: bytes.toString('utf8') });
  }

  if (format === 'epub') {
    const file = keptExportCachePath(conversation.stateFile, recordId, 'epub');
    const bytes = readOrWriteKeptExport(file, () =>
      buildConversationEpub(
        record.items,
        meta,
        (id) => {
          const media = conversation.readMedia(id);
          return media ? { bytes: media.bytes, mime: media.mime, name: media.name } : null;
        },
        { renderMarkdown },
      ),
    );
    res.writeHead(200, {
      'Content-Type': 'application/epub+zip',
      'Content-Length': bytes.length,
      'Cache-Control': KEPT_CACHE_CONTROL,
      'Content-Disposition': contentDisposition(conversationEpubFilename(when), false),
    });
    res.end(bytes);
    return;
  }

  const file = keptExportCachePath(conversation.stateFile, recordId, 'json');
  const bytes = readOrWriteKeptExport(file, () =>
    Buffer.from(formatConversationLog(record.items, meta), 'utf8'),
  );
  return sendCachedJson(res, { filename: conversationLogFilename(when), text: bytes.toString('utf8') });
}

function sessionPayload(context, person, listed, token) {
  const { conversation } = context;
  const conversations = person.owner ? [] : conversation.listFor(person.personId);
  const body = listed
    ? { you: publicYou(person, conversation), home: 'list', conversations }
    : {
        ...conversation.snapshot(),
        you: publicYou(person, conversation),
        people: conversation.people(context.username),
        invites: person.owner ? conversation.activeInvites() : [],
        alumni: person.owner ? conversation.alumni() : [],
        home: 'chat',
        canManage: person.owner,
        canSwitchConversation: conversations.length > 1,
      };
  if (token) {
    body.token = token;
  }
  if (person.owner && context.missingClis.length > 0) {
    body.missingClis = context.missingClis;
  }
  return body;
}

function publicYou(person, conversation) {
  return {
    id: person.personId,
    name: person.name,
    owner: person.owner,
    inConversation: canEnter(person, conversation),
  };
}

function ownerPerson(context) {
  return { personId: 'owner', name: context.username, owner: true };
}

function canEnter(person, conversation) {
  return person.owner || conversation.isMember(person.personId);
}

function runMembership(res, action) {
  try {
    return sendJson(res, 200, action());
  } catch (error) {
    if (error instanceof MembershipError) {
      return sendJson(res, error.status, { error: error.message });
    }
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
}

function rememberChallenge(context, fields) {
  // Every entry lives CHALLENGE_MS, so the oldest come first. Drop them before adding one.
  const now = Date.now();
  for (const [key, entry] of context.challenges) {
    if (entry.expires >= now) {
      break;
    }
    context.challenges.delete(key);
  }
  const id = randomUUID();
  const challenge = randomChallenge();
  context.challenges.set(id, { ...fields, challenge, expires: Date.now() + CHALLENGE_MS });
  return { id, challenge };
}

function takeChallenge(context, id, kind) {
  if (typeof id !== 'string') {
    return null;
  }
  const entry = context.challenges.get(id);
  context.challenges.delete(id);
  if (!entry || entry.kind !== kind || entry.expires < Date.now()) {
    return null;
  }
  return entry;
}

function dropChallenges(context, kind) {
  for (const [key, entry] of context.challenges) {
    if (entry.kind === kind) {
      context.challenges.delete(key);
    }
  }
}

function finishSignIn(context, person, passkeyId = null) {
  const token = issueSession(context, { ...person, passkeyId });
  const showChat = person.owner || context.conversation.homeFor(person.personId) === 'chat';
  return sessionPayload(context, person, !showChat, token);
}

function issueSession(context, person) {
  const token = randomBytes(32).toString('base64url');
  context.sessions.set(token, person);
  return token;
}

function revokePasskeySessions(context, passkeyId) {
  for (const [token, session] of context.sessions) {
    if (session.passkeyId === passkeyId) {
      context.sessions.delete(token);
    }
  }
}

// The session behind a Bearer token, or null. Unlike authenticate, it never falls back to Basic.
function bearerPerson(context, req) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  return bearer ? (context.sessions.get(bearer[1]) ?? null) : null;
}

function dropSession(req, context) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  return Boolean(bearer) && context.sessions.delete(bearer[1]);
}

function authenticate(req, context) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  if (bearer) {
    return context.sessions.get(bearer[1]) ?? null;
  }
  if (context.conversation.hasOwnerPasskey) {
    return null;
  }
  if (!hasBasic(req)) {
    return null;
  }
  const address = requestAddress(req);
  if (!context.passwordAttempts.status(address).ok) {
    return PASSWORD_LIMITED;
  }
  if (!isAuthorized(req, context.expectedUser, context.expectedPassword)) {
    context.passwordAttempts.record(address);
    return null;
  }
  return ownerPerson(context);
}

function hasBasic(req) {
  return BASIC_AUTH.test(req.headers.authorization ?? '');
}

function rejectPasskeyAttempt(req, res, context) {
  const attempt = context.passkeyAttempts.record(requestAddress(req));
  if (attempt.ok) {
    return false;
  }
  sendTooMany(res, attempt.retryAfter);
  return true;
}

function sendAttemptLimit(res, limiter, req) {
  const { retryAfter } = limiter.status(requestAddress(req));
  return sendTooMany(res, retryAfter);
}

function sendTooMany(res, retryAfter) {
  // Close before the body is read so a flood cannot leave bytes for the next request.
  res.setHeader('Retry-After', String(retryAfter));
  return sendJson(res, 429, { error: TOO_MANY_ATTEMPTS }, { close: true });
}

async function readBody(req, res, limit = MAX_BODY_BYTES) {
  try {
    return await readJsonBody(req, limit);
  } catch (error) {
    // Closing the async iterator already stopped the upload. Destroying the
    // socket before writeHead drops the 413 on the floor, so answer first and
    // hang up afterwards. Otherwise leftover body bytes become the next request.
    const status = error.status ?? 400;
    sendJson(res, status, { error: error.message }, { close: status === 413 });
    return undefined;
  }
}

function isAuthorized(req, expectedUser, expectedPassword) {
  if (!expectedPassword) {
    return false;
  }
  const match = BASIC_AUTH.exec(req.headers.authorization ?? '');
  if (match === null) {
    return false;
  }
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon === -1) {
    return false;
  }
  const userOk = timingSafeEqual(digest(decoded.slice(0, colon)), expectedUser);
  const passwordOk = timingSafeEqual(digest(decoded.slice(colon + 1)), expectedPassword);
  return userOk && passwordOk;
}

function digest(value) {
  return createHash('sha256').update(String(value)).digest();
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

function sendJson(res, status, body, { close = false } = {}) {
  sendBytes(res.req, res, status, JSON.stringify(body), {
    contentType: 'application/json; charset=utf-8',
    cacheControl: 'no-store',
    close,
  });
}

function conversationShowsGrokUsage(conversation) {
  return conversation.agent !== PI;
}

async function handleUsageGet(res, context, url) {
  if (!conversationShowsGrokUsage(context.conversation)) {
    return sendJson(res, 200, { grok: null });
  }
  const fresh = url.searchParams.get('fresh') === '1';
  return sendJson(res, 200, await context.readGrokUsage({ fresh }));
}

async function handleUsageRefresh(res, context) {
  if (!conversationShowsGrokUsage(context.conversation)) {
    return sendJson(res, 200, { grok: null });
  }
  try {
    return sendJson(res, 200, await context.refreshGrokUsage());
  } catch (error) {
    if (error.status === 429) {
      res.setHeader('Retry-After', String(error.retryAfter ?? 60));
      return sendJson(res, 429, { error: error.message });
    }
    if (error.status) {
      return sendJson(res, error.status, { error: error.message });
    }
    context.logger.error(`[boffin] Grok usage refresh failed: ${error.stack || error}`);
    return sendJson(res, 502, { error: GROK_USAGE_REFRESH_FAILED });
  }
}

async function handleStaticAssetsGet(res, context, person) {
  const fingerprint = await sourceFingerprint(context.projectRoot);
  const { mode, manifest } = context.staticAssetsState;
  const stale = mode === 'release' && isManifestStale(manifest, fingerprint);
  return sendJson(res, 200, {
    mode,
    stale,
    bundling: Boolean(context.bundlePromise),
    builtAt: manifest?.builtAt ?? null,
    canManage: person.owner,
  });
}

// The change may already be waiting on I/O. Publish the lock before returning so the
// next request observes it. A development switch and a release build share one lock.
function trackStaticAssetsChange(context, operation) {
  let tracked;
  tracked = operation.finally(() => {
    if (context.bundlePromise === tracked) {
      context.bundlePromise = null;
    }
  });
  context.bundlePromise = tracked;
  return tracked;
}

async function switchStaticAssetsToDev(context) {
  await writeStaticAssetsState(context.workdir, { mode: 'dev', manifest: null });
  await context.reloadStaticAssets();
}

async function handleStaticAssetsPut(req, res, context) {
  const body = await readBody(req, res, SMALL_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  const mode = body?.mode === 'release' ? 'release' : body?.mode === 'dev' ? 'dev' : null;
  if (!mode) {
    return sendJson(res, 400, { error: 'Request body must include "mode" as "dev" or "release".' });
  }
  if (context.bundlePromise) {
    return sendJson(res, 409, { error: BUNDLE_IN_PROGRESS });
  }
  if (mode === 'dev') {
    await trackStaticAssetsChange(context, switchStaticAssetsToDev(context));
    return sendJson(res, 200, { mode: 'dev', stale: false, bundling: false, builtAt: null });
  }
  const bundlePromise = trackStaticAssetsChange(context, rebuildReleaseStaticAssets(context));
  try {
    const manifest = await bundlePromise;
    return sendJson(res, 200, {
      mode: 'release',
      stale: false,
      bundling: false,
      builtAt: manifest.builtAt,
    });
  } catch (error) {
    if (error instanceof BundleError) {
      return sendJson(res, 500, { error: error.message });
    }
    throw error;
  }
}

function rebuildReleaseStaticAssets(context) {
  return bundleStaticAssets({
    projectRoot: context.projectRoot,
    bunBin: context.bunBin,
    logger: context.logger,
    afterPublish: async (manifest) => {
      const previous = context.staticAssetsState;
      await writeStaticAssetsState(context.workdir, { mode: 'release', manifest });
      try {
        await context.reloadStaticAssets();
      } catch (error) {
        await writeStaticAssetsState(context.workdir, {
          mode: previous.mode,
          manifest: previous.manifest,
        }).catch((revertError) => {
          context.logger.error(`[boffin] could not restore static assets state: ${revertError.message}`);
        });
        throw error;
      }
    },
  });
}

async function handleUpdateGet(res, context) {
  const info = await context.inspectRepoUpdate();
  return sendJson(res, 200, {
    enabled: Boolean(info.enabled),
    updating: Boolean(context.updatePromise),
  });
}

async function handleUpdatePost(req, res, context) {
  const body = await readBody(req, res, SMALL_BODY_BYTES);
  if (body === undefined) {
    return undefined;
  }
  if (context.updatePromise) {
    return sendJson(res, 409, { error: UPDATE_IN_PROGRESS });
  }
  if (context.conversation.snapshot().busy) {
    return sendJson(res, 409, { error: 'The agent is still working on the previous message.' });
  }
  if (context.bundlePromise) {
    return sendJson(res, 409, { error: BUNDLE_IN_PROGRESS });
  }
  let outcome = null;
  let tracked;
  tracked = (async () => {
    outcome = await context.pullRepoUpdate();
    if (outcome.updated && outcome.rebuildBundle && context.staticAssetsState.mode === 'release') {
      await trackStaticAssetsChange(context, rebuildReleaseStaticAssets(context));
    }
    return outcome;
  })().finally(() => {
    if (context.updatePromise === tracked) {
      context.updatePromise = null;
    }
  });
  context.updatePromise = tracked;
  try {
    outcome = await tracked;
  } catch (error) {
    if (error instanceof UpdateError) {
      return sendJson(res, error.status, { error: error.message });
    }
    if (error instanceof BundleError) {
      // The tree already matches the fetch. Leaving this process up would
      // keep serving the previous server code.
      scheduleRepoRestart(res, context, outcome);
      return sendJson(res, 500, {
        error: error.message,
        restart: Boolean(outcome?.restart),
        head: outcome?.head ?? '',
      });
    }
    throw error;
  }
  scheduleRepoRestart(res, context, outcome);
  return sendJson(res, 200, {
    updated: Boolean(outcome.updated),
    restart: Boolean(outcome.restart),
    head: outcome.head ?? '',
  });
}

function scheduleRepoRestart(res, context, outcome) {
  if (!outcome?.restart || typeof context.onRestart !== 'function') {
    return;
  }
  res.once('finish', () => {
    context.onRestart();
  });
}

// Null means a symlink or other non-regular entry. ENOENT propagates to the caller.
async function readRegularFile(file) {
  let handle;
  try {
    handle = await fs.open(file, STATIC_OPEN_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return null;
    }
    return { body: await handle.readFile(), mtime: stat.mtime };
  } catch (error) {
    // ENXIO: a socket (or other node) cannot be opened as a file. Same answer as a symlink.
    if (error.code === 'ELOOP' || error.code === 'EISDIR' || error.code === 'ENOTDIR' || error.code === 'ENXIO') {
      return null;
    }
    throw error;
  } finally {
    await handle?.close();
  }
}

async function sendStatic(req, res, relativePath, { cache = 'no-cache', projectRoot = PROJECT_ROOT } = {}) {
  const file = path.join(projectRoot, relativePath);
  let opened;
  try {
    opened = await readRegularFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return sendJson(res, 404, { error: 'Not found.' });
    }
    throw error;
  }
  if (!opened) {
    return sendJson(res, 404, { error: 'Not found.' });
  }
  let { body, mtime: lastModified } = opened;
  if (path.extname(file) === '.html') {
    // Hash the body that is sent. A hash taken at startup from public/*.html
    // rejects a release copy, or a snippet filled in on this request.
    let html = body.toString('utf8');
    if (html.includes(THEME_INIT_MARKER)) {
      const scriptFile = path.join(projectRoot, 'public', 'theme-init.js');
      const snippet = await readRegularFile(scriptFile);
      if (!snippet) {
        return sendJson(res, 404, { error: 'Not found.' });
      }
      html = renderThemeInit(html, snippet.body.toString('utf8'));
      body = Buffer.from(html);
      if (snippet.mtime > lastModified) {
        lastModified = snippet.mtime;
      }
    }
    res.setHeader('Content-Security-Policy', contentSecurityPolicy(html));
  }
  sendBytes(req, res, 200, body, {
    contentType: CONTENT_TYPES.get(path.extname(file)) ?? 'application/octet-stream',
    cacheControl: cache === 'immutable' ? 'private, max-age=31536000, immutable' : 'no-cache',
    lastModified,
    validators: true,
  });
}

function sendBytes(req, res, status, body, { contentType, cacheControl, lastModified = null, validators = false, close = false }) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const etag = validators ? entityTag(bytes) : null;
  if (etag && req && isNotModified(req, etag, lastModified)) {
    const headers = {
      ETag: etag,
      'Cache-Control': cacheControl,
    };
    if (lastModified) {
      headers['Last-Modified'] = httpDate(lastModified);
    }
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const headers = {
    'Content-Type': contentType,
    'Content-Length': bytes.length,
    'Cache-Control': cacheControl,
  };
  if (etag) {
    headers.ETag = etag;
    if (lastModified) {
      headers['Last-Modified'] = httpDate(lastModified);
    }
  }
  if (close) {
    headers.Connection = 'close';
  }
  res.writeHead(status, headers);
  const payload = req?.method === 'HEAD' ? undefined : bytes;
  if (close) {
    res.end(payload, () => res.destroy());
  } else {
    res.end(payload);
  }
}
