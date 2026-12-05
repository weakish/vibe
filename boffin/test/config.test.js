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

test('rejects the Cursor CLI settings', () => {
  assert.throws(() => loadConfig(writeConfig({ model: 'composer-2.5' }), {}), /model and agent_bin are no longer supported/);
  assert.throws(() => loadConfig(writeConfig({ agent_bin: 'agent' }), {}), /model and agent_bin are no longer supported/);
  assert.throws(() => loadConfig(writeConfig({ agents: ['cursor'] }), {}), /"cursor" is no longer an agent/);
});

test('rejects unknown agents and third-party models', () => {
  assert.throws(() => loadConfig(writeConfig({ agents: ['both'] }), {}), /"agents" must be/);
  assert.throws(() => loadConfig(writeConfig({ agents: ['opencode'] }), {}), /"agents" must be/);
  assert.throws(() => loadConfig(writeConfig({ grok_model: 'mystery' }), {}), /first-party Grok model/);
  assert.throws(() => loadConfig(writeConfig({ pi_model: 'mystery' }), {}), /Pi provider\/model id/);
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
