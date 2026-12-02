import { fetchFlare } from "@/utils/flaresolverr";
import {
  extractM3u8FromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const FETCH_TIMEOUT_MS = 6_000;
const MAX_NESTED_DEPTH = 2;
const STREAMWISH_KEYWORDS: readonly string[] = ["wish", "swish", "hglink", "hanerix"];

const STREAMWISH_MIRRORS: readonly string[] = [
  "hanerix.com",
  "swishsrv.com",
  "embedwish.com",
  "sfastwish.com",
  "wishonly.site",
  "swhoi.com",
  "flaswish.com",
  "streamwish.to",
  "strwish.com",
  "hglink.to",
];

function isBlockedOrLoaderHtml(text: string): boolean {
  return (
    text.includes("will not allow") ||
    text.includes("embedded it") ||
    text.includes("To protect your security") ||
    text.includes("Page is loading") ||
    text.includes("loading-container")
  );
}

function isPlayerHtml(content: string | null): boolean {
  if (!content) return false;
  return (
    content.includes("eval(") ||
    content.includes(".m3u8") ||
    content.includes("jwplayer") ||
    content.includes("sources") ||
    content.includes("links") ||
    content.includes("<iframe") ||
    content.includes("window.location")
  );
}

function buildRefererCandidates(url: string, callerReferer?: string): (string | undefined)[] {
  let originReferer: string | undefined;
  try {
    const parsed = new URL(url);
    originReferer = `${parsed.protocol}//${parsed.host}/`;
  } catch {
    originReferer = undefined;
  }

  const rawCandidates: (string | undefined)[] = [originReferer, undefined, callerReferer];
  const unique: (string | undefined)[] = [];
  for (const candidate of rawCandidates) {
    if (!unique.includes(candidate)) {
      unique.push(candidate);
    }
  }
  return unique;
}

async function fetchStreamwishPage(
  url: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const refererCandidates = buildRefererCandidates(url, options?.referer);

  for (const referer of refererCandidates) {
    try {
      const headers: Record<string, string> = {
        "User-Agent": DESKTOP_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      };
      if (referer) {
        headers.Referer = referer;
      }

      const res = await fetchImpl(url, {
        headers,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });

      if (!res.ok) continue;

      const text = await res.text();
      if (isBlockedOrLoaderHtml(text)) continue;
      if (text.length > 50) return text;
    } catch {
      // Try next referer candidate
    }
  }

  if (options?.fetchFn) {
    return null;
  }

  try {
    const originReferer = refererCandidates[0];
    const flareRes = await fetchFlare(url, {
      headers: originReferer ? { Referer: originReferer } : {},
    });
    if (flareRes.ok) {
      const flareHtml = await flareRes.text();
      if (flareHtml && flareHtml.length > 50) return flareHtml;
    }
  } catch (err) {
    console.warn(`[StreamwishExtractor] FlareSolverr fallback failed for ${url}:`, err);
  }

  return null;
}

export async function extractStreamwishM3u8(
  embedUrl: string,
  optionsOrDepth?: HosterExtractOptions | number,
  explicitDepth?: number,
): Promise<string | null> {
  const options: HosterExtractOptions | undefined =
    typeof optionsOrDepth === "number" ? undefined : optionsOrDepth;
  const depth =
    typeof optionsOrDepth === "number" ? optionsOrDepth : (explicitDepth ?? 0);

  if (depth > MAX_NESTED_DEPTH || isDeadCdn(embedUrl)) return null;

  try {
    let targetUrl = embedUrl;
    let html = await fetchStreamwishPage(targetUrl, options);
    if (!isPlayerHtml(html)) {
      html = null;
    }

    if (!html) {
      try {
        const parsed = new URL(targetUrl);
        for (const mirror of STREAMWISH_MIRRORS) {
          if (parsed.hostname.includes(mirror)) continue;
          const alternateUrl = `${parsed.protocol}//${mirror}${parsed.pathname}${parsed.search}`;
          const altHtml = await fetchStreamwishPage(alternateUrl, options);
          if (isPlayerHtml(altHtml)) {
            html = altHtml;
            targetUrl = alternateUrl;
            break;
          }
        }
      } catch (err) {
        console.warn(`[StreamwishExtractor] Mirror fallback URL parse failed:`, err);
      }
    }

    if (!html) return null;

    const redirectMatch = html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
    if (redirectMatch) {
      const nextUrl = new URL(redirectMatch[1], targetUrl).href;
      return extractStreamwishM3u8(nextUrl, options, depth + 1);
    }

    const iframeMatch = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
    if (iframeMatch) {
      const iframeUrl = new URL(iframeMatch[1], targetUrl).href;
      if (iframeUrl !== targetUrl) {
        const streamFromIframe = await extractStreamwishM3u8(iframeUrl, options, depth + 1);
        if (streamFromIframe) return streamFromIframe;
      }
    }

    const packedMatch = html.match(
      /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/,
    );
    if (packedMatch) {
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (unpacked) {
        const stream = extractM3u8FromUnpacked(unpacked, targetUrl);
        if (stream && !isDeadCdn(stream)) return stream;
      }
    }

    const rawStream = extractM3u8FromUnpacked(html, targetUrl);
    if (rawStream && !isDeadCdn(rawStream)) return rawStream;

    return null;
  } catch (err) {
    console.warn(`[StreamwishExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class StreamwishExtractor implements HosterExtractor {
  readonly name = "streamwish";
  readonly priority = 1;

  canHandle(serverName: string, embedUrl = ""): boolean {
    const combined = `${serverName} ${embedUrl}`.toLowerCase();
    return STREAMWISH_KEYWORDS.some((keyword) => combined.includes(keyword));
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractStreamwishM3u8(embedUrl, options);
  }
}
