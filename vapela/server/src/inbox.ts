export const DM_PROTO_VERSION = "vapela-dm/1";
export const DM_AES_256_GCM = "aes-256-gcm";

export const KEM_CIPHERTEXT_SIZES: Readonly<Record<string, number>> = {
  "ml-kem-768": 1088,
  "x25519-ml-kem-768": 32 + 1088,
  "ml-kem-1024": 1568,
  x25519: 32,
};

export const SUPPORTED_AEADS: ReadonlySet<string> = new Set([
  DM_AES_256_GCM,
  "chacha20-poly1305",
]);

export interface Envelope {
  proto: string;
  id: string;
  to_key: string;
  kem: string;
  aead: string;
  enc: string;
  nonce: string;
  expires_at: string;
  ct: string;
}

export interface InboxConfig {
  /** Map of accepted recipient key IDs to their declared KEM algorithm (e.g. { ek0: "x25519-ml-kem-768" }). */
  acceptedKeys: Record<string, string>;
  maxQueue?: number;
  maxReplay?: number;
  maxTtlMs?: number;
  skewAllowanceMs?: number;
  ratePerMinute?: number;
  maxRateSources?: number;
  now?: () => number;
}

export interface ImmediateReply {
  reply: Envelope;
  deadlineMs: number;
}

export type AdmitResult =
  | ({ status: 200 } & ImmediateReply)
  | { status: 202; envelope?: Envelope }
  | { status: 400 | 409 | 410 | 429 | 503; error?: string };

export interface InboxBackend {
  admit(raw: Uint8Array, source: string): Promise<AdmitResult> | AdmitResult;
  pop(): Promise<Envelope | null> | Envelope | null;
  removeQueued?(envelope: Envelope, deadlineMs: number): Promise<boolean> | boolean;
}

export async function replyToAdmission(
  result: AdmitResult,
  inbox: InboxBackend,
  replyToEnvelope?: (env: Envelope) => Promise<ImmediateReply | null>,
): Promise<AdmitResult> {
  if (
    result.status !== 202 || !result.envelope || !inbox.removeQueued ||
    !replyToEnvelope
  ) {
    return result;
  }
  const reply = await replyToEnvelope(result.envelope);
  if (reply && await inbox.removeQueued(result.envelope, reply.deadlineMs)) {
    return { status: 200, ...reply };
  }
  return result;
}

interface QueuedEnvelope {
  env: Envelope;
  expiresAtMs: number;
}

interface RateWindow {
  count: number;
  resetAtMs: number;
}

const REQUIRED_FIELDS = [
  "proto",
  "id",
  "to_key",
  "kem",
  "aead",
  "enc",
  "nonce",
  "expires_at",
  "ct",
] as const;

export const KEY_ID_RE = /^[A-Za-z0-9_-]+$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const RFC3339_UTC_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

/** Parse "ek0=x25519-ml-kem-768,ek1=ml-kem-768" into an acceptedKeys map. */
export function parseAcceptedKeysEnv(raw: string | undefined): Record<string, string> {
  const value = (raw ?? "").trim();
  if (!value) {
    return { ek0: "x25519-ml-kem-768" };
  }
  const out: Record<string, string> = Object.create(null);
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0 || eq === trimmed.length - 1) {
      throw new Error(`invalid VAPELA_DM_KEYS entry: ${trimmed}`);
    }
    const id = trimmed.slice(0, eq).trim();
    const kem = trimmed.slice(eq + 1).trim();
    if (!KEY_ID_RE.test(id)) {
      throw new Error(`invalid key id in VAPELA_DM_KEYS: ${id}`);
    }
    if (!Object.hasOwn(KEM_CIPHERTEXT_SIZES, kem)) {
      throw new Error(`unsupported KEM in VAPELA_DM_KEYS: ${kem}`);
    }
    if (Object.hasOwn(out, id)) {
      throw new Error(`duplicate key id in VAPELA_DM_KEYS: ${id}`);
    }
    out[id] = kem;
  }
  if (Object.keys(out).length === 0) {
    throw new Error("VAPELA_DM_KEYS must declare at least one key");
  }
  return out;
}

/** Volatile RAM-only disappearing DM queue with replay protection per DM.stela. */
export class MemoryInbox implements InboxBackend {
  private readonly acceptedKeys: Record<string, string>;
  private readonly maxQueue: number;
  private readonly maxReplay: number;
  private readonly maxTtlMs: number;
  private readonly skewAllowanceMs: number;
  private readonly ratePerMinute: number;
  private readonly maxRateSources: number;
  private readonly now: () => number;

  private queue: QueuedEnvelope[] = [];
  private replay = new Map<string, number>();
  private rates = new Map<string, RateWindow>();
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private nextExpiryMs = Infinity;
  private closed = false;

  constructor(cfg: InboxConfig) {
    this.acceptedKeys = { ...cfg.acceptedKeys };
    this.maxQueue = cfg.maxQueue && cfg.maxQueue > 0 ? cfg.maxQueue : 256;
    this.maxReplay = cfg.maxReplay && cfg.maxReplay > 0 ? cfg.maxReplay : 4096;
    this.maxTtlMs = cfg.maxTtlMs && cfg.maxTtlMs > 0 ? cfg.maxTtlMs : 86_400_000;
    const skew = cfg.skewAllowanceMs ?? 60_000;
    if (!Number.isFinite(skew) || skew < 0 || skew > 60_000) {
      throw new Error("skewAllowanceMs must be between 0 and 60000");
    }
    this.skewAllowanceMs = skew;
    this.ratePerMinute =
      cfg.ratePerMinute && cfg.ratePerMinute > 0 ? cfg.ratePerMinute : 120;
    this.maxRateSources =
      cfg.maxRateSources && cfg.maxRateSources > 0 ? cfg.maxRateSources : 4096;
    this.now = cfg.now ?? (() => Date.now());
  }

  admit(raw: Uint8Array, source: string): AdmitResult {
    if (this.closed) {
      return { status: 503, error: "inbox closed" };
    }
    const requestTime = this.now();
    this.evictExpired(requestTime);

    if (!this.allowRate(source, requestTime)) {
      return { status: 429, error: "rate limited" };
    }

    const parsed = parseEnvelopeStrict(raw);
    if (!parsed.ok) {
      return { status: 400, error: parsed.error };
    }
    const env = parsed.envelope;

    const validated = validateEnvelope(env, this.acceptedKeys);
    if (!validated.ok) {
      return { status: 400, error: validated.error };
    }

    const expMs = validated.expiresAtMs;
    const nowMs = this.now();
    if (nowMs >= expMs) {
      return { status: 410, error: "envelope expired" };
    }
    if (expMs > nowMs + this.maxTtlMs) {
      return { status: 400, error: "expires_at exceeds max_ttl" };
    }
    this.evictExpired(nowMs);
    if (this.replay.has(env.id)) {
      return { status: 409, error: "duplicate envelope id" };
    }
    if (this.queue.length >= this.maxQueue || this.replay.size >= this.maxReplay) {
      return { status: 503, error: "inbox queue or replay cache full" };
    }

    this.replay.set(env.id, expMs + this.skewAllowanceMs);
    this.queue.push({ env, expiresAtMs: expMs });
    if (expMs < this.nextExpiryMs) this.setExpiryTimer(expMs, nowMs);
    return { status: 202, envelope: env };
  }

  pop(): Envelope | null {
    return this.popMatching(() => true);
  }

  removeQueued(envelope: Envelope, deadlineMs: number): boolean {
    return this.popMatching((env) => env === envelope, deadlineMs) !== null;
  }

  close(): void {
    this.closed = true;
    this.setExpiryTimer(Infinity, 0);
    this.queue.length = 0;
    this.replay.clear();
    this.rates.clear();
  }

  private popMatching(matches: (env: Envelope) => boolean, deadlineMs = Infinity): Envelope | null {
    if (this.closed) {
      return null;
    }
    const nowMs = this.now();
    this.evictExpired(nowMs);
    if (nowMs >= deadlineMs) {
      return null;
    }
    const index = this.queue.findIndex((item) => matches(item.env));
    if (index < 0) {
      return null;
    }
    const [item] = this.queue.splice(index, 1);
    return item.env;
  }

  private evictExpired(nowMs: number): void {
    if (nowMs < this.nextExpiryMs) return;

    let nextMs = Infinity;
    this.queue = this.queue.filter((item) => {
      if (nowMs >= item.expiresAtMs) return false;
      nextMs = Math.min(nextMs, item.expiresAtMs);
      return true;
    });
    for (const [id, untilMs] of this.replay) {
      if (nowMs >= untilMs) {
        this.replay.delete(id);
      } else {
        nextMs = Math.min(nextMs, untilMs);
      }
    }
    for (const [src, win] of this.rates) {
      if (nowMs >= win.resetAtMs) {
        this.rates.delete(src);
      } else {
        nextMs = Math.min(nextMs, win.resetAtMs);
      }
    }
    this.setExpiryTimer(nextMs, nowMs);
  }

  private setExpiryTimer(nextMs: number, nowMs: number): void {
    clearTimeout(this.expiryTimer);
    this.nextExpiryMs = nextMs;
    this.expiryTimer = undefined;
    if (!Number.isFinite(nextMs)) return;

    // A native timeout is limited to a signed 32-bit millisecond delay.
    const delay = Math.min(nextMs - nowMs, 2_147_483_647);
    this.expiryTimer = setTimeout(() => {
      const now = this.now();
      if (now < nextMs) {
        this.setExpiryTimer(nextMs, now);
      } else {
        this.evictExpired(now);
      }
    }, delay);
    this.expiryTimer.unref?.();
  }

  private allowRate(source: string, nowMs: number): boolean {
    const key = source || "unknown";
    const existing = this.rates.get(key);
    if (!existing) {
      if (this.rates.size >= this.maxRateSources) {
        return false;
      }
      const resetAtMs = nowMs + 60_000;
      this.rates.set(key, { count: 1, resetAtMs });
      if (resetAtMs < this.nextExpiryMs) this.setExpiryTimer(resetAtMs, nowMs);
      return true;
    }
    if (existing.count >= this.ratePerMinute) {
      return false;
    }
    existing.count += 1;
    return true;
  }
}

/**
 * Strictly parses a flat JSON object of exactly the 9 DM v1 string fields.
 * Rejects invalid UTF-8, duplicate keys, lone surrogates, non-string values,
 * missing/extra keys, and trailing tokens.
 */
export function parseEnvelopeStrict(
  raw: Uint8Array,
): { ok: true; envelope: Envelope } | { ok: false; error: string } {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return { ok: false, error: "invalid UTF-8" };
  }
  if (text.startsWith("\uFEFF")) {
    return { ok: false, error: "UTF-8 BOM is forbidden" };
  }

  let i = skipWS(text, 0);
  if (i >= text.length || text[i] !== "{") {
    return { ok: false, error: "expected JSON object" };
  }
  i = skipWS(text, i + 1);

  const fields = new Map<string, string>();
  if (i < text.length && text[i] !== "}") {
    while (true) {
      const keyRes = readJSONString(text, i);
      if (!keyRes.ok) {
        return { ok: false, error: keyRes.error };
      }
      if (fields.has(keyRes.value)) {
        return { ok: false, error: `duplicate key ${keyRes.value}` };
      }
      i = skipWS(text, keyRes.next);
      if (i >= text.length || text[i] !== ":") {
        return { ok: false, error: "expected ':' after key" };
      }
      i = skipWS(text, i + 1);
      const valRes = readJSONString(text, i);
      if (!valRes.ok) {
        return { ok: false, error: `field ${keyRes.value}: ${valRes.error}` };
      }
      fields.set(keyRes.value, valRes.value);
      i = skipWS(text, valRes.next);
      if (i < text.length && text[i] === ",") {
        i = skipWS(text, i + 1);
        continue;
      }
      break;
    }
  }

  if (i >= text.length || text[i] !== "}") {
    return { ok: false, error: "expected '}'" };
  }
  i = skipWS(text, i + 1);
  if (i !== text.length) {
    return { ok: false, error: "trailing JSON data" };
  }

  if (fields.size !== REQUIRED_FIELDS.length) {
    return { ok: false, error: "envelope must have exactly 9 fields" };
  }
  for (const k of REQUIRED_FIELDS) {
    if (!fields.has(k)) {
      return { ok: false, error: `missing field ${k}` };
    }
  }

  return {
    ok: true,
    envelope: {
      proto: fields.get("proto")!,
      id: fields.get("id")!,
      to_key: fields.get("to_key")!,
      kem: fields.get("kem")!,
      aead: fields.get("aead")!,
      enc: fields.get("enc")!,
      nonce: fields.get("nonce")!,
      expires_at: fields.get("expires_at")!,
      ct: fields.get("ct")!,
    },
  };
}

export function validateEnvelope(
  env: Envelope,
  acceptedKeys: Record<string, string>,
): { ok: true; expiresAtMs: number } | { ok: false; error: string } {
  if (env.proto !== DM_PROTO_VERSION) {
    return { ok: false, error: "unsupported proto" };
  }
  const idLen = canonicalBase64UrlByteLength(env.id);
  if (idLen === null || idLen < 16 || idLen > 32) {
    return { ok: false, error: "invalid id" };
  }
  if (!KEY_ID_RE.test(env.to_key)) {
    return { ok: false, error: "invalid to_key" };
  }
  if (!Object.hasOwn(acceptedKeys, env.to_key) || acceptedKeys[env.to_key] !== env.kem) {
    return { ok: false, error: "unknown to_key or kem mismatch" };
  }
  if (!Object.hasOwn(KEM_CIPHERTEXT_SIZES, env.kem)) {
    return { ok: false, error: "unsupported kem" };
  }
  if (!SUPPORTED_AEADS.has(env.aead)) {
    return { ok: false, error: "unsupported aead" };
  }
  const encLen = canonicalBase64UrlByteLength(env.enc);
  if (encLen !== KEM_CIPHERTEXT_SIZES[env.kem]) {
    return { ok: false, error: "invalid enc size" };
  }
  const nonceLen = canonicalBase64UrlByteLength(env.nonce);
  if (nonceLen !== 12) {
    return { ok: false, error: "invalid nonce" };
  }
  const ctLen = canonicalBase64UrlByteLength(env.ct);
  if (ctLen === null || ctLen < 16) {
    return { ok: false, error: "invalid ct" };
  }
  const expMs = parseStrictRFC3339UTC(env.expires_at);
  if (expMs === null) {
    return { ok: false, error: "invalid expires_at" };
  }
  return { ok: true, expiresAtMs: expMs };
}

/** Returns decoded byte length iff s is canonical unpadded base64url, else null. */
export function canonicalBase64UrlByteLength(s: string): number | null {
  if (!s || !B64URL_RE.test(s)) {
    return null;
  }
  const rem = s.length % 4;
  if (rem === 1) {
    return null;
  }
  // Check that trailing unused bits are zero for canonical encoding.
  const b64Alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  if (rem === 2) {
    const last = b64Alphabet.indexOf(s[s.length - 1]);
    if ((last & 0x0f) !== 0) return null;
  } else if (rem === 3) {
    const last = b64Alphabet.indexOf(s[s.length - 1]);
    if ((last & 0x03) !== 0) return null;
  }
  return Math.floor((s.length * 3) / 4);
}

export function parseStrictRFC3339UTC(s: string): number | null {
  const m = RFC3339_UTC_RE.exec(s);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  const fraction = m[7] ?? "";
  const ms = Number(fraction.slice(0, 3).padEnd(3, "0"));

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(hour, minute, second, ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  // Compare expiry to the integer milliseconds returned by Date.now().
  return d.getTime() + (/[1-9]/.test(fraction.slice(3)) ? 1 : 0);
}

export function skipWS(s: string, i: number): number {
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
      i++;
    } else {
      break;
    }
  }
  return i;
}

export function readJSONString(
  s: string,
  start: number,
): { ok: true; value: string; next: number } | { ok: false; error: string } {
  if (start >= s.length || s[start] !== '"') {
    return { ok: false, error: "expected JSON string" };
  }
  let i = start + 1;
  let escaped = false;
  while (i < s.length) {
    const ch = s.charCodeAt(i);
    if (ch < 0x20) {
      return { ok: false, error: "unescaped control character in string" };
    }
    if (escaped) {
      escaped = false;
      i++;
      continue;
    }
    if (ch === 0x5c) {
      // '\'
      escaped = true;
      i++;
      continue;
    }
    if (ch === 0x22) {
      // '"'
      const rawLit = s.slice(start, i + 1);
      try {
        const value = JSON.parse(rawLit);
        if (typeof value !== "string") {
          return { ok: false, error: "expected string" };
        }
        if (/[\uD800-\uDFFF]/u.test(value)) {
          return { ok: false, error: "lone surrogate in JSON string" };
        }
        return { ok: true, value, next: i + 1 };
      } catch {
        return { ok: false, error: "malformed JSON string" };
      }
    }
    i++;
  }
  return { ok: false, error: "unterminated JSON string" };
}
