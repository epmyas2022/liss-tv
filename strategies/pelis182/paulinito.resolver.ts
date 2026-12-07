import {
  isDeadCdn,
  verifyHlsManifestHealth,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { PELIS182_BASE_URL, PELIS182_USER_AGENT } from "./client";
import type { ResolvedPelis182Stream } from "./types";

const REQUEST_TIMEOUT_MS = 10_000;

export interface ResolvePaulinitoOptions {
  healthChecker?: StreamHealthChecker;
  fetchFn?: typeof fetch;
}

function isUsableHlsUrl(url: string | null): url is string {
  if (!url) return false;
  if (isDeadCdn(url)) return false;
  if (url.toLowerCase().includes("aviso.mp4")) return false;
  return true;
}

function unescapeUrl(raw: string): string {
  return raw.replace(/\\\//g, "/").trim();
}

export function extractPaulinitoM3u8(html: string): string | null {
  const jwMatches = html.matchAll(
    /["']file["']\s*:\s*["'](https?:\\?\/\\?\/[^"']+\.m3u8[^"']*)["']/gi,
  );
  for (const match of jwMatches) {
    const candidate = unescapeUrl(match[1]);
    if (isUsableHlsUrl(candidate)) return candidate;
  }

  const rawMatches = html.matchAll(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/gi);
  for (const match of rawMatches) {
    const candidate = match[0].trim();
    if (isUsableHlsUrl(candidate)) return candidate;
  }

  return null;
}

function safeOriginReferer(url: string): string {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return `${PELIS182_BASE_URL}/`;
  }
}

export async function resolvePaulinitoStream(
  playerUrl: string,
  options?: ResolvePaulinitoOptions,
): Promise<ResolvedPelis182Stream | null> {
  const trimmed = playerUrl.trim();
  if (!trimmed || isDeadCdn(trimmed)) return null;

  const fetchImpl = options?.fetchFn ?? fetch;
  const healthCheck: StreamHealthChecker =
    options?.healthChecker ??
    ((m3u8Url, referer) => verifyHlsManifestHealth(m3u8Url, referer, fetchImpl));

  let html = "";
  try {
    const res = await fetchImpl(trimmed, {
      headers: {
        "User-Agent": PELIS182_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "es-419,es;q=0.9",
        Referer: `${PELIS182_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!res.ok) return null;
    html = await res.text();
  } catch (err) {
    console.warn(`[PaulinitoResolver] Failed fetching ${trimmed}:`, err);
    return null;
  }

  const m3u8Url = extractPaulinitoM3u8(html);
  if (!m3u8Url) return null;

  const hosterReferer = safeOriginReferer(trimmed);
  try {
    const isHealthy = await healthCheck(m3u8Url, hosterReferer);
    if (!isHealthy) return null;
  } catch (err) {
    console.warn(`[PaulinitoResolver] Health check threw for ${m3u8Url}:`, err);
    return null;
  }

  return { m3u8Url, hosterReferer };
}
