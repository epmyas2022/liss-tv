import { isDeadCdn } from "./dean-edwards";
import type { HosterExtractOptions, HosterExtractor } from "./types";

export const OKRU_REFERER = "https://ok.ru/";
const OKRU_TIMEOUT_MS = 8_000;
const OKRU_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const OKRU_QUALITY_RANK: Readonly<Record<string, number>> = {
  mobile: 1,
  lowest: 2,
  low: 3,
  sd: 4,
  hd: 5,
  full: 6,
  quad: 7,
  ultra: 8,
};

const OKRU_QUALITY_HEIGHT: Readonly<Record<string, number>> = {
  mobile: 144,
  lowest: 240,
  low: 360,
  sd: 480,
  hd: 720,
  full: 1080,
  quad: 1440,
  ultra: 2160,
};

interface OkRuVideoEntry {
  name?: unknown;
  url?: unknown;
}

interface OkRuMovieInfo {
  title?: unknown;
  duration?: unknown;
}

interface OkRuRawMetadata {
  movie?: OkRuMovieInfo | null;
  hlsManifestUrl?: unknown;
  ondemandHls?: unknown;
  hlsMasterPlaylistUrl?: unknown;
  videos?: unknown;
}

export interface OkRuVideoMetadata {
  videoId: string;
  embedUrl: string;
  title: string;
  durationSeconds: number | null;
  hlsUrls: string[];
  mp4Url: string | null;
  maxQualityHeight: number | null;
  availableQualities: string[];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

const IFRAME_TAG_REGEX = /<iframe\b([^>]*)>/i;
const IFRAME_SRC_ATTR_REGEX = /(?:^|\s)src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>]+))/i;

export function extractIframeSrc(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const iframeTagMatch = trimmed.match(IFRAME_TAG_REGEX);
  let candidate: string;
  if (iframeTagMatch) {
    const srcMatch = iframeTagMatch[1].match(IFRAME_SRC_ATTR_REGEX);
    const extracted = srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? "";
    candidate = decodeHtmlEntities(extracted).trim();
  } else {
    candidate = trimmed;
  }

  if (!candidate) return null;
  if (candidate.startsWith("//")) {
    return `https:${candidate}`;
  }
  return candidate;
}

export function normalizeOkRuUrl(
  rawInput: string,
): { videoId: string; embedUrl: string } | null {
  const candidate = extractIframeSrc(rawInput);
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (!/(?:^|\.)(?:ok\.ru|odnoklassniki\.ru)$/i.test(parsed.hostname)) {
    return null;
  }

  const pathMatch = parsed.pathname.match(/\/(?:video|videoembed)\/(\d{7,18})(?:\/|$)/i);
  if (!pathMatch) return null;

  const videoId = pathMatch[1];
  return {
    videoId,
    embedUrl: `https://ok.ru/videoembed/${videoId}`,
  };
}

function pickBestOkRuMp4Url(videos: unknown): string | null {
  if (!Array.isArray(videos) || videos.length === 0) return null;

  let bestUrl: string | null = null;
  let bestRank = -1;

  for (let i = 0; i < videos.length; i++) {
    const entry = videos[i] as OkRuVideoEntry | null;
    const rawUrl = typeof entry?.url === "string" ? entry.url.trim() : "";
    if (!/^https?:\/\//i.test(rawUrl) || isDeadCdn(rawUrl)) continue;

    const qualityName = typeof entry?.name === "string" ? entry.name.toLowerCase() : "";
    const rank = (OKRU_QUALITY_RANK[qualityName] ?? 0) * 100 + i;
    if (rank >= bestRank) {
      bestRank = rank;
      bestUrl = rawUrl;
    }
  }

  return bestUrl;
}

function extractOkRuQualities(videos: unknown): {
  maxQualityHeight: number | null;
  availableQualities: string[];
} {
  if (!Array.isArray(videos) || videos.length === 0) {
    return { maxQualityHeight: null, availableQualities: [] };
  }

  const heights = new Set<number>();
  for (const rawEntry of videos) {
    const entry = rawEntry as OkRuVideoEntry | null;
    const rawUrl = typeof entry?.url === "string" ? entry.url.trim() : "";
    if (!/^https?:\/\//i.test(rawUrl) || isDeadCdn(rawUrl)) continue;

    const qualityName = typeof entry?.name === "string" ? entry.name.trim().toLowerCase() : "";
    const height = OKRU_QUALITY_HEIGHT[qualityName];
    if (height !== undefined) {
      heights.add(height);
    }
  }

  if (heights.size === 0) {
    return { maxQualityHeight: null, availableQualities: [] };
  }

  const sorted = Array.from(heights).sort((a, b) => a - b);
  return {
    maxQualityHeight: sorted[sorted.length - 1],
    availableQualities: sorted.map((h) => `${h}p`),
  };
}

function parseDurationSeconds(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw === "string" && /^\d+(?:\.\d+)?$/.test(raw.trim())) {
    const parsed = Number.parseFloat(raw.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : null;
  }
  return null;
}

export function parseOkRuMetadataFromHtml(
  html: string,
  videoId = "",
  embedUrl = "",
): OkRuVideoMetadata | null {
  const optionsMatch =
    html.match(/data-options="([^"]+)"/i) ?? html.match(/data-options='([^']+)'/i);
  if (!optionsMatch) return null;

  try {
    const outer = JSON.parse(decodeHtmlEntities(optionsMatch[1])) as {
      flashvars?: { metadata?: unknown };
    };
    const rawMeta = outer.flashvars?.metadata;
    const meta = (
      typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta
    ) as OkRuRawMetadata | null;
    if (!meta || typeof meta !== "object") return null;

    const hlsUrls: string[] = [];
    const seen = new Set<string>();

    for (const rawHls of [meta.hlsManifestUrl, meta.ondemandHls, meta.hlsMasterPlaylistUrl]) {
      const url = typeof rawHls === "string" ? rawHls.trim() : "";
      if (!/^https?:\/\//i.test(url) || isDeadCdn(url) || seen.has(url)) continue;
      seen.add(url);
      hlsUrls.push(url);
    }

    const mp4Url = pickBestOkRuMp4Url(meta.videos);
    const { maxQualityHeight, availableQualities } = extractOkRuQualities(meta.videos);
    const title = typeof meta.movie?.title === "string" ? meta.movie.title.trim() : "";
    const durationSeconds = parseDurationSeconds(meta.movie?.duration);

    return {
      videoId,
      embedUrl,
      title,
      durationSeconds,
      hlsUrls,
      mp4Url,
      maxQualityHeight,
      availableQualities,
    };
  } catch {
    return null;
  }
}

export async function fetchOkRuMetadata(
  rawUrlOrIframe: string,
  fetchFn: typeof fetch = fetch,
  referer?: string,
): Promise<OkRuVideoMetadata | null> {
  const normalized = normalizeOkRuUrl(rawUrlOrIframe);
  if (!normalized) return null;

  try {
    const res = await fetchFn(normalized.embedUrl, {
      headers: {
        "User-Agent": OKRU_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        ...(referer ? { Referer: referer } : {}),
      },
      redirect: "follow",
      signal: AbortSignal.timeout(OKRU_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return parseOkRuMetadataFromHtml(
      await res.text(),
      normalized.videoId,
      normalized.embedUrl,
    );
  } catch (err) {
    console.warn(`[OkRuExtractor] Failed for ${normalized.embedUrl}:`, err);
    return null;
  }
}

export class OkRuExtractor implements HosterExtractor {
  readonly name = "okru";
  readonly priority = 15;
  readonly mediaType = "hls" as const;

  canHandle(serverName: string, embedUrl: string): boolean {
    const lowerName = serverName.toLowerCase();
    if (lowerName.includes("okru") || lowerName.includes("ok.ru") || lowerName === "ok") {
      return true;
    }
    return normalizeOkRuUrl(embedUrl) !== null;
  }

  async extractCandidates(
    embedUrl: string,
    options?: HosterExtractOptions,
  ): Promise<string[]> {
    const meta = await fetchOkRuMetadata(
      embedUrl,
      options?.fetchFn ?? fetch,
      options?.referer,
    );
    if (!meta) return [];
    const results = [...meta.hlsUrls];
    if (meta.mp4Url && !results.includes(meta.mp4Url)) {
      results.push(meta.mp4Url);
    }
    return results;
  }

  async extract(
    embedUrl: string,
    options?: HosterExtractOptions,
  ): Promise<string | null> {
    const candidates = await this.extractCandidates(embedUrl, options);
    return candidates[0] ?? null;
  }
}
