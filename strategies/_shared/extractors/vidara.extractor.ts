import { isDeadCdn } from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const VIDARA_FETCH_TIMEOUT_MS = 7_000;
const VIDARA_API_PATH = "/api/stream";
const VIDARA_KEYWORDS: readonly string[] = ["vidara", "vjobaio"];
// Vidara serves plain MPEG-TS HLS without disguised-image segments, so it is preferred
// over the generic hosters when a provider offers it.
const VIDARA_PRIORITY = -1;

interface VidaraEmbedTarget {
  origin: string;
  filecode: string;
}

function parseVidaraEmbed(embedUrl: string): VidaraEmbedTarget | null {
  try {
    const parsed = new URL(embedUrl);
    const filecode = parsed.pathname.split("/").filter(Boolean).pop();
    return filecode ? { origin: parsed.origin, filecode } : null;
  } catch {
    return null;
  }
}

function pickStreamUrl(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  const candidate = record.streaming_url ?? record.url;
  if (typeof candidate !== "string" || !/^https?:\/\//i.test(candidate)) return null;
  return isDeadCdn(candidate) ? null : candidate;
}

export async function extractVidaraM3u8(
  embedUrl: string,
  options?: HosterExtractOptions,
): Promise<string | null> {
  const target = parseVidaraEmbed(embedUrl);
  if (!target) return null;

  const fetchImpl = options?.fetchFn ?? fetch;
  try {
    const res = await fetchImpl(`${target.origin}${VIDARA_API_PATH}`, {
      method: "POST",
      headers: {
        "User-Agent": DESKTOP_USER_AGENT,
        "Content-Type": "application/json",
        Referer: embedUrl,
        Origin: target.origin,
      },
      body: JSON.stringify({ filecode: target.filecode, device: "web" }),
      signal: AbortSignal.timeout(VIDARA_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return pickStreamUrl(await res.json());
  } catch (err) {
    console.warn(`[VidaraExtractor] Extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export class VidaraExtractor implements HosterExtractor {
  readonly name = "vidara";
  readonly priority = VIDARA_PRIORITY;

  canHandle(serverName: string, embedUrl = ""): boolean {
    const combined = `${serverName} ${embedUrl}`.toLowerCase();
    return VIDARA_KEYWORDS.some((keyword) => combined.includes(keyword));
  }

  async extract(embedUrl: string, options?: HosterExtractOptions): Promise<string | null> {
    return extractVidaraM3u8(embedUrl, options);
  }
}
