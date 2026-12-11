import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, loadConfig, readBunBin } from '../src/config.js';

const USER = 'tester';
const PASS = 'correct-horse';

function tempWorkdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-config-'));
}

function writeConfig(overrides = {}) {
  const workdir = tempWorkdir();
  const base = { username: USER, password: PASS };
  fs.writeFileSync(path.join(workdir, 'config.json'), JSON.stringify({ ...base, ...overrides }));
  return workdir;
}

test('reads only bun_bin, without creating or validating config.json', () => {
  const missing = tempWorkdir();
  assert.equal(readBunBin(missing), 'bun');
  assert.equal(fs.existsSync(path.join(missing, 'config.json')), false);

  const workdir = writeConfig({ bun_bin: '/home/boffin/.bun/bin/bun' });
  assert.equal(readBunBin(workdir), '/home/boffin/.bun/bin/bun');
  fs.writeFileSync(path.join(workdir, 'config.json'), JSON.stringify({ unknown_key: 1 }));
  assert.equal(readBunBin(workdir), 'bun');
});

test('applies defaults and resolves paths relative to the workdir', () => {
  const workdir = writeConfig({ state_file: 'state/chat.json' });
  const config = loadConfig(workdir, {});

  assert.equal(config.workdir, workdir);
  assert.equal(config.configFile, path.join(workdir, 'config.json'));
  assert.equal(config.created, false);
  assert.equal(config.stateFile, path.join(workdir, 'state/chat.json'));
  assert.deepEqual(config.agents, ['grok']);
  assert.equal(config.grokModel, 'grok-4.7/high');
  assert.equal(config.piModel, 'default');
  assert.equal(config.grokBin, 'grok');
  assert.equal(config.piBin, 'pi');
  assert.equal(config.bunBin, 'bun');
  assert.equal(config.repoUrl, null);
  assert.equal(config.repoBranch, 'main');
  assert.equal(config.force, true);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.port, 8080);
  assert.equal(config.username, USER);
  assert.equal(config.password, PASS);
});

test('BOFFIN_USERNAME and BOFFIN_PASSWORD override the file', () => {
  const workdir = writeConfig();
  const config = loadConfig(workdir, { BOFFIN_USERNAME: 'from-env', BOFFIN_PASSWORD: 'env-secret' });
  assert.equal(config.username, 'from-env');
  assert.equal(config.password, 'env-secret');
});

test('writes a config in the workdir when it is missing', () => {
  const workdir = tempWorkdir();
  const config = loadConfig(workdir, {});
  const file = path.join(workdir, 'config.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));

  assert.equal(config.created, true);
  assert.equal(config.configFile, file);
  assert.deepEqual(saved.agents, ['grok']);
  assert.equal(saved.grok_model, 'grok-4.7/high');
  assert.equal(saved.grok_bin, 'grok');
  assert.equal(saved.username, 'boffin');
  assert.equal(saved.password, config.password);
  assert.ok(saved.password.length >= 8);
  assert.equal(saved.state_file, 'data/state.json');
  assert.equal(saved.bun_bin, 'bun');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const again = loadConfig(workdir, {});
  assert.equal(again.created, false);
  assert.equal(again.password, saved.password);
});

test('stores env credentials in a generated config', () => {
  const workdir = tempWorkdir();
  const config = loadConfig(workdir, { BOFFIN_USERNAME: 'from-env', BOFFIN_PASSWORD: 'env-secret' });
  const saved = JSON.parse(fs.readFileSync(config.configFile, 'utf8'));
  assert.equal(saved.username, 'from-env');
  assert.equal(saved.password, 'env-secret');
});

test('creates a missing workdir, then writes its config', () => {
  const parent = tempWorkdir();
  const workdir = path.join(parent, 'projects', 'empty');
  const config = loadConfig(workdir, {});
  assert.equal(config.workdir, workdir);
  assert.equal(config.created, true);
  assert.equal(fs.statSync(path.join(workdir, 'config.json')).isFile(), true);
});

test('rejects a workdir that is a file', () => {
  const parent = tempWorkdir();
  const file = path.join(parent, 'not-a-dir');
  fs.writeFileSync(file, 'x');
  assert.throws(() => loadConfig(file, {}), /not a directory/);
});

test('rejects unknown keys so typos are not silently ignored', () => {
  const workdir = writeConfig({ workdr: 'repo' });
  assert.throws(() => loadConfig(workdir, {}), /Unknown setting\(s\).*workdr/);
});

test('rejects a workdir setting inside the config file', () => {
  const workdir = writeConfig({ workdir: '/somewhere' });
  assert.throws(() => loadConfig(workdir, {}), /no longer a setting/);
});

test('rejects leftover access_token with a migration hint', () => {
  const workdir = writeConfig({ access_token: 'x'.repeat(24) });
  assert.throws(() => loadConfig(workdir, {}), /username.*password/);
});

test('rejects leftover BOFFIN_ACCESS_TOKEN with a migration hint', () => {
  const workdir = writeConfig();
  assert.throws(() => loadConfig(workdir, { BOFFIN_ACCESS_TOKEN: 'x'.repeat(24) }), /BOFFIN_USERNAME/);
  assert.equal(loadConfig(workdir, { BOFFIN_ACCESS_TOKEN: '   ' }).username, USER);
});

test('rejects leftover BOFFIN_CONFIG with a migration hint', () => {
  const workdir = writeConfig();
  assert.throws(() => loadConfig(workdir, { BOFFIN_CONFIG: '/old/config.json' }), /first argument/);
});

test('defaults agents to grok and accepts grok, pi, or both', () => {
  const workdir = writeConfig();
  assert.deepEqual(loadConfig(workdir, {}).agents, ['grok']);
  assert.equal(loadConfig(workdir, {}).grokModel, 'grok-4.7/high');
  assert.equal(loadConfig(workdir, {}).piModel, 'default');
  assert.equal(loadConfig(workdir, {}).grokBin, 'grok');
  assert.equal(loadConfig(workdir, {}).piBin, 'pi');

  const all = writeConfig({ agents: ['grok', 'pi'], pi_model: 'openai/gpt-5.6:high', pi_bin: '/usr/local/bin/pi' });
  const loaded = loadConfig(all, {});
  assert.deepEqual(loaded.agents, ['grok', 'pi']);
  assert.equal(loaded.piModel, 'openai/gpt-5.6:high');
  assert.equal(loaded.piBin, '/usr/local/bin/pi');
});

test('rewrites a Cursor config so startup still succeeds', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-home-'));
  const workdir = writeConfig({
    model: 'composer-2.5',
    agent_bin: 'agent',
    agents: ['cursor'],
    host: '127.0.0.1',
  });
  const env = { PATH: '' };
  const options = { homedir: () => home };
  const config = loadConfig(workdir, env, options);

  assert.equal(config.cursorMigrated, true);
  assert.equal(config.configWriteError, null);
  assert.deepEqual(config.agents, ['grok', 'cursor']);
  assert.equal(config.cursorModel, 'composer-2.5');
  assert.equal(config.agentBin, 'agent');
  assert.equal(config.grokBin, 'grok');
  assert.deepEqual(config.missingClis, ['grok', 'cursor']);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.password, PASS);

  const saved = JSON.parse(fs.readFileSync(config.configFile, 'utf8'));
  assert.equal(saved.model, 'composer-2.5');
  assert.equal(saved.agent_bin, 'agent');
  assert.deepEqual(saved.agents, ['grok', 'cursor']);
  assert.equal(saved.password, PASS);
  assert.equal(saved.host, '127.0.0.1');
  assert.equal(fs.statSync(config.configFile).mode & 0o777, 0o600);

  const again = loadConfig(workdir, env, options);
  assert.equal(again.cursorMigrated, false);
  assert.equal(again.password, PASS);
});

test('keeps Pi when Cursor was one of two agents', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-home-'));
  const workdir = writeConfig({
    model: 'composer-2.5',
    agent_bin: '/usr/bin/agent',
    agents: ['cursor', 'pi'],
    pi_bin: process.execPath,
  });
  const config = loadConfig(workdir, { PATH: '' }, { homedir: () => home });
  assert.deepEqual(config.agents, ['grok', 'pi', 'cursor']);
  assert.equal(config.cursorModel, 'composer-2.5');
  assert.equal(config.agentBin, '/usr/bin/agent');
  assert.deepEqual(config.missingClis, ['grok', 'cursor']);
  assert.equal(config.piBin, process.execPath);
  const saved = JSON.parse(fs.readFileSync(config.configFile, 'utf8'));
  assert.deepEqual(saved.agents, ['grok', 'pi', 'cursor']);
  assert.equal(saved.model, 'composer-2.5');
  assert.equal(saved.agent_bin, '/usr/bin/agent');
  assert.equal(Object.hasOwn(saved, 'grok_bin'), false);
});

test('uses the account Grok install when the command is not on PATH', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-home-'));
  const bin = path.join(home, '.grok', 'bin', 'grok');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, '#!/bin/sh\n');
  fs.chmodSync(bin, 0o755);
  const workdir = writeConfig({ agents: ['cursor'], model: 'composer-2.5' });
  const config = loadConfig(workdir, { PATH: '' }, { homedir: () => home });
  assert.equal(config.grokBin, bin);
  assert.equal(config.cursorModel, 'composer-2.5');
  assert.deepEqual(config.agents, ['grok', 'cursor']);
  assert.deepEqual(config.missingClis, ['cursor']);
  const saved = JSON.parse(fs.readFileSync(config.configFile, 'utf8'));
  assert.equal(saved.grok_bin, bin);
  assert.equal(saved.model, 'composer-2.5');
  assert.deepEqual(saved.agents, ['grok', 'cursor']);
});

test('does not rewrite a Grok config or point grok_bin at the account install', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-home-'));
  const bin = path.join(home, '.grok', 'bin', 'grok');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, '#!/bin/sh\n');
  fs.chmodSync(bin, 0o755);
  const workdir = writeConfig({ agents: ['grok'] });
  const config = loadConfig(workdir, { PATH: '' }, { homedir: () => home });
  assert.equal(config.cursorMigrated, false);
  assert.deepEqual(config.agents, ['grok']);
  assert.equal(config.grokBin, 'grok');
  assert.deepEqual(config.missingClis, ['grok']);
  const saved = JSON.parse(fs.readFileSync(config.configFile, 'utf8'));
  assert.equal(Object.hasOwn(saved, 'grok_bin'), false);
  assert.equal(Object.hasOwn(saved, 'model'), false);
});

test('rejects unknown agents and third-party models', () => {
  assert.throws(() => loadConfig(writeConfig({ agents: ['both'] }), {}), /"agents" must be/);
  assert.throws(() => loadConfig(writeConfig({ agents: ['opencode'] }), {}), /"agents" must be/);
  assert.throws(() => loadConfig(writeConfig({ grok_model: 'mystery' }), {}), /first-party Grok model/);
  assert.throws(() => loadConfig(writeConfig({ pi_model: 'mystery' }), {}), /Pi provider\/model id/);
  assert.throws(() => loadConfig(writeConfig({ agy_model: '-bad' }), {}), /Agy model name or ID/);
});

test('does not rewrite invalid agents in a legacy Cursor config', () => {
  for (const agents of [[], 'cursor', null, ['cursor', 'unknown']]) {
    const workdir = writeConfig({ model: 'composer-2.5', agents });
    const file = path.join(workdir, 'config.json');
    const original = fs.readFileSync(file, 'utf8');
    assert.throws(() => loadConfig(workdir, {}), /"agents" must be/);
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  }
});

test('rejects usernames that contain a colon', () => {
  const workdir = writeConfig({ username: 'alice:bob' });
  assert.throws(() => loadConfig(workdir, {}), /must not contain a colon/);
});

test('rejects passwords that are too short', () => {
  const workdir = writeConfig({ password: 'short' });
  assert.throws(() => loadConfig(workdir, {}), /at least 8 characters/);
});

test('rejects placeholder credentials copied from config.example.json', () => {
  assert.throws(() => loadConfig(writeConfig({ username: 'your-username' }), {}), /still the placeholder/);
  assert.throws(() => loadConfig(writeConfig({ password: 'replace-with-a-strong-password' }), {}), /still the placeholder/);
});

test('keeps password whitespace that is not an empty string', () => {
  const workdir = writeConfig({ password: ' padded-secret ' });
  const config = loadConfig(workdir, {});
  assert.equal(config.password, ' padded-secret ');
});

test('allows omitting password from config.json while still validating explicit values', () => {
  const workdir = writeConfig({ password: undefined });
  assert.equal(loadConfig(workdir, {}).password, null);
  assert.equal(loadConfig(workdir, { BOFFIN_PASSWORD: 'env-secret' }).password, 'env-secret');
  assert.throws(() => loadConfig(workdir, { BOFFIN_PASSWORD: 'short' }), /at least 8 characters/);

  assert.throws(() => loadConfig(writeConfig({ password: '' }), {}), ConfigError);
  assert.throws(() => loadConfig(writeConfig({ password: null }), {}), ConfigError);
  assert.throws(() => loadConfig(writeConfig({ password: 12345678 }), {}), ConfigError);
});

test('validates port and force types', () => {
  assert.throws(() => loadConfig(writeConfig({ port: 70000 }), {}), /port number/);
  assert.throws(() => loadConfig(writeConfig({ force: 'yes' }), {}), /true or false/);
});

test('validates optional repo_url and repo_branch settings', () => {
  const workdir = writeConfig({
    repo_url: 'https://origin.cursor.com/weakish/vibe.git',
    repo_branch: 'release/1.0',
  });
  const config = loadConfig(workdir, {});
  assert.equal(config.repoUrl, 'https://origin.cursor.com/weakish/vibe.git');
  assert.equal(config.repoBranch, 'release/1.0');

  assert.throws(
    () => loadConfig(writeConfig({ repo_url: 'git@github.com:weakish/vibe.git' }), {}),
    /public https:\/\/ repository URL/,
  );
  assert.throws(
    () => loadConfig(writeConfig({ repo_url: 'https://token@origin.cursor.com/weakish/vibe.git' }), {}),
    /public https:\/\/ repository URL/,
  );
  assert.throws(
    () => loadConfig(writeConfig({ repo_branch: '-bad' }), {}),
    /valid git branch name/,
  );
});

test('accepts agy agent, agy_model, and agy_bin and preserves agy during Cursor migration', () => {
  const workdir = writeConfig({
    agents: ['agy'],
    agy_model: 'Gemini 4 Neon (Medium)',
    agy_bin: process.execPath,
  });
  const config = loadConfig(workdir, { PATH: '' });
  assert.deepEqual(config.agents, ['agy']);
  assert.equal(config.agyModel, 'Gemini 4 Neon (Medium)');
  assert.equal(config.agyBin, process.execPath);
  assert.deepEqual(config.missingClis, []);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'boffin-home-'));
  const migratedDir = writeConfig({
    model: 'composer-2.5',
    agents: ['cursor', 'agy', 'agy'],
    agy_bin: process.execPath,
  });
  const migrated = loadConfig(migratedDir, { PATH: '' }, { homedir: () => home });
  assert.deepEqual(migrated.agents, ['grok', 'agy', 'cursor']);
  assert.deepEqual(migrated.missingClis, ['grok', 'cursor']);
  const saved = JSON.parse(fs.readFileSync(migrated.configFile, 'utf8'));
  assert.deepEqual(saved.agents, ['grok', 'agy', 'cursor']);
});
