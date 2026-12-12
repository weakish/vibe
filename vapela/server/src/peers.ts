import { ed25519 } from "@noble/curves/ed25519.js";
import {
  decodeBase64Url,
  hexToBytes,
  isAlgorithmID,
  isHTTPSURL,
  KEM_PUBLIC_KEY_SIZES,
  matchesInlineEd25519Key,
  validateDMEncryptionPublicKey,
} from "./dm-crypto.ts";
import {
  collapseHorizontalWSOutsideStrings,
  DEFAULT_MAX_FEED_UPLOAD_BYTES,
  readBodyBytesLimited,
  STELA_V1_HEADER_RE,
  trimStelaLine,
  validateFeedUpload,
} from "./feed.ts";
import {
  canonicalBase64UrlByteLength,
  KEY_ID_RE,
  readJSONString,
  skipWS,
} from "./inbox.ts";

export interface PeerSigningKey {
  id: string;
  pub: Uint8Array;
}

export interface PeerEncKey {
  id: string;
  kem: string;
  pub: Uint8Array;
}

export interface Peer {
  feed: string;
  nick?: string;
  inbox?: string;
  signingKeys: PeerSigningKey[];
  encKey: PeerEncKey;
}

export interface PeerSummary {
  feed: string;
  nick?: string;
  inbox?: string;
  signing_keys: string[];
  enc_key: { id: string; kem: string };
}

export interface ParsedProfile {
  nick?: string;
  inbox?: string;
  signingKeys: PeerSigningKey[];
  encKeys: PeerEncKey[];
  follows: string[];
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const KEM_PREFERENCE = [
  "x25519-ml-kem-768",
  "ml-kem-768",
  "ml-kem-1024",
  "x25519",
] as const;

export function toPeerSummary(p: Peer): PeerSummary {
  return {
    feed: p.feed,
    ...(p.nick ? { nick: p.nick } : {}),
    ...(p.inbox ? { inbox: p.inbox } : {}),
    signing_keys: p.signingKeys.map((k) => k.id),
    enc_key: { id: p.encKey.id, kem: p.encKey.kem },
  };
}

/** In-memory allowlist of authenticated peers (signing + PQ encryption keys). */
export class PeerRegistry {
  private readonly peers = new Map<string, Peer>();
  private readonly maxPeers: number;

  constructor(initial: Peer[] = [], maxPeers = 256) {
    this.maxPeers = maxPeers > 0 ? maxPeers : 256;
    for (const peer of initial) {
      if (this.peers.has(peer.feed)) {
        throw new Error(`duplicate static peer feed ${peer.feed}`);
      }
      this.upsert(peer);
    }
  }

  get size(): number {
    return this.peers.size;
  }

  upsert(peer: Peer): void {
    if (!this.peers.has(peer.feed) && this.peers.size >= this.maxPeers) {
      throw new Error("peer allowlist full");
    }
    for (const key of peer.signingKeys) {
      try {
        if (ed25519.Point.fromBytes(key.pub, false).isSmallOrder()) {
          throw new Error("small-order Ed25519 point");
        }
      } catch (cause) {
        throw new Error(`peer signing key ${key.id} is unusable`, { cause });
      }
    }
    try {
      validateDMEncryptionPublicKey(peer.encKey.kem, peer.encKey.pub);
    } catch (cause) {
      throw new Error(`peer encryption key ${peer.encKey.id} is unusable`, { cause });
    }
    this.peers.set(peer.feed, peer);
  }

  remove(feed: string): boolean {
    return this.peers.delete(feed);
  }

  get(feed: string): Peer | undefined {
    return this.peers.get(feed);
  }

  list(): PeerSummary[] {
    return Array.from(this.peers.values(), toPeerSummary);
  }

  /**
   * Resolves a claimed (feed, keyRef) against the allowlist.
   * Requires exact feed match when feed is provided; rejects ambiguous matches when omitted.
   */
  resolveSender(
    feed: string,
    keyRef: string,
  ): { peer: Peer; signingPub: Uint8Array } | null {
    const matchKey = (peer: Peer): Uint8Array | null => {
      for (const sk of peer.signingKeys) {
        if (sk.id === keyRef || matchesInlineEd25519Key(keyRef, sk.pub)) {
          return sk.pub;
        }
      }
      return null;
    };

    if (feed) {
      const peer = this.peers.get(feed);
      if (!peer) return null;
      const pub = matchKey(peer);
      return pub ? { peer, signingPub: pub } : null;
    }

    let found: { peer: Peer; signingPub: Uint8Array } | null = null;
    for (const peer of this.peers.values()) {
      const pub = matchKey(peer);
      if (!pub) continue;
      if (found) return null; // ambiguous without feed
      found = { peer, signingPub: pub };
    }
    return found;
  }
}

/** Parse static VAPELA_PEERS JSON array into initial Peer entries. */
export function parsePeersEnv(raw: string | undefined): Peer[] {
  const value = (raw ?? "").trim();
  if (!value) return [];
  const parsed = JSON.parse(value);
  if (!Array.isArray(parsed)) {
    throw new Error("VAPELA_PEERS must be a JSON array");
  }
  return parsed.map((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`VAPELA_PEERS[${idx}] must be an object`);
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.feed !== "string" || !isHTTPSURL(e.feed)) {
      throw new Error(`VAPELA_PEERS[${idx}].feed must be an HTTPS URL`);
    }
    if (typeof e.signing_key_id !== "string" || !KEY_ID_RE.test(e.signing_key_id)) {
      throw new Error(`VAPELA_PEERS[${idx}].signing_key_id is invalid`);
    }
    if (typeof e.signing_pub !== "string") {
      throw new Error(`VAPELA_PEERS[${idx}].signing_pub is required`);
    }
    const signingPub = decodeKeyBytes(e.signing_pub, true);
    if (signingPub.length !== 32) {
      throw new Error(`VAPELA_PEERS[${idx}].signing_pub must be 32 bytes`);
    }
    if (typeof e.enc_key_id !== "string" || !KEY_ID_RE.test(e.enc_key_id)) {
      throw new Error(`VAPELA_PEERS[${idx}].enc_key_id is invalid`);
    }
    if (
      typeof e.enc_kem !== "string" ||
      !Object.hasOwn(KEM_PUBLIC_KEY_SIZES, e.enc_kem)
    ) {
      throw new Error(`VAPELA_PEERS[${idx}].enc_kem is unsupported`);
    }
    if (typeof e.enc_pub !== "string") {
      throw new Error(`VAPELA_PEERS[${idx}].enc_pub is required`);
    }
    const encPub = decodeKeyBytes(e.enc_pub, true);
    if (encPub.length !== KEM_PUBLIC_KEY_SIZES[e.enc_kem]) {
      throw new Error(`VAPELA_PEERS[${idx}].enc_pub length mismatch`);
    }
    if (
      e.inbox !== undefined &&
      e.inbox !== "" &&
      (typeof e.inbox !== "string" || !isHTTPSURL(e.inbox))
    ) {
      throw new Error(`VAPELA_PEERS[${idx}].inbox must be an HTTPS URL`);
    }
    return {
      feed: e.feed,
      ...(typeof e.nick === "string" && e.nick ? { nick: e.nick } : {}),
      ...(typeof e.inbox === "string" && e.inbox ? { inbox: e.inbox } : {}),
      signingKeys: [{ id: e.signing_key_id, pub: signingPub }],
      encKey: { id: e.enc_key_id, kem: e.enc_kem, pub: encPub },
    };
  });
}

/** Discover Tier 0 profile keys using the owner-authorized HTTPS origin. */
export async function discoverPeerFromFeedURL(
  feedURL: string,
  fetchFn: FetchFn = fetch,
): Promise<Peer> {
  if (!isSafePublicHTTPSURL(feedURL)) {
    throw new Error("feed URL must be a public absolute HTTPS URL");
  }

  const res = await fetchFn(feedURL, {
    method: "GET",
    headers: { "Accept-Encoding": "identity" },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status !== 200) {
    await res.body?.cancel();
    throw new Error(`expected complete peer feed, got HTTP ${res.status}`);
  }
  const bytes = await readBodyBytesLimited(
    res,
    DEFAULT_MAX_FEED_UPLOAD_BYTES,
    "peer feed exceeds size limit",
  );
  const feedErr = validateFeedUpload(bytes);
  if (feedErr) {
    throw new Error(`invalid peer feed: ${feedErr}`);
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return peerFromFeedText(text, feedURL);
}

/** Parse a Peer from a validated TWSTELA v1 feed document. */
export function peerFromFeedText(feedText: string, feedURL: string): Peer {
  const profile = parseProfileFromFeed(feedText);
  if (profile.signingKeys.length === 0) {
    throw new Error("peer #profile has no supported ed25519 feed.keys");
  }
  const encKey = selectPreferredEncKey(profile.encKeys);
  if (!encKey) {
    throw new Error("peer #profile has no supported DM feed.enc_keys");
  }
  return {
    feed: feedURL,
    ...(profile.nick ? { nick: profile.nick } : {}),
    ...(profile.inbox ? { inbox: profile.inbox } : {}),
    signingKeys: profile.signingKeys,
    encKey,
  };
}

/** Extract #profile fields (nick, inbox, keys, enc_keys, follows) from a TWSTELA document. */
export function parseProfileFromFeed(feedText: string): ParsedProfile {
  const profile = findProfile(feedText);
  if (!profile) throw new Error("feed has no #profile statement");
  return parseProfile(profile);
}

/** Extract HTTPS feed.follows URLs from an agent's own TWSTELA feed. */
export function parseFollowsFromFeed(feedText: string): string[] {
  const profile = findProfile(feedText);
  return profile ? parseProfile(profile).follows : [];
}

interface ProfilePreamble {
  aliases: Map<string, string>;
  tables: Map<string, string[]>;
}

interface ProfileStatement extends ProfilePreamble {
  body: string;
}

const STELA_PATH_RE =
  /^(?:[A-Za-z_][\w-]*|#(?:[0-9]+|[0-9a-f]{4,16}|[A-Za-z_][\w-]*)|~[0-9a-f]{4,16})(?:\.[A-Za-z_][\w-]*)*$/;

function parseProfile({ body, ...preamble }: ProfileStatement): ParsedProfile {
  const { aliases } = preamble;
  const fields = new Map<string, string>();
  for (const rawClause of splitClausesOutsideStrings(body)) {
    const clause = trimStelaLine(rawClause);
    if (!clause.startsWith("! ")) continue;
    const expr = stripTrailingQualifiers(clause.slice(2));
    const eq = expr.indexOf("=");
    if (eq <= 0) continue;
    const assignmentPath = expr.slice(0, eq).trim();
    if (!STELA_PATH_RE.test(assignmentPath)) continue;
    const expanded = expandProfilePath(assignmentPath, aliases);
    if (expanded.isURI) throw new Error("URI alias in #profile assignment path");
    const path = expanded.value.replace(/^twstela\.feed\./, "feed.");
    if (fields.has(path)) {
      throw new Error(`duplicate #profile assignment ${path}`);
    }
    fields.set(path, expr.slice(eq + 1).trim());
  }

  const nick = parseProfileString(fields, "feed.nick", aliases);
  const inbox = parseProfileString(fields, "feed.inbox", aliases);
  if (inbox !== undefined && !isHTTPSURL(inbox)) {
    throw new Error("#profile feed.inbox must be an absolute HTTPS URL");
  }
  const keys = fields.get("feed.keys");
  const encKeys = fields.get("feed.enc_keys");
  const follows = fields.get("feed.follows");
  return {
    nick,
    inbox,
    signingKeys: keys === undefined ? [] : parseSigningKeyList(keys, preamble),
    encKeys: encKeys === undefined ? [] : parseEncKeyList(encKeys, preamble),
    follows: follows === undefined ? [] : parseStringList(follows, aliases).filter(isHTTPSURL),
  };
}

// Destination resolution is subject to the deployed Worker's outbound fetch policy.
export function isSafePublicHTTPSURL(raw: string): boolean {
  if (!isHTTPSURL(raw)) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash || raw.includes("#")) return false;
  const host = u.hostname.toLowerCase().replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "home.arpa" ||
    host.endsWith(".home.arpa") ||
    host.includes(":") // IPv6 literal
  ) {
    return false;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((o) => o > 255)) {
      return false;
    }
    const [a, b, c] = octets;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113)
    ) {
      return false;
    }
  }
  return true;
}

function selectPreferredEncKey(keys: PeerEncKey[]): PeerEncKey | null {
  for (const kem of KEM_PREFERENCE) {
    const found = keys.find((k) => k.kem === kem);
    if (found) return found;
  }
  return null;
}

function findProfile(feedText: string): ProfileStatement | null {
  const aliases = new Map<string, string>();
  const tables = new Map<string, string[]>();
  let seenHeader = false;
  let seenContext = false;
  for (let start = 0; start < feedText.length; ) {
    const lf = feedText.indexOf("\n", start);
    const end = lf === -1 ? feedText.length : lf;
    const trimmed = trimStelaLine(feedText.slice(start, end));
    start = end + 1;
    if (!trimmed || trimmed.startsWith("%")) continue;
    if (!seenHeader) {
      if (!STELA_V1_HEADER_RE.test(trimmed)) return null;
      seenHeader = true;
      continue;
    }
    const line = collapseHorizontalWSOutsideStrings(trimmed);
    if (line === "$ctx" || line.startsWith("$ctx ")) {
      seenContext = true;
      continue;
    }
    if (/^\$(?:def|tbl|use) /.test(line)) {
      if (seenContext) throw new Error("feed directive after $ctx");
      if (line.startsWith("$use ")) continue;
      const def = /^\$def ([A-Za-z_][\w-]*)=(\S+)$/.exec(line);
      const tbl = /^\$tbl ([A-Za-z_][\w-]*)\(([A-Za-z_][\w-]*(?:, ?[A-Za-z_][\w-]*)*)\)$/.exec(line);
      const name = def?.[1] ?? tbl?.[1];
      if (!name) throw new Error("malformed feed alias or table declaration");
      if (aliases.has(name) || tables.has(name)) {
        throw new Error(`duplicate feed alias or table ${name}`);
      }
      if (def) aliases.set(name, def[2]);
      if (tbl) {
        const columns = tbl[2].split(/, ?/);
        if (new Set(columns).size !== columns.length) {
          throw new Error(`duplicate column in table ${name}`);
        }
        tables.set(name, columns);
      }
      continue;
    }
    return line.startsWith("#profile ")
      ? { body: line.slice("#profile ".length), aliases, tables }
      : null;
  }
  return null;
}

function expandProfilePath(
  path: string,
  aliases: ProfilePreamble["aliases"],
): { value: string; isURI: boolean } {
  const seen = new Set<string>();
  const suffixes: string[] = [];
  for (;;) {
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path)) {
      if (suffixes.length) throw new Error("URI alias cannot have a dotted suffix");
      return { value: path, isURI: true };
    }
    const dot = path.indexOf(".");
    const head = dot === -1 ? path : path.slice(0, dot);
    const target = aliases.get(head);
    if (target === undefined) {
      return { value: path + suffixes.reverse().join(""), isURI: false };
    }
    if (seen.has(head)) throw new Error(`cyclic feed alias ${head}`);
    seen.add(head);
    if (dot !== -1) suffixes.push(path.slice(dot));
    path = target;
  }
}

function splitClausesOutsideStrings(s: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === ";" && s[i + 1] === " ") {
      out.push(s.slice(start, i));
      start = i + 2;
      i++;
    }
  }
  out.push(s.slice(start));
  return out;
}

function stripTrailingQualifiers(s: string): string {
  // Walk outside strings/brackets/braces to find the first qualifier token (@, ^, *, :).
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "[" || ch === "{" || ch === "(") {
      depth++;
    } else if (ch === "]" || ch === "}" || ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (depth === 0 && ch === " " && i + 1 < s.length) {
      const next = s[i + 1];
      if (next === "@" || next === "^" || next === "*" || next === ":") {
        return s.slice(0, i);
      }
    }
  }
  return s;
}

function parseProfileString(
  fields: Map<string, string>,
  path: string,
  aliases: ProfilePreamble["aliases"],
): string | undefined {
  const value = fields.get(path);
  if (value === undefined) return undefined;
  const res = readProfileString(value, 0, aliases);
  if (!res.ok || res.next !== value.length) {
    throw new Error(`#profile ${path} must be a STELA string`);
  }
  return res.value;
}

function parseStringList(s: string, aliases: ProfilePreamble["aliases"]): string[] {
  if (!s.startsWith("[") || !s.endsWith("]")) {
    throw new Error("expected STELA list");
  }
  const start = skipWS(s, 1);
  if (start === s.length - 1) return [];
  const { values, next } = readStringSequence(s, start, aliases);
  if (next !== s.length - 1) throw new Error("malformed STELA string list");
  return values;
}

function readProfileString(
  s: string,
  start: number,
  aliases: ProfilePreamble["aliases"],
): ReturnType<typeof readJSONString> {
  if (s[start] === '"') return readJSONString(s, start);
  const ident = /[A-Za-z_][\w-]*/y;
  ident.lastIndex = start;
  const match = ident.exec(s);
  if (match) {
    const expanded = expandProfilePath(match[0], aliases);
    if (expanded.isURI) return { ok: true, value: expanded.value, next: ident.lastIndex };
  }
  return { ok: false, error: "expected a STELA string or URI alias" };
}

function readStringSequence(
  s: string,
  start: number,
  aliases: ProfilePreamble["aliases"],
): { values: string[]; next: number } {
  const out: string[] = [];
  let i = start;
  for (;;) {
    const res = readProfileString(s, i, aliases);
    if (!res.ok) throw new Error(`invalid string in list: ${res.error}`);
    out.push(res.value);
    i = skipWS(s, res.next);
    if (s[i] !== ",") return { values: out, next: i };
    i = skipWS(s, i + 1);
  }
}

function parseKeyDescriptorList(
  s: string,
  { aliases, tables }: ProfilePreamble,
): Array<{ id: string; alg: string; pub: string }> {
  const table = /^([A-Za-z_][\w-]*)\[/.exec(s);
  const descriptors = table
    ? parseKeyDescriptorTable(s, table[0].length, tables.get(table[1]), aliases)
    : parseKeyDescriptorMaps(s, aliases);
  const seenIDs = new Set<string>();
  return descriptors.map((fields) => {
    const id = fields.get("id");
    const alg = fields.get("alg");
    const pub = fields.get("pub");
    if (fields.size !== 3 || !id || !KEY_ID_RE.test(id) || !alg || !isAlgorithmID(alg) || !pub) {
      throw new Error("invalid key descriptor, expected id, alg and pub");
    }
    if (seenIDs.has(id)) {
      throw new Error(`duplicate key descriptor id ${id}`);
    }
    seenIDs.add(id);
    return { id, alg, pub };
  });
}

function parseKeyDescriptorTable(
  s: string,
  start: number,
  columns: string[] | undefined,
  aliases: ProfilePreamble["aliases"],
): Array<Map<string, string>> {
  if (!columns || !s.endsWith("]")) throw new Error("invalid key descriptor table");
  const rows: Array<Map<string, string>> = [];
  let i = skipWS(s, start);
  while (i < s.length - 1) {
    const { values, next } = readStringSequence(s, i, aliases);
    if (values.length !== columns.length) {
      throw new Error("wrong number of values in key descriptor table row");
    }
    rows.push(new Map(columns.map((column, index) => [column, values[index]])));
    i = next;
    if (s[i] !== "|") break;
    i = skipWS(s, i + 1);
    if (i === s.length - 1) throw new Error("missing key descriptor table row");
  }
  if (i !== s.length - 1) throw new Error("malformed key descriptor table");
  return rows;
}

function parseKeyDescriptorMaps(
  s: string,
  aliases: ProfilePreamble["aliases"],
): Array<Map<string, string>> {
  if (!s.startsWith("[") || !s.endsWith("]")) {
    throw new Error("expected key descriptor list");
  }
  let i = skipWS(s, 1);
  const out: Array<Map<string, string>> = [];

  while (i < s.length - 1) {
    if (s[i] !== "{") throw new Error("expected key descriptor map");
    i = skipWS(s, i + 1);
    const fields = new Map<string, string>();
    while (i < s.length - 1 && s[i] !== "}") {
      const keyStart = i;
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i++;
      const k = s.slice(keyStart, i);
      if (!k || s[i] !== ":") throw new Error("expected map key ':'");
      i = skipWS(s, i + 1);
      const val = readProfileString(s, i, aliases);
      if (!val.ok) throw new Error(`invalid descriptor value for ${k}`);
      if (fields.has(k)) throw new Error(`duplicate descriptor key ${k}`);
      fields.set(k, val.value);
      i = skipWS(s, val.next);
      if (s[i] === ",") {
        i = skipWS(s, i + 1);
        if (s[i] === "}") {
          throw new Error("trailing comma in key descriptor map");
        }
        continue;
      }
      break;
    }
    if (s[i] !== "}") throw new Error("expected '}' closing key descriptor");
    i = skipWS(s, i + 1);
    out.push(fields);

    if (s[i] === ",") {
      i = skipWS(s, i + 1);
      if (i >= s.length - 1) {
        throw new Error("trailing comma in key descriptor list");
      }
      continue;
    }
    break;
  }
  if (i !== s.length - 1) throw new Error("malformed key descriptor list");
  return out;
}

function parseSigningKeyList(s: string, preamble: ProfilePreamble): PeerSigningKey[] {
  const descriptors = parseKeyDescriptorList(s, preamble);
  const out: PeerSigningKey[] = [];
  for (const d of descriptors) {
    if (d.alg !== "ed25519") continue;
    const pub = decodeKeyBytes(d.pub, false);
    if (pub.length !== 32) {
      throw new Error(`ed25519 key ${d.id} must be 32 bytes`);
    }
    out.push({ id: d.id, pub });
  }
  return out;
}

function parseEncKeyList(s: string, preamble: ProfilePreamble): PeerEncKey[] {
  const descriptors = parseKeyDescriptorList(s, preamble);
  const out: PeerEncKey[] = [];
  for (const d of descriptors) {
    if (!Object.hasOwn(KEM_PUBLIC_KEY_SIZES, d.alg)) continue;
    const pub = decodeKeyBytes(d.pub, false);
    if (pub.length !== KEM_PUBLIC_KEY_SIZES[d.alg]) {
      throw new Error(`KEM key ${d.id} (${d.alg}) has wrong length`);
    }
    out.push({ id: d.id, kem: d.alg, pub });
  }
  return out;
}

function decodeKeyBytes(encoded: string, allowBareHex: boolean): Uint8Array {
  if (encoded.startsWith("hex:")) {
    const h = encoded.slice(4);
    if (h !== h.toLowerCase()) {
      throw new Error("hex public key must be lowercase");
    }
    return hexToBytes(h);
  }
  if (encoded.startsWith("base64url:")) {
    const b = encoded.slice("base64url:".length);
    if (canonicalBase64UrlByteLength(b) === null) {
      throw new Error("non-canonical base64url public key");
    }
    return decodeBase64Url(b);
  }
  if (allowBareHex) {
    return hexToBytes(encoded);
  }
  throw new Error("public key must use hex: or base64url: prefix");
}
