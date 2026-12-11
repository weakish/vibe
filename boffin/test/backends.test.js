import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_AGY_MODEL,
  DEFAULT_GROK_MODEL,
  DEFAULT_PI_MODEL,
  buildAgyArgs,
  buildCursorArgs,
  buildGrokArgs,
  buildPiArgs,
  catalogFor,
  findModel,
  normalizeAgyEffort,
  normalizePiThinking,
  parseAgents,
  readAgyDefaults,
  readPiDefaults,
  resolveBackends,
  spawnPlan,
} from '../src/backends.js';

test('parses enabled agents and ignores duplicates', () => {
  assert.deepEqual(parseAgents(undefined), ['grok']);
  assert.deepEqual(parseAgents(['grok']), ['grok']);
  assert.deepEqual(parseAgents(['pi']), ['pi']);
  assert.deepEqual(parseAgents(['agy']), ['agy']);
  assert.deepEqual(parseAgents(['cursor']), ['cursor']);
  assert.deepEqual(parseAgents(['grok', 'pi', 'agy', 'grok']), ['grok', 'pi', 'agy']);
  assert.deepEqual(parseAgents(['cursor', 'grok', 'cursor']), ['cursor', 'grok']);
  assert.equal(parseAgents([]), null);
  assert.equal(parseAgents(['both']), null);
  assert.equal(parseAgents(['opencode']), null);
});

test('lists first-party models for the enabled agents', () => {
  const backends = resolveBackends({ agents: ['grok', 'pi'] });
  const catalog = catalogFor(backends);
  assert.deepEqual(
    catalog.map((entry) => entry.id),
    ['grok', 'pi'],
  );
  assert.equal(catalog[0].defaultModel, DEFAULT_GROK_MODEL);
  assert.ok(catalog[0].models.some((entry) => entry.id === DEFAULT_GROK_MODEL));
  assert.equal(catalog[1].defaultModel, DEFAULT_PI_MODEL);
  assert.deepEqual(catalog[1].models, [{ id: DEFAULT_PI_MODEL, label: 'Pi default' }]);
});

test('accepts default or any provider/model for Pi and adds it to the catalog', () => {
  const model = 'openrouter/anthropic/claude-sonnet-5.5:high';
  const backends = resolveBackends({ agents: ['pi'], piModel: model });
  assert.equal(findModel('pi', DEFAULT_PI_MODEL).cli, null);
  assert.equal(findModel('pi', model).cli, model);
  for (const id of [
    'amazon-bedrock/amazon.nova-lite-v1:0',
    'cloudflare-workers-ai/@cf/meta/llama-3.1-8b-instruct',
    'verbose/~openai/gpt-sol-latest',
  ]) {
    assert.equal(findModel('pi', id).cli, id);
  }
  assert.equal(findModel('pi', 'not-a-model'), null);
  const [entry] = catalogFor(backends);
  assert.equal(entry.defaultModel, model);
  assert.ok(entry.models.some((candidate) => candidate.id === model));
});

test('catalog default follows the configured model, not catalog order', () => {
  const backends = resolveBackends({ agents: ['grok'], grokModel: 'grok-4.6' });
  assert.equal(catalogFor(backends)[0].defaultModel, 'grok-4.6');
  assert.equal(catalogFor(backends)[0].models[0].id, DEFAULT_GROK_MODEL);
});

test('builds Grok single-turn arguments with effort and always-approve', () => {
  const args = buildGrokArgs({
    spec: { cli: 'grok-4.7', effort: 'high' },
    force: true,
    resumeId: 'sess-9',
    prompt: 'hi',
    cwd: '/srv/boffin',
  });
  assert.deepEqual(args, [
    '--output-format',
    'streaming-json',
    '--cwd',
    '/srv/boffin',
    '--model',
    'grok-4.7',
    '--reasoning-effort',
    'high',
    '--always-approve',
    '--resume',
    'sess-9',
    '--single=hi',
  ]);
});

test('passes a leading-dash Grok prompt as the --single value', () => {
  const args = buildGrokArgs({
    spec: { cli: 'grok-4.5' },
    force: false,
    prompt: '-n hi',
    cwd: '/tmp',
  });
  assert.ok(args.includes('--single=-n hi'));
  assert.ok(!args.includes('--include-partial-messages'));
});

test('builds Cursor print-mode arguments and resumes the chat', () => {
  assert.deepEqual(
    buildCursorArgs({
      spec: { cli: 'composer-2.5' },
      force: true,
      resumeId: 'cursor-chat',
      prompt: 'hi',
      imagePaths: ['/tmp/a.png'],
    }),
    [
      '--print',
      '--output-format',
      'stream-json',
      '--stream-partial-output',
      '--trust',
      '--model',
      'composer-2.5',
      '--force',
      '--resume',
      'cursor-chat',
      '--image',
      '/tmp/a.png',
      '--',
      'hi',
    ],
  );
  const plan = spawnPlan({
    agent: 'cursor',
    model: 'composer-2.5',
    force: true,
    resumeId: 'cursor-chat',
    prompt: 'hi',
    imagePaths: ['/tmp/a.png'],
    cwd: '/tmp',
  });
  assert.equal(plan.binKey, 'cursor');
  assert.ok(plan.args.includes('--image'));
  const backends = resolveBackends({ agents: ['grok', 'cursor'], agentBin: '/bin/agent' });
  assert.equal(backends.bins.cursor, '/bin/agent');
  assert.equal(backends.defaults.cursor, 'composer-2.5');
  const catalog = catalogFor(backends);
  assert.equal(catalog[0].newChat, true);
  assert.equal(catalog[1].newChat, false);
});

test('does not pass image flags to Grok', () => {
  const plan = spawnPlan({
    agent: 'grok',
    model: DEFAULT_GROK_MODEL,
    force: true,
    resumeId: null,
    prompt: 'look',
    imagePaths: ['/tmp/a.png'],
    cwd: '/tmp',
  });
  assert.equal(plan.binKey, 'grok');
  assert.ok(!plan.args.includes('--image'));
});

test('builds Pi json-mode arguments with session-id and @image files', () => {
  assert.deepEqual(
    buildPiArgs({
      spec: { cli: 'openai/gpt-5.6:high' },
      resumeId: 'sess-123',
      prompt: '-n hi',
      imagePaths: ['/tmp/a.png'],
    }),
    ['--mode', 'json', '--approve', '--model', 'openai/gpt-5.6:high', '--session-id', 'sess-123', '--', '@/tmp/a.png', '-n hi'],
  );
});

test('omits --model for Pi default and escapes a leading-@ prompt', () => {
  const plan = spawnPlan({
    agent: 'pi',
    model: DEFAULT_PI_MODEL,
    force: true,
    resumeId: null,
    prompt: '@note hi',
    imagePaths: [],
    cwd: '/tmp',
  });
  assert.equal(plan.binKey, 'pi');
  assert.deepEqual(plan.args, ['--mode', 'json', '--approve', '--', ' @note hi']);
});

test('normalizes Pi thinking effort and passes --thinking when set', () => {
  assert.equal(normalizePiThinking(undefined), null);
  assert.equal(normalizePiThinking(null), null);
  assert.equal(normalizePiThinking('   '), null);
  assert.equal(normalizePiThinking(' HIGH '), 'high');
  assert.equal(normalizePiThinking('extreme'), undefined);

  const defaultModelWithThinking = spawnPlan({
    agent: 'pi',
    model: DEFAULT_PI_MODEL,
    thinking: 'high',
    resumeId: null,
    prompt: 'hi',
    imagePaths: [],
    cwd: '/tmp',
  });
  assert.deepEqual(defaultModelWithThinking.args, ['--mode', 'json', '--approve', '--thinking', 'high', '--', 'hi']);

  const namedModelWithThinking = spawnPlan({
    agent: 'pi',
    model: 'opencode-go/beam-free',
    thinking: 'medium',
    resumeId: null,
    prompt: 'hi',
    imagePaths: [],
    cwd: '/tmp',
  });
  assert.deepEqual(namedModelWithThinking.args, [
    '--mode',
    'json',
    '--approve',
    '--model',
    'opencode-go/beam-free',
    '--thinking',
    'medium',
    '--',
    'hi',
  ]);
});

test('reads Pi default model and thinking effort from global and project settings', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-pi-defaults-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const workdir = path.join(root, 'repo');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(workdir, '.pi'), { recursive: true });

  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), { model: '', thinking: '' });

  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    JSON.stringify({
      defaultProvider: 'opencode-go',
      defaultModel: 'iceman-contributor-free',
      defaultThinkingLevel: 'high',
    }),
  );
  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), {
    model: 'opencode-go/iceman-contributor-free',
    thinking: 'high',
  });

  fs.writeFileSync(
    path.join(workdir, '.pi', 'settings.json'),
    JSON.stringify({ defaultModel: 'beam-free', defaultThinkingLevel: 'medium' }),
  );
  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), {
    model: 'opencode-go/beam-free',
    thinking: 'medium',
  });
});

test('joins a slashed Pi model id and prefers that model\'s thinking level', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-pi-defaults-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const agentDir = path.join(root, 'agent');
  const workdir = path.join(root, 'repo');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(workdir, '.pi'), { recursive: true });
  const modelId = '@cf/meta/llama-3.1-8b-instruct';
  const fullModel = `cloudflare-workers-ai/${modelId}`;

  fs.writeFileSync(
    path.join(agentDir, 'settings.json'),
    `\ufeff${JSON.stringify({
      defaultProvider: 'cloudflare-workers-ai',
      defaultModel: modelId,
      defaultThinkingLevel: 'high',
      modelThinkingLevels: {
        [fullModel]: 'low',
        'opencode-go/beam-free': 'xhigh',
      },
    })}`,
  );
  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), {
    model: fullModel,
    thinking: 'low',
  });

  fs.writeFileSync(
    path.join(workdir, '.pi', 'settings.json'),
    JSON.stringify({
      defaultProvider: '',
      modelThinkingLevels: { 'opencode-go/beam-free': 'extreme' },
    }),
  );
  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), {
    model: modelId,
    thinking: 'high',
  });

  fs.writeFileSync(path.join(agentDir, 'settings.json'), '{');
  fs.writeFileSync(
    path.join(workdir, '.pi', 'settings.json'),
    JSON.stringify({ defaultProvider: 'opencode-go', defaultModel: 'beam-free', defaultThinkingLevel: 'medium' }),
  );
  assert.deepEqual(readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }), {
    model: 'opencode-go/beam-free',
    thinking: 'medium',
  });

  fs.rmSync(path.join(agentDir, 'settings.json'));
  fs.mkdirSync(path.join(agentDir, 'settings.json'));
  assert.throws(
    () => readPiDefaults(workdir, { PI_CODING_AGENT_DIR: agentDir }),
    (error) => error.code === 'EISDIR',
  );
});

test('accepts Agy model names and ids and adds the configured default to the catalog', () => {
  const model = 'gemini-4-neon-medium';
  const backends = resolveBackends({ agents: ['agy'], agyModel: model });
  assert.equal(findModel('agy', DEFAULT_AGY_MODEL).cli, null);
  assert.equal(findModel('agy', model).cli, model);
  assert.equal(findModel('agy', 'claude-opus-5-5-high').cli, 'claude-opus-5-5-high');
  assert.equal(findModel('agy', 'provider/custom:v1').cli, 'provider/custom:v1');
  assert.equal(findModel('agy', 'Gemini 4 Hydrogen (High)').cli, 'Gemini 4 Hydrogen (High)');
  assert.equal(findModel('agy', '-bad-flag'), null);
  assert.equal(findModel('agy', 'model\n'), null);
  assert.equal(findModel('agy', 'model\0name'), null);
  const [entry] = catalogFor(backends);
  assert.equal(entry.defaultModel, model);
  assert.ok(entry.models.some((candidate) => candidate.id === model));
});

test('builds Agy stream-json arguments with effort, permissions bypass, and resume', () => {
  assert.deepEqual(
    buildAgyArgs({
      spec: { cli: 'gemini-4-hydrogen' },
      thinking: 'high',
      force: true,
      resumeId: 'conv-42',
      prompt: '-n hi',
    }),
    [
      '--output-format',
      'stream-json',
      '--model',
      'gemini-4-hydrogen',
      '--effort',
      'high',
      '--dangerously-skip-permissions',
      '--resume',
      'conv-42',
      '--print=-n hi',
    ],
  );

  const defaultPlan = spawnPlan({
    agent: 'agy',
    model: DEFAULT_AGY_MODEL,
    force: false,
    resumeId: null,
    prompt: 'hello',
    imagePaths: ['/tmp/a.png'],
    cwd: '/tmp',
  });
  assert.equal(defaultPlan.binKey, 'agy');
  assert.deepEqual(defaultPlan.args, ['--output-format', 'stream-json', '--print=hello']);
});

test('normalizes Agy effort levels', () => {
  assert.equal(normalizeAgyEffort(undefined), null);
  assert.equal(normalizeAgyEffort(null), null);
  assert.equal(normalizeAgyEffort('  '), null);
  assert.equal(normalizeAgyEffort(' NONE '), 'none');
  assert.equal(normalizeAgyEffort('XHigh'), 'xhigh');
  assert.equal(normalizeAgyEffort('off'), undefined);
  assert.equal(normalizeAgyEffort('minimal'), undefined);
  assert.equal(normalizeAgyEffort('extreme'), undefined);
});

test('reads Agy default model and effort from settings.json', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-agy-defaults-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const settingsFile = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');

  assert.deepEqual(readAgyDefaults({ homedir: () => home }), { model: '', thinking: '' });

  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify({ model: 'Gemini 4 Neon (Medium)' }));
  assert.deepEqual(readAgyDefaults({ homedir: () => home }), {
    model: 'Gemini 4 Neon (Medium)',
    thinking: 'medium',
  });

  fs.writeFileSync(settingsFile, JSON.stringify({ model: 'Orchestrator (Neon)' }));
  assert.deepEqual(readAgyDefaults({ homedir: () => home }), { model: 'Orchestrator (Neon)', thinking: '' });

  fs.writeFileSync(settingsFile, '{');
  assert.deepEqual(readAgyDefaults({ homedir: () => home }), { model: '', thinking: '' });

  fs.rmSync(settingsFile);
  fs.mkdirSync(settingsFile);
  assert.throws(
    () => readAgyDefaults({ homedir: () => home }),
    (error) => error.code === 'EISDIR',
  );
});
