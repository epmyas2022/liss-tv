import {
  extractM3u8CandidatesFromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

// Must match BROWSER_UA in utils/browser.ts because supercdn.ws binds manifest tokens to User-Agent
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const SUPERVIDEO_FETCH_TIMEOUT_MS = 10_000;
const SUPERVIDEO_KEYWORDS: readonly string[] = ["supervideo", "superplayer", "supercdn"];
const PACKED_SCRIPT_PATTERN =
  /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/;

function isValidPlayableUrl(url: string): boolean {
  if (!url || isDeadCdn(url)) return false;
  return !url.toLowerCase().includes("aviso.mp4");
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
      signal: AbortSignal.timeout(SUPERVIDEO_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const packedMatch = html.match(PACKED_SCRIPT_PATTERN);
    if (packedMatch) {
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (unpacked) {
        const streams = extractM3u8CandidatesFromUnpacked(unpacked, embedUrl).filter(
          isValidPlayableUrl,
        );
        if (streams.length > 0) return streams[0];
      }
    }

    const directStreams = extractM3u8CandidatesFromUnpacked(html, embedUrl).filter(
      isValidPlayableUrl,
    );
    return directStreams[0] ?? null;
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
