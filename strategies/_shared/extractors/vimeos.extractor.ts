import {
  extractM3u8FromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const VIMEOS_FETCH_TIMEOUT_MS = 8_000;

export async function extractVimeosM3u8(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  if (!embedUrl || isDeadCdn(embedUrl)) return null;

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
      signal: AbortSignal.timeout(VIMEOS_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const packedMatches = html.matchAll(
      /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/g,
    );

    for (const packedMatch of packedMatches) {
      const unpacked = unpackDeanEdwards(packedMatch[0]);
      if (unpacked) {
        const extracted = extractM3u8FromUnpacked(unpacked, embedUrl);
        if (extracted && !isDeadCdn(extracted)) {
          return extracted;
        }
      }
    }

    const rawStream = extractM3u8FromUnpacked(html, embedUrl);
    if (rawStream && !isDeadCdn(rawStream)) {
      return rawStream;
    }

    return null;
  } catch (err) {
    console.warn(`[VimeosExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class VimeosExtractor implements HosterExtractor {
  readonly name = "vimeos";
  readonly priority = 0;

  canHandle(serverName: string, embedUrl = ""): boolean {
    return `${serverName} ${embedUrl}`.toLowerCase().includes("vimeos");
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractVimeosM3u8(embedUrl, options);
  }
}
