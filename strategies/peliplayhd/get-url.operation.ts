import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  FastreamExtractor,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  type DetailedStreamHealthChecker,
  type HosterExtractor,
  type HosterMediaType,
} from "@/strategies/_shared/extractors/index";
import { PeliplayhdError, peliplayhdFetch } from "./client";
import { extractPeliplayhdRoute, toPeliplayhdUpstreamPath } from "./get-detail.operation";
import { PELIPLAYHD_BASE_URL, PELIPLAYHD_PROVIDER_ID } from "./types";

export interface PeliplayhdGetUrlDeps {
  fetchFn?: typeof fetch;
  extractor?: FastreamExtractor;
  extractors?: readonly HosterExtractor[];
  healthChecker?: DetailedStreamHealthChecker;
}

export function extractTrembedUrls(html: string): string[] {
  const matches = html.matchAll(
    /<iframe[^>]+(?:src|data-src)=["']([^"']*trembed=[^"']+)["']/gi,
  );
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const match of matches) {
    const cleaned = match[1].replace(/&#038;|&amp;/g, "&").trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    urls.push(cleaned.startsWith("http") ? cleaned : `${PELIPLAYHD_BASE_URL}${cleaned}`);
  }
  return urls;
}

export function extractIframeSrcFromHtml(html: string): string | null {
  const match = html.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (!match) return null;
  const src = match[1].replace(/&#038;|&amp;/g, "&").trim();
  return src.startsWith("http") ? src : null;
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

interface ResolvedPeliplayhdStream {
  streamUrl: string;
  referer: string;
  mediaType: HosterMediaType;
}

function formatPeliplayhdProxyUrl(entry: ResolvedPeliplayhdStream): string {
  if (entry.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(entry.streamUrl, entry.referer);
  }
  return formatM3u8ProxyUrl(entry.streamUrl, entry.referer);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];
  private readonly healthChecker?: DetailedStreamHealthChecker;

  constructor(deps: PeliplayhdGetUrlDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.extractors = deps.extractors ?? (deps.extractor ? [deps.extractor] : DEFAULT_HOSTER_EXTRACTORS);
    this.healthChecker = deps.healthChecker;
  }

  private resolveTargetPageUrl(path: string, options?: GetUrlOptions): string {
    const ctxUrl = options?.detailContext?.episodeUrl ?? options?.params?.episodeUrl;
    if (typeof ctxUrl === "string" && ctxUrl.startsWith("http")) {
      return ctxUrl;
    }

    const { isSeries, slug } = extractPeliplayhdRoute(path);
    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      toPositiveInt(options?.season) ??
      toPositiveInt(options?.detailContext?.season) ??
      toPositiveInt(options?.params?.season) ??
      (hashMatch ? Number.parseInt(hashMatch[1], 10) : undefined);
    const episode =
      toPositiveInt(options?.episode) ??
      toPositiveInt(options?.detailContext?.episode) ??
      toPositiveInt(options?.params?.episode) ??
      (hashMatch ? Number.parseInt(hashMatch[2], 10) : undefined);

    if (isSeries && season !== undefined && episode !== undefined) {
      return `${PELIPLAYHD_BASE_URL}/capitulos/${encodeURIComponent(slug)}-temporada-${season}-capitulo-${episode}/`;
    }

    return `${PELIPLAYHD_BASE_URL}${toPeliplayhdUpstreamPath(path)}`;
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const targetPageUrl = this.resolveTargetPageUrl(path, options);
    const pageHtml = await peliplayhdFetch(targetPageUrl, { fetchFn: this.fetchFn });
    const trembeds = extractTrembedUrls(pageHtml);

    if (trembeds.length === 0) {
      throw new PeliplayhdError(
        `[${PELIPLAYHD_PROVIDER_ID}] No player embeds found for ${targetPageUrl}`,
        404,
      );
    }

    const resolved: ResolvedPeliplayhdStream[] = [];
    for (const trembedUrl of trembeds) {
      if (resolved.length >= 2) break;
      try {
        const wrapperHtml = await peliplayhdFetch(trembedUrl, {
          referer: targetPageUrl,
          fetchFn: this.fetchFn,
        });
        const embedUrl = extractIframeSrcFromHtml(wrapperHtml);
        if (!embedUrl) continue;

        const extractor = findHosterExtractor("", embedUrl, this.extractors);
        if (!extractor) continue;

        const candidates = await extractHosterCandidateUrls(extractor, embedUrl, {
          referer: `${PELIPLAYHD_BASE_URL}/`,
          fetchFn: this.fetchFn,
        });
        if (candidates.length === 0) continue;

        const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
        const checkHealth: DetailedStreamHealthChecker =
          this.healthChecker ??
          (mediaType === "mp4"
            ? (videoUrl, ref) => checkDirectVideoHealth(videoUrl, ref, this.fetchFn)
            : (m3u8Url, ref) => checkHlsManifestHealth(m3u8Url, ref, this.fetchFn));
        const embedOrigin = `${new URL(embedUrl).origin}/`;
        for (const streamUrl of candidates) {
          const health = await checkHealth(streamUrl, embedOrigin);
          if (health.status === "healthy" || health.status === "transient_failure") {
            resolved.push({
              streamUrl,
              referer: health.effectiveReferer ?? embedOrigin,
              mediaType,
            });
            break;
          }
        }
      } catch (err) {
        console.warn(`[PeliPlayHD] Failed resolving embed ${trembedUrl}:`, err);
      }
    }

    if (resolved.length === 0) {
      throw new PeliplayhdError(
        `[${PELIPLAYHD_PROVIDER_ID}] Could not extract any playable HLS stream for ${targetPageUrl}`,
        422,
      );
    }

    const primary = resolved[0];
    const secondary = resolved[1];

    return {
      url: formatPeliplayhdProxyUrl(primary),
      fallbackUrl: secondary ? formatPeliplayhdProxyUrl(secondary) : undefined,
      directSegments: false,
      referer: primary.referer,
      headers: {
        Referer: primary.referer,
      },
    };
  }
}
