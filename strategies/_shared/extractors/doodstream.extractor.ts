import crypto from "crypto";
import { isDeadCdn } from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor, HosterMediaType } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DOOD_FETCH_TIMEOUT_MS = 6_000;
const RANDOM_SUFFIX_LENGTH = 10;
const RANDOM_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const DOODSTREAM_KEYWORDS: readonly string[] = [
  "dood",
  "d000d",
  "d0000d",
  "ds2play",
  "ds2video",
  "my3cloud",
  "myvidplay",
  "doply",
  "dsvplay",
  "d-s.io",
];

const CHALLENGE_PATTERN =
  /<altcha-widget\b|confirm\s+you(?:'|&#0*39;|’)?re\s+human|just\s+a\s+moment|cf-challenge|challenge-platform/i;

function generateRandomAlnum(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += RANDOM_ALPHABET[bytes[i] % RANDOM_ALPHABET.length];
  }
  return out;
}

export async function extractDoodstreamMp4(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  if (!embedUrl || isDeadCdn(embedUrl)) return null;

  const fetchImpl = options?.fetchFn ?? fetch;
  const initialHeaders: Record<string, string> = {
    "User-Agent": DESKTOP_USER_AGENT,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    ...(options?.referer ? { Referer: options.referer } : {}),
  };

  try {
    const embedRes = await fetchImpl(embedUrl, {
      headers: initialHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(DOOD_FETCH_TIMEOUT_MS),
    });
    if (!embedRes.ok) return null;

    const html = await embedRes.text();
    if (CHALLENGE_PATTERN.test(html)) return null;

    const passMatch = html.match(/\/pass_md5\/[^'"\s]+/);
    if (!passMatch) return null;

    const finalEmbedUrl = embedRes.url || embedUrl;
    let finalOrigin: string;
    try {
      finalOrigin = new URL(finalEmbedUrl).origin;
    } catch {
      return null;
    }

    const passPath = passMatch[0];
    const token = passPath.split("/").filter(Boolean).pop();
    if (!token) return null;

    const passRes = await fetchImpl(`${finalOrigin}${passPath}`, {
      headers: {
        "User-Agent": DESKTOP_USER_AGENT,
        Referer: finalEmbedUrl,
      },
      signal: AbortSignal.timeout(DOOD_FETCH_TIMEOUT_MS),
    });
    if (!passRes.ok) return null;

    const baseVideoUrl = (await passRes.text()).trim();
    if (
      (!baseVideoUrl.startsWith("http://") && !baseVideoUrl.startsWith("https://")) ||
      isDeadCdn(baseVideoUrl)
    ) {
      return null;
    }

    const suffix = generateRandomAlnum(RANDOM_SUFFIX_LENGTH);
    return `${baseVideoUrl}${suffix}?token=${encodeURIComponent(token)}&expiry=${Date.now()}`;
  } catch (err) {
    console.warn(`[DoodstreamExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class DoodstreamExtractor implements HosterExtractor {
  readonly name = "doodstream";
  readonly priority = 1;
  readonly mediaType: HosterMediaType = "mp4";

  canHandle(serverName: string, embedUrl = ""): boolean {
    const combined = `${serverName} ${embedUrl}`.toLowerCase();
    return DOODSTREAM_KEYWORDS.some((keyword) => combined.includes(keyword));
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractDoodstreamMp4(embedUrl, options);
  }
}
