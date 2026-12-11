import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AGY,
  CURSOR,
  DEFAULT_AGENT_BIN,
  DEFAULT_AGY_BIN,
  DEFAULT_AGY_MODEL,
  DEFAULT_CURSOR_MODEL,
  DEFAULT_GROK_BIN,
  DEFAULT_GROK_MODEL,
  DEFAULT_PI_BIN,
  DEFAULT_PI_MODEL,
  GROK,
  PI,
  findModel,
  parseAgents,
} from './backends.js';
import { isPublicHttpsRepoUrl, isValidRepoBranch } from './repo-update.js';

const KNOWN_KEYS = new Set([
  'host',
  'port',
  'model',
  'grok_model',
  'pi_model',
  'agy_model',
  'agents',
  'agent_bin',
  'grok_bin',
  'pi_bin',
  'agy_bin',
  'force',
  'username',
  'password',
  'state_file',
  'bun_bin',
  'repo_url',
  'repo_branch',
]);
const MIN_PASSWORD_LENGTH = 8;
const PLACEHOLDER_USERNAME = 'your-username';
const PLACEHOLDER_PASSWORD_PREFIX = 'replace-with-';
const DEFAULT_USERNAME = 'boffin';
export const DEFAULT_BUN_BIN = 'bun';
export const DEFAULT_REPO_BRANCH = 'main';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function loadConfig(workdirInput, env = process.env, { homedir = os.homedir } = {}) {
  if (env.BOFFIN_CONFIG?.trim()) {
    throw new ConfigError(
      'BOFFIN_CONFIG is no longer supported. Pass the workdir as the first argument. The config file is config.json in that directory.',
    );
  }
  if (env.BOFFIN_ACCESS_TOKEN?.trim()) {
    throw new ConfigError(
      'BOFFIN_ACCESS_TOKEN is no longer supported. Set BOFFIN_USERNAME and BOFFIN_PASSWORD instead.',
    );
  }

  const workdir = resolveWorkdir(workdirInput);
  ensureWorkdir(workdir);
  const configFile = path.join(workdir, 'config.json');
  let created = false;
  if (!fs.existsSync(configFile)) {
    const generated = defaultConfig(env);
    materialize(generated, workdir, env);
    try {
      writeConfigFile(configFile, generated);
      created = true;
    } catch (error) {
      if (error.code !== 'EEXIST') {
        throw new ConfigError(`Cannot create config file ${configFile}: ${error.message}`);
      }
    }
  }

  let raw = readConfigObject(configFile);
  let cursorMigrated = false;
  let configWriteError = null;
  const migrated = keepCursorBesideGrok(raw, env, homedir);
  if (migrated) {
    cursorMigrated = true;
    raw = migrated;
    try {
      replaceConfigFile(configFile, migrated);
    } catch (error) {
      // The process still starts from the rewritten settings. The file is
      // tried again on the next start.
      configWriteError = error.message;
    }
  }
  const config = materialize(raw, workdir, env);
  return Object.freeze({
    ...config,
    configFile,
    created,
    cursorMigrated,
    configWriteError,
    missingClis: missingEnabledClis(config, env),
  });
}

// Reads only bun_bin, so a build script beside the server never creates or validates config.json.
export function readBunBin(workdirInput) {
  const configFile = path.join(resolveWorkdir(workdirInput), 'config.json');
  if (!fs.existsSync(configFile)) {
    return DEFAULT_BUN_BIN;
  }
  return optionalString(readConfigObject(configFile), 'bun_bin', DEFAULT_BUN_BIN);
}

function defaultConfig(env) {
  return {
    host: '0.0.0.0',
    port: 8080,
    agents: [GROK],
    grok_model: DEFAULT_GROK_MODEL,
    grok_bin: DEFAULT_GROK_BIN,
    bun_bin: DEFAULT_BUN_BIN,
    force: true,
    username: env.BOFFIN_USERNAME?.trim() || DEFAULT_USERNAME,
    password: env.BOFFIN_PASSWORD || randomBytes(18).toString('base64url'),
    state_file: 'data/state.json',
  };
}

function materialize(raw, workdir, env) {
  if (Object.hasOwn(raw, 'access_token')) {
    throw new ConfigError(
      `access_token in ${path.join(workdir, 'config.json')} is no longer supported. Replace it with "username" and "password".`,
    );
  }
  if (Object.hasOwn(raw, 'workdir')) {
    throw new ConfigError(
      `workdir in ${path.join(workdir, 'config.json')} is no longer a setting. The config file's directory is the workdir.`,
    );
  }
  const unknown = Object.keys(raw).filter((key) => !KNOWN_KEYS.has(key));
  if (unknown.length > 0) {
    throw new ConfigError(`Unknown setting(s) in ${path.join(workdir, 'config.json')}: ${unknown.join(', ')}`);
  }

  const username = env.BOFFIN_USERNAME?.trim() || requiredString(raw, 'username');
  if (username.includes(':')) {
    throw new ConfigError('"username" must not contain a colon (it is sent as HTTP Basic authentication).');
  }
  if (username === PLACEHOLDER_USERNAME) {
    throw new ConfigError('username is still the placeholder from config.example.json. Replace it.');
  }

  const password = readPassword(raw, env);

  const cursorModel = optionalString(raw, 'model', DEFAULT_CURSOR_MODEL);
  const grokModel = optionalString(raw, 'grok_model', DEFAULT_GROK_MODEL);
  const piModel = optionalString(raw, 'pi_model', DEFAULT_PI_MODEL);
  const agyModel = optionalString(raw, 'agy_model', DEFAULT_AGY_MODEL);
  if (!findModel(CURSOR, cursorModel)) {
    throw new ConfigError(`"${cursorModel}" is not a Cursor model.`);
  }
  if (!findModel(GROK, grokModel)) {
    throw new ConfigError(`"${grokModel}" is not a first-party Grok model.`);
  }
  if (!findModel(PI, piModel)) {
    throw new ConfigError(`"${piModel}" is not "default" or a Pi provider/model id.`);
  }
  if (!findModel(AGY, agyModel)) {
    throw new ConfigError('"agy_model" must be "default" or an Agy model name or ID.');
  }
  const repoUrl = raw.repo_url === undefined ? null : requiredString(raw, 'repo_url');
  if (repoUrl !== null && !isPublicHttpsRepoUrl(repoUrl)) {
    throw new ConfigError('"repo_url" must be a public https:// repository URL without credentials.');
  }
  const repoBranch = optionalString(raw, 'repo_branch', DEFAULT_REPO_BRANCH);
  if (!isValidRepoBranch(repoBranch)) {
    throw new ConfigError('"repo_branch" is not a valid git branch name.');
  }

  return {
    host: optionalString(raw, 'host', '0.0.0.0'),
    port: optionalPort(raw, 'port', 8080),
    workdir,
    cursorModel,
    grokModel,
    piModel,
    agyModel,
    agents: readAgents(raw),
    agentBin: optionalString(raw, 'agent_bin', DEFAULT_AGENT_BIN),
    grokBin: optionalString(raw, 'grok_bin', DEFAULT_GROK_BIN),
    piBin: optionalString(raw, 'pi_bin', DEFAULT_PI_BIN),
    agyBin: optionalString(raw, 'agy_bin', DEFAULT_AGY_BIN),
    bunBin: optionalString(raw, 'bun_bin', DEFAULT_BUN_BIN),
    repoUrl,
    repoBranch,
    force: optionalBoolean(raw, 'force', true),
    username,
    password,
    stateFile: resolveAgainst(workdir, optionalString(raw, 'state_file', 'data/state.json')),
  };
}

function writeConfigFile(file, raw) {
  fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  fs.chmodSync(file, 0o600);
}

function replaceConfigFile(file, raw) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(raw, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  const fd = fs.openSync(temp, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

// An Update click restarts into this process. The old file is still on disk
// because config.json is gitignored. Keep Cursor for the conversation that is
// already on it, and put Grok first so a new chat has a selectable default.
function keepCursorBesideGrok(raw, env, homedir) {
  const hadModel = Object.hasOwn(raw, 'model');
  const hadAgentBin = Object.hasOwn(raw, 'agent_bin');
  const hadCursor = Array.isArray(raw.agents) && raw.agents.includes(CURSOR);
  if (!hadModel && !hadAgentBin && !hadCursor) {
    return null;
  }
  const source = parseAgents(raw.agents);
  if (!source) {
    return null;
  }
  const next = { ...raw, agents: [GROK, ...source.filter((id) => id !== GROK && id !== CURSOR), CURSOR] };
  pointGrokBinAtUserInstall(next, env, homedir);
  return JSON.stringify(next) === JSON.stringify(raw) ? null : next;
}

function pointGrokBinAtUserInstall(raw, env, homedir) {
  const agents = Array.isArray(raw.agents) ? raw.agents : [GROK];
  if (!agents.includes(GROK)) {
    return;
  }
  const configured = typeof raw.grok_bin === 'string' && raw.grok_bin.trim() ? raw.grok_bin.trim() : DEFAULT_GROK_BIN;
  if (commandAvailable(configured, env)) {
    return;
  }
  const installed = path.join(homedir(), '.grok', 'bin', 'grok');
  if (commandAvailable(installed, env)) {
    raw.grok_bin = installed;
  }
}

function missingEnabledClis(config, env) {
  const missing = [];
  if (config.agents.includes(GROK) && !commandAvailable(config.grokBin, env)) {
    missing.push(GROK);
  }
  if (config.agents.includes(PI) && !commandAvailable(config.piBin, env)) {
    missing.push(PI);
  }
  if (config.agents.includes(AGY) && !commandAvailable(config.agyBin, env)) {
    missing.push(AGY);
  }
  if (config.agents.includes(CURSOR) && !commandAvailable(config.agentBin, env)) {
    missing.push(CURSOR);
  }
  return missing;
}

function commandAvailable(bin, env) {
  if (bin.includes('/') || bin.includes('\\')) {
    return isExecutable(bin);
  }
  return (env.PATH ?? '').split(path.delimiter).some((dir) => dir && isExecutable(path.join(dir, bin)));
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readConfigObject(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new ConfigError(`Cannot read config file ${file}: ${error.message}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Config file ${file} is not valid JSON: ${error.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${file} must contain a JSON object.`);
  }
  return parsed;
}

function requiredString(raw, key) {
  const value = raw[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError(`"${key}" must be a non-empty string.`);
  }
  return value.trim();
}

function readPassword(raw, env) {
  let password;
  if (env.BOFFIN_PASSWORD) {
    password = env.BOFFIN_PASSWORD;
  } else if (raw.password === undefined) {
    return null;
  } else {
    password = requiredSecret(raw, 'password');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ConfigError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
  if (password.startsWith(PLACEHOLDER_PASSWORD_PREFIX)) {
    throw new ConfigError('password is still the placeholder from config.example.json. Replace it.');
  }
  return password;
}

function requiredSecret(raw, key) {
  const value = raw[key];
  if (typeof value !== 'string' || value === '') {
    throw new ConfigError(`"${key}" must be a non-empty string.`);
  }
  return value;
}

function readAgents(raw) {
  if (raw.agents === undefined) {
    return [GROK];
  }
  const ids = parseAgents(raw.agents);
  if (!ids) {
    throw new ConfigError('"agents" must be a non-empty array of "grok", "pi", "agy", and/or "cursor".');
  }
  return ids;
}

function optionalString(raw, key, fallback) {
  return raw[key] === undefined ? fallback : requiredString(raw, key);
}

function optionalBoolean(raw, key, fallback) {
  if (raw[key] === undefined) {
    return fallback;
  }
  if (typeof raw[key] !== 'boolean') {
    throw new ConfigError(`"${key}" must be true or false.`);
  }
  return raw[key];
}

function optionalPort(raw, key, fallback) {
  const value = raw[key] === undefined ? fallback : raw[key];
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ConfigError(`"${key}" must be a port number between 1 and 65535.`);
  }
  return value;
}

function resolveWorkdir(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ConfigError('workdir must be a non-empty string.');
  }
  const expanded = value === '~' || value.startsWith('~/') ? path.join(os.homedir(), value.slice(1)) : value.trim();
  return path.resolve(expanded);
}

function resolveAgainst(baseDir, value) {
  const expanded = value === '~' || value.startsWith('~/') ? path.join(os.homedir(), value.slice(1)) : value;
  return path.resolve(baseDir, expanded);
}

function ensureWorkdir(target) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new ConfigError(`Cannot access workdir ${target}: ${error.message}`);
    }
    try {
      fs.mkdirSync(target, { recursive: true });
    } catch (mkdirError) {
      throw new ConfigError(`Cannot create workdir ${target}: ${mkdirError.message}`);
    }
    return;
  }
  if (!stat.isDirectory()) {
    throw new ConfigError(`workdir is not a directory: ${target}`);
  }
}
