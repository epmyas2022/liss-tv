import {
  verifyHlsManifestHealth,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { CINEHDPLUS_USER_AGENT } from "./client";
import { normalizeLanguageKey } from "./playlatinsrc.resolver";
import type { ResolvedHlsStream, UnlimplayMap } from "./types";

const UNLIMPLAY_ORIGIN = "https://unlimplay.com";
const PLAYLATINSRC_REFERER = "https://playlatinsrc.co/";
const REQUEST_TIMEOUT_MS = 10_000;

const KNOWN_LANGUAGE_KEYS = new Set([
  "latino",
  "español",
  "espanol",
  "castellano",
  "subtitulado",
]);

export interface ResolveUnlimplayOptions {
  imdbId: string;
  season?: number;
  episode?: number;
  altUrl?: string;
  preferredLanguage?: string;
  strictLanguage?: string;
  healthChecker?: StreamHealthChecker;
  fetchFn?: typeof fetch;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toStringRecord(value: unknown): Record<string, string> | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      out[key] = entry;
    }
  }
  return out;
}

export function parseUnlimplaySourcesMap(html: string): UnlimplayMap | null {
  const matches = html.matchAll(
    /__ulpRun\s*\(\s*["'][^"']+["']\s*,\s*\[\s*("(?:\\.|[^"\\])*")/g,
  );

  for (const match of matches) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(match[1]);
    } catch {
      continue;
    }

    if (typeof decoded !== "string" || !decoded.trim().startsWith("{")) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(decoded);
    } catch {
      continue;
    }

    if (!isPlainRecord(parsed)) continue;

    const result: UnlimplayMap = {};
    let matchedKnownLang = false;

    for (const [langKey, bucketValue] of Object.entries(parsed)) {
      const normalized = langKey.trim().toLowerCase();
      const bucket = toStringRecord(bucketValue);
      if (!bucket) continue;
      if (KNOWN_LANGUAGE_KEYS.has(normalized)) {
        matchedKnownLang = true;
      }
      result[langKey] = bucket;
    }

    if (matchedKnownLang) {
      return result;
    }
  }

  return null;
}

function buildEmbedUrl(options: ResolveUnlimplayOptions): string {
  if (options.altUrl) return options.altUrl;
  if (options.season !== undefined && options.episode !== undefined) {
    return `${UNLIMPLAY_ORIGIN}/f/embed/tv/${encodeURIComponent(options.imdbId)}/${options.season}/${options.episode}`;
  }
  return `${UNLIMPLAY_ORIGIN}/f/embed/movie/${encodeURIComponent(options.imdbId)}`;
}

function resolveDirectCpsUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.replace(/&amp;/g, "&").trim();
  if (!cleaned) return null;

  let parsed: URL;
  try {
    parsed = new URL(cleaned, UNLIMPLAY_ORIGIN);
  } catch {
    return null;
  }

  if (parsed.origin !== UNLIMPLAY_ORIGIN) return null;
  if (parsed.pathname !== "/cps.php") return null;
  return parsed.toString();
}

function groupCpsByNormalizedLanguage(sourceMap: UnlimplayMap): Map<string, string[]> {
  const grouped = new Map<string, string[]>();

  for (const [rawLang, servers] of Object.entries(sourceMap)) {
    const tier = normalizeLanguageKey(rawLang);
    const urls = grouped.get(tier) ?? [];

    for (const candidateUrl of Object.values(servers)) {
      const cpsUrl = resolveDirectCpsUrl(candidateUrl);
      if (cpsUrl && !urls.includes(cpsUrl)) {
        urls.push(cpsUrl);
      }
    }

    if (urls.length > 0) {
      grouped.set(tier, urls);
    }
  }

  return grouped;
}

function buildOrderedTiers(options: ResolveUnlimplayOptions): string[] {
  if (options.strictLanguage) {
    return [normalizeLanguageKey(options.strictLanguage)];
  }
  const baseOrder = ["latino", "castellano", "subtitulado"];
  if (!options.preferredLanguage) return baseOrder;

  const preferred = normalizeLanguageKey(options.preferredLanguage);
  return [preferred, ...baseOrder.filter((tier) => tier !== preferred)];
}

export async function resolveUnlimplayStream(
  options: ResolveUnlimplayOptions,
): Promise<ResolvedHlsStream | null> {
  const { healthChecker = verifyHlsManifestHealth, fetchFn = fetch } = options;
  const targetUrl = buildEmbedUrl(options);

  let html = "";
  try {
    const res = await fetchFn(targetUrl, {
      headers: {
        "User-Agent": CINEHDPLUS_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "es-419,es;q=0.9",
        Referer: PLAYLATINSRC_REFERER,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) return null;
    html = await res.text();
  } catch (err) {
    console.warn(`[UnLimPlay] Failed fetching ${targetUrl}:`, err);
    return null;
  }

  const sourceMap = parseUnlimplaySourcesMap(html);
  if (!sourceMap) return null;

  const grouped = groupCpsByNormalizedLanguage(sourceMap);
  const tiers = buildOrderedTiers(options);
  const referer = `${UNLIMPLAY_ORIGIN}/`;

  for (const tier of tiers) {
    const candidates = grouped.get(tier);
    if (!candidates) continue;

    for (const cpsUrl of candidates) {
      const isHealthy = await healthChecker(cpsUrl, referer, fetchFn);
      if (isHealthy) {
        return { m3u8Url: cpsUrl, hosterReferer: referer };
      }
    }
  }

  return null;
}
