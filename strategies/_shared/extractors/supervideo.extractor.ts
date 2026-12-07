import {
  extractM3u8FromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const REQUEST_TIMEOUT_MS = 10_000;

const SUPERVIDEO_KEYWORDS: readonly string[] = ["supervideo", "superplayer", "supercdn"];

const PACKED_SCRIPT_REGEX =
  /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/;

function isUsableStreamUrl(url: string | null): url is string {
  if (!url) return false;
  if (isDeadCdn(url)) return false;
  if (url.toLowerCase().includes("aviso.mp4")) return false;
  return true;
}

export async function extractSupervideoM3u8(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  if (isDeadCdn(embedUrl)) return null;

  const fetchImpl = options?.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    "User-Agent": DESKTOP_USER_AGENT,
  };
  if (options?.referer) {
    headers.Referer = options.referer;
  }

  try {
    const res = await fetchImpl(embedUrl, {
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    for (const packedMatch of html.matchAll(new RegExp(PACKED_SCRIPT_REGEX.source, "g"))) {
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (unpacked) {
        const stream = extractM3u8FromUnpacked(unpacked, embedUrl);
        if (isUsableStreamUrl(stream)) return stream;
      }
    }

    const rawStream = extractM3u8FromUnpacked(html, embedUrl);
    if (isUsableStreamUrl(rawStream)) return rawStream;

    return null;
  } catch (err) {
    console.warn(`[SupervideoExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class SupervideoExtractor implements HosterExtractor {
  readonly name = "supervideo";
  readonly priority = 5;

  canHandle(serverName: string, embedUrl = ""): boolean {
    const combined = `${serverName} ${embedUrl}`.toLowerCase();
    return SUPERVIDEO_KEYWORDS.some((keyword) => combined.includes(keyword));
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractSupervideoM3u8(embedUrl, options);
  }
}
