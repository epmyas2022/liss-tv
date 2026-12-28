import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  FastreamExtractor,
  checkHlsManifestHealth,
  formatM3u8ProxyUrl,
} from "@/strategies/_shared/extractors/index";
import { PeliplayhdError, peliplayhdFetch } from "./client";
import { extractPeliplayhdRoute, toPeliplayhdUpstreamPath } from "./get-detail.operation";
import { PELIPLAYHD_BASE_URL, PELIPLAYHD_PROVIDER_ID } from "./types";

export interface PeliplayhdGetUrlDeps {
  fetchFn?: typeof fetch;
  extractor?: FastreamExtractor;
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

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn: typeof fetch;
  private readonly extractor: FastreamExtractor;

  constructor(deps: PeliplayhdGetUrlDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.extractor = deps.extractor ?? new FastreamExtractor();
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

    const resolved: { m3u8Url: string; referer: string }[] = [];
    for (const trembedUrl of trembeds) {
      if (resolved.length >= 2) break;
      try {
        const wrapperHtml = await peliplayhdFetch(trembedUrl, {
          referer: targetPageUrl,
          fetchFn: this.fetchFn,
        });
        const embedUrl = extractIframeSrcFromHtml(wrapperHtml);
        if (!embedUrl || !this.extractor.canHandle("", embedUrl)) continue;

        const candidates = await this.extractor.extractCandidates(embedUrl, {
          referer: `${PELIPLAYHD_BASE_URL}/`,
          fetchFn: this.fetchFn,
        });
        if (candidates.length === 0) continue;

        const embedOrigin = `${new URL(embedUrl).origin}/`;
        for (const m3u8Url of candidates) {
          const health = await checkHlsManifestHealth(m3u8Url, embedOrigin, this.fetchFn);
          if (health.status === "healthy" || health.status === "transient_failure") {
            resolved.push({
              m3u8Url,
              referer: health.effectiveReferer ?? embedOrigin,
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
      url: formatM3u8ProxyUrl(primary.m3u8Url, primary.referer),
      fallbackUrl: secondary ? formatM3u8ProxyUrl(secondary.m3u8Url, secondary.referer) : undefined,
      directSegments: false,
      headers: {
        Referer: primary.referer,
      },
    };
  }
}
