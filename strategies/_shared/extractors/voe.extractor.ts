import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MAX_REDIRECT_DEPTH = 3;

function extractStreamFromBase64Tokens(html: string): string | null {
  const b64Candidates = html.matchAll(/['"]([A-Za-z0-9+/=]{20,})['"]/g);
  for (const match of b64Candidates) {
    const token = match[1];
    for (const candidate of [token, token.split("").reverse().join("")]) {
      try {
        const decoded = Buffer.from(candidate, "base64").toString("utf-8");
        const m3u8Match = decoded.match(/(https?:\/\/[^\s'"\\]+\.m3u8[^\s'"\\]*)/);
        if (m3u8Match) return m3u8Match[1];
        const hlsJson = decoded.match(/"hls"\s*:\s*"([^"]+)"/);
        if (hlsJson) return hlsJson[1];
      } catch {
        // Ignore non-base64 tokens
      }
    }
  }
  return null;
}

export async function extractVoeM3u8(
  embedUrl: string,
  options?: HosterExtractOptions,
  depth = 0,
): Promise<string | null> {
  if (depth > MAX_REDIRECT_DEPTH) return null;

  const fetchImpl = options?.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    "User-Agent": DESKTOP_USER_AGENT,
  };
  if (options?.referer) {
    headers.Referer = options.referer;
  }

  try {
    const res = await fetchImpl(embedUrl, { headers });
    if (!res.ok) return null;

    const html = await res.text();
    const redirectMatch = html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
    if (redirectMatch) {
      const nextUrl = new URL(redirectMatch[1], embedUrl).href;
      return extractVoeM3u8(nextUrl, options, depth + 1);
    }

    const hlsMatch = html.match(/'hls':\s*'([^']+)'/) || html.match(/"hls":\s*"([^"]+)"/);
    if (hlsMatch) return hlsMatch[1];

    const mp4Match = html.match(/'mp4':\s*'([^']+)'/) || html.match(/"mp4":\s*"([^"]+)"/);
    if (mp4Match) return mp4Match[1];

    const decodedStream = extractStreamFromBase64Tokens(html);
    if (decodedStream) return decodedStream;

    const directMatch = html.match(/(https?:\/\/[^\s'"\\]+\.m3u8[^\s'"\\]*)/);
    if (directMatch) return directMatch[1];

    return null;
  } catch (err) {
    console.warn(`[VoeExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class VoeExtractor implements HosterExtractor {
  readonly name = "voe";
  readonly priority = 2;

  canHandle(serverName: string, embedUrl = ""): boolean {
    return `${serverName} ${embedUrl}`.toLowerCase().includes("voe");
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractVoeM3u8(embedUrl, options);
  }
}
