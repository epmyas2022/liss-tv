import {
  extractM3u8CandidatesFromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const VIDHIDE_FETCH_TIMEOUT_MS = 5_000;
const VIDHIDE_KEYWORDS: readonly string[] = ["vidhide", "morencius", "filelions", "lion"];

export async function extractVidhideCandidates(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string[]> {
  if (isDeadCdn(embedUrl)) return [];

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
      signal: AbortSignal.timeout(VIDHIDE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return [];

    const html = await res.text();
    const packedMatch = html.match(
      /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/,
    );
    if (packedMatch) {
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (unpacked) {
        const streams = extractM3u8CandidatesFromUnpacked(unpacked, embedUrl).filter(
          (url) => !isDeadCdn(url),
        );
        if (streams.length > 0) return streams;
      }
    }

    return extractM3u8CandidatesFromUnpacked(html, embedUrl).filter(
      (url) => !isDeadCdn(url),
    );
  } catch (err) {
    console.warn(`[VidhideExtractor] Extraction failed for ${embedUrl}:`, err);
    return [];
  }
}

export async function extractVidhideM3u8(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  const candidates = await extractVidhideCandidates(embedUrl, options);
  return candidates[0] ?? null;
}

export class VidhideExtractor implements HosterExtractor {
  readonly name = "vidhide";
  readonly priority = 2;

  canHandle(serverName: string, embedUrl = ""): boolean {
    const combined = `${serverName} ${embedUrl}`.toLowerCase();
    return VIDHIDE_KEYWORDS.some((keyword) => combined.includes(keyword));
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractVidhideM3u8(embedUrl, options);
  }

  async extractCandidates(embedUrl: string, options?: HosterExtractOptions): Promise<string[]> {
    return extractVidhideCandidates(embedUrl, options);
  }
}
