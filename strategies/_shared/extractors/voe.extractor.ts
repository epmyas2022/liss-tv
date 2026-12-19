import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const MAX_REDIRECT_DEPTH = 3;
const VOE_FETCH_TIMEOUT_MS = 5_000;
const VOE_NOISE_TOKENS: readonly string[] = ["@$", "^^", "~@", "%?", "*~", "!!", "#&"];
const VOE_CHAR_SHIFT = 3;

function applyRot13(input: string): string {
  return input.replace(/[a-zA-Z]/g, (char) => {
    const code = char.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
}

function pickHttpStreamUrl(payload: Record<string, unknown>): string | null {
  for (const key of ["source", "hls", "fallback"] as const) {
    const candidate = payload[key];
    if (
      typeof candidate === "string" &&
      (candidate.startsWith("http://") || candidate.startsWith("https://"))
    ) {
      return candidate;
    }
  }
  return null;
}

function decodeObfuscatedVoeToken(raw: string): string | null {
  try {
    let cleaned = applyRot13(raw);
    for (const token of VOE_NOISE_TOKENS) {
      cleaned = cleaned.split(token).join("");
    }
    const firstDecoded = Buffer.from(cleaned, "base64").toString("utf-8");
    const shifted = [...firstDecoded]
      .map((char) => String.fromCharCode(char.charCodeAt(0) - VOE_CHAR_SHIFT))
      .join("");
    const reversed = shifted.split("").reverse().join("");
    const jsonText = Buffer.from(reversed, "base64").toString("utf-8");
    const parsed: unknown = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return pickHttpStreamUrl(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

export function decodeVoeJsonPayload(html: string): string | null {
  const scriptMatches = html.matchAll(
    /<script[^>]*type=['"]application\/json['"][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const match of scriptMatches) {
    try {
      const parsed: unknown = JSON.parse(match[1]);
      const encoded = Array.isArray(parsed) ? parsed[0] : parsed;
      if (typeof encoded !== "string" || encoded.length === 0) continue;

      const streamUrl = decodeObfuscatedVoeToken(encoded);
      if (streamUrl) return streamUrl;
    } catch {
      // Ignore unrelated or malformed JSON scripts and continue to fallback extractors
    }
  }
  return null;
}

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

const VOE_CHALLENGE_PATTERN =
  /<altcha-widget\b|confirm\s+you(?:'|&#0*39;|’)?re\s+human/i;

export function isVoeChallengeHtml(html: string): boolean {
  return VOE_CHALLENGE_PATTERN.test(html);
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
    const res = await fetchImpl(embedUrl, {
      headers,
      signal: AbortSignal.timeout(VOE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    if (isVoeChallengeHtml(html)) {
      return null;
    }

    const redirectMatch = html.match(/window\.location\.href\s*=\s*['"]([^'"]+)['"]/);
    if (redirectMatch) {
      const nextUrl = new URL(redirectMatch[1], embedUrl).href;
      return extractVoeM3u8(nextUrl, options, depth + 1);
    }

    const jsonPayloadStream = decodeVoeJsonPayload(html);
    if (jsonPayloadStream) return jsonPayloadStream;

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
  readonly priority = 1;

  canHandle(serverName: string, embedUrl = ""): boolean {
    return `${serverName} ${embedUrl}`.toLowerCase().includes("voe");
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractVoeM3u8(embedUrl, options);
  }
}
