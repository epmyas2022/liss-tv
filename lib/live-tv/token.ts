import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { LiveStreamHeaders } from "@/lib/live-tv/types";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const DEFAULT_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;

const GLOBAL_KEY_SYMBOL = Symbol.for("liss-tv.live-token-key");

interface GlobalWithLiveKey {
  [GLOBAL_KEY_SYMBOL]?: Buffer;
}

export interface LiveTokenPayload {
  url?: string;
  headers?: LiveStreamHeaders;
  dynamicSourceId?: string;
  exp: number;
}

export interface SealTokenOptions {
  secret?: string;
  ttlMs?: number;
  nowMs?: number;
}

export interface OpenTokenOptions {
  secret?: string;
  nowMs?: number;
}

function getProcessEphemeralKey(): Buffer {
  const g = globalThis as GlobalWithLiveKey;
  if (!g[GLOBAL_KEY_SYMBOL]) {
    g[GLOBAL_KEY_SYMBOL] = randomBytes(32);
  }
  return g[GLOBAL_KEY_SYMBOL];
}

function deriveKey(secretOverride?: string): Buffer {
  const configured = secretOverride || process.env.LIVE_TOKEN_SECRET;
  if (configured) {
    return createHash("sha256").update(configured).digest();
  }
  return getProcessEphemeralKey();
}

function isValidHttpUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function sealLiveToken(
  payload: Omit<LiveTokenPayload, "exp">,
  options: SealTokenOptions = {},
): string {
  const hasUrl = isValidHttpUrl(payload.url);
  const hasDynamicSourceId = isNonEmptyString(payload.dynamicSourceId);
  if ((payload.url !== undefined && !hasUrl) || (!hasUrl && !hasDynamicSourceId)) {
    throw new Error("Live token payload requires a valid http(s) url or dynamicSourceId");
  }

  const nowMs = options.nowMs ?? Date.now();
  const ttlMs = options.ttlMs ?? DEFAULT_TOKEN_TTL_MS;
  const fullPayload: LiveTokenPayload = {
    ...(hasUrl ? { url: payload.url } : {}),
    ...(hasDynamicSourceId ? { dynamicSourceId: payload.dynamicSourceId?.trim() } : {}),
    ...(payload.headers && Object.keys(payload.headers).length > 0
      ? { headers: payload.headers }
      : {}),
    exp: nowMs + ttlMs,
  };

  const key = deriveKey(options.secret);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const plaintext = Buffer.from(JSON.stringify(fullPayload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return Buffer.concat([iv, authTag, encrypted]).toString("base64url");
}

export function openLiveToken(
  token: string,
  options: OpenTokenOptions = {},
): LiveTokenPayload | null {
  if (!token) return null;

  try {
    const raw = Buffer.from(token, "base64url");
    if (raw.byteLength <= IV_LENGTH + AUTH_TAG_LENGTH) {
      return null;
    }

    const iv = raw.subarray(0, IV_LENGTH);
    const authTag = raw.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
    const encrypted = raw.subarray(IV_LENGTH + AUTH_TAG_LENGTH);

    const key = deriveKey(options.secret);
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");

    const parsed: unknown = JSON.parse(decrypted);
    if (!parsed || typeof parsed !== "object") {
      return null;
    }

    const record = parsed as Partial<LiveTokenPayload>;
    const hasValidUrl = isValidHttpUrl(record.url);
    const hasDynamicSourceId = isNonEmptyString(record.dynamicSourceId);
    if (
      typeof record.exp !== "number" ||
      (record.url !== undefined && !hasValidUrl) ||
      (!hasValidUrl && !hasDynamicSourceId)
    ) {
      return null;
    }

    const nowMs = options.nowMs ?? Date.now();
    if (record.exp < nowMs) {
      return null;
    }

    return {
      ...(hasValidUrl ? { url: record.url } : {}),
      ...(hasDynamicSourceId ? { dynamicSourceId: record.dynamicSourceId } : {}),
      ...(record.headers ? { headers: record.headers } : {}),
      exp: record.exp,
    };
  } catch {
    return null;
  }
}
