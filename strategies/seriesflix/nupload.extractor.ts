import { isDeadCdn } from "@/strategies/_shared/extractors/index";
import { SERIESFLIX_USER_AGENT } from "./client";
import { SERIESFLIX_BASE_URL } from "./types";

const NUPLOAD_TIMEOUT_MS = 7_000;

export interface NuploadExtractedStream {
  url: string;
  referer: string;
}

export type NuploadWatchResult =
  | { kind: "hls"; url: string; referer: string }
  | { kind: "iframe"; iframeUrl: string; referer: string };

export function extractIframeFromNuploadHtml(html: string): string | null {
  const match = html.match(/<iframe[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  if (!match?.[1]) return null;
  const candidate = match[1].trim();
  return isDeadCdn(candidate) ? null : candidate;
}

export function decodeNuploadHlsFromHtml(html: string): string | null {
  const arrMatch = html.match(/var\s+[A-Za-z0-9_]+\s*=\s*(\["[^"]+"(?:,"[^"]+")*\]);/);
  const offMatch = html.match(/replace\(\/\\D\/g,\s*['"]{2}\)\)\s*-\s*(\d+)/);
  const seszMatch = html.match(/\bsesz\s*=\s*["']([^"']+)["']/);

  if (!arrMatch || !offMatch || !seszMatch) return null;

  try {
    const tokens = JSON.parse(arrMatch[1]) as unknown;
    if (!Array.isArray(tokens) || tokens.length === 0) return null;

    const offset = Number.parseInt(offMatch[1], 10);
    if (!Number.isFinite(offset)) return null;

    let decodedHost = "";
    for (const token of tokens) {
      if (typeof token !== "string") return null;
      const digits = Buffer.from(token, "base64").toString("utf8").replace(/\D/g, "");
      if (!digits) return null;
      const codePoint = Number.parseInt(digits, 10) - offset;
      if (codePoint < 32 || codePoint > 126) return null;
      decodedHost += String.fromCharCode(codePoint);
    }

    if (!/^https?:\/\//i.test(decodedHost) || isDeadCdn(decodedHost)) {
      return null;
    }

    const separator = decodedHost.includes("?") ? "&" : "?";
    return `${decodedHost}${separator}s=${encodeURIComponent(seszMatch[1])}`;
  } catch {
    return null;
  }
}

export function extractIframeFallbackFromNuploadUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname.includes("/iframe")) {
      const inner = parsed.searchParams.get("url")?.trim();
      if (inner && /^https?:\/\//i.test(inner)) {
        return inner;
      }
    }
  } catch {
    // Not a valid URL
  }
  return null;
}

export async function extractNuploadWatchTarget(
  watchUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<NuploadWatchResult | null> {
  if (!watchUrl || isDeadCdn(watchUrl)) return null;

  let watchOrigin = "https://nupload.my/";
  try {
    watchOrigin = `${new URL(watchUrl).origin}/`;
  } catch {
    return null;
  }

  try {
    const res = await fetchFn(watchUrl, {
      headers: {
        "User-Agent": SERIESFLIX_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: `${SERIESFLIX_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(NUPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const hlsUrl = decodeNuploadHlsFromHtml(html);
    if (hlsUrl) {
      return {
        kind: "hls",
        url: hlsUrl,
        referer: watchOrigin,
      };
    }

    const iframeUrl = extractIframeFromNuploadHtml(html);
    if (iframeUrl) {
      return {
        kind: "iframe",
        iframeUrl,
        referer: watchOrigin,
      };
    }

    return null;
  } catch (err) {
    console.warn(`[SeriesFlix] Nupload extraction failed for ${watchUrl}:`, err);
    return null;
  }
}

export async function extractNuploadM3u8(
  watchUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<NuploadExtractedStream | null> {
  const target = await extractNuploadWatchTarget(watchUrl, fetchFn);
  if (!target || target.kind !== "hls") return null;
  return { url: target.url, referer: target.referer };
}
