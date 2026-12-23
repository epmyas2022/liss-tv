import * as cheerio from "cheerio";
import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  type DetailedStreamHealthChecker,
  type HosterMediaType,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { LacartoonsError, lacartoonsFetch } from "./client";
import {
  extractEmbedOriginCandidates,
  extractOkRuCandidates,
  extractTurboembedCandidates,
} from "./extractors";
import {
  extractLacartoonsSerieId,
  parseLacartoonsDetail,
  toLacartoonsUpstreamUrl,
} from "./get-detail.operation";
import {
  LACARTOONS_BASE_URL,
  LACARTOONS_PROVIDER_ID,
  type LacartoonsExtractedCandidate,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;

export interface LacartoonsGetUrlDeps {
  fetchFn?: typeof fetch;
  healthChecker?: StreamHealthChecker;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

function normalizeEmbedSrc(rawSrc?: string): string | null {
  const trimmed = rawSrc?.trim() ?? "";
  if (!trimmed) return null;
  const sanitized = trimmed.split(/["'\s<>]/)[0] ?? "";
  if (!sanitized) return null;
  if (sanitized.startsWith("//")) return `https:${sanitized}`;
  if (/^https?:\/\//i.test(sanitized)) return sanitized;
  return null;
}

export function parseLacartoonsEpisodeIframes(html: string): string[] {
  const $ = cheerio.load(html);
  const iframes: string[] = [];
  const seen = new Set<string>();

  $("iframe").each((_, el) => {
    const src = normalizeEmbedSrc($(el).attr("src") || $(el).attr("data-src"));
    if (!src || seen.has(src)) return;
    if (/youtube\.com|youtu\.be|facebook\.com|google\.com/i.test(src)) return;
    seen.add(src);
    iframes.push(src);
  });

  return iframes;
}

function formatProxyUrl(stream: LacartoonsExtractedCandidate): string {
  if (stream.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(stream.url, stream.referer);
  }
  return formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: LacartoonsGetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.healthChecker = deps?.healthChecker;
  }

  private buildHealthChecker(mediaType: HosterMediaType): DetailedStreamHealthChecker {
    if (this.healthChecker) {
      const custom = this.healthChecker;
      return async (url, referer) => {
        const ok = await custom(url, referer);
        return ok
          ? { status: "healthy", effectiveReferer: referer }
          : { status: "dead", reason: "custom-health-checker" };
      };
    }
    if (mediaType === "mp4") {
      return (url, referer) => checkDirectVideoHealth(url, referer, this.fetchFn);
    }
    return (url, referer) => checkHlsManifestHealth(url, referer, this.fetchFn);
  }

  private async resolveEpisodePageUrl(path: string, options?: GetUrlOptions): Promise<string> {
    const ctxPath =
      (options?.detailContext?.episodePath as string | undefined) ??
      (options?.params?.episodePath as string | undefined);
    if (ctxPath) {
      return ctxPath.startsWith("http")
        ? ctxPath
        : `${LACARTOONS_BASE_URL}${ctxPath.startsWith("/") ? "" : "/"}${ctxPath}`;
    }

    const ctxEpisodeId =
      (options?.detailContext?.episodeId as string | undefined) ??
      (options?.params?.episodeId as string | undefined);
    if (ctxEpisodeId) {
      const season =
        parsePositiveInt(options?.season) ??
        parsePositiveInt(options?.detailContext?.season) ??
        1;
      return `${LACARTOONS_BASE_URL}/serie/capitulo/${ctxEpisodeId}?t=${season}`;
    }

    if (path.includes("/serie/capitulo/")) {
      return path.startsWith("http")
        ? path
        : `${LACARTOONS_BASE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
    }

    // Fallback: resolve episodePath by fetching the series detail page and matching season/episode
    const serieId = extractLacartoonsSerieId(path);
    if (!serieId) {
      throw new LacartoonsError(
        `[${LACARTOONS_PROVIDER_ID}] Invalid LACartoons path: ${path}`,
        400,
      );
    }

    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      parsePositiveInt(options?.season) ??
      (hashMatch ? parsePositiveInt(hashMatch[1]) : undefined) ??
      parsePositiveInt(options?.detailContext?.season) ??
      1;
    const episode =
      parsePositiveInt(options?.episode) ??
      (hashMatch ? parsePositiveInt(hashMatch[2]) : undefined) ??
      parsePositiveInt(options?.detailContext?.episode) ??
      1;

    const serieUrl = toLacartoonsUpstreamUrl(path);
    const serieHtml = await lacartoonsFetch(serieUrl, { fetchFn: this.fetchFn });
    const detail = parseLacartoonsDetail(serieHtml, serieId, serieUrl);
    const seasonGroup = detail?.episodes?.find((s) => Number.parseInt(s.season, 10) === season);
    const ep = seasonGroup?.episodes.find(
      (e) => Number.parseInt(e.numberEpisode, 10) === episode,
    );
    const matchedPath = ep?.context?.episodePath as string | undefined;

    if (!matchedPath) {
      throw new LacartoonsError(
        `[${LACARTOONS_PROVIDER_ID}] Episode ${season}x${episode} not found for serie ${serieId}`,
        404,
      );
    }

    return `${LACARTOONS_BASE_URL}${matchedPath.startsWith("/") ? "" : "/"}${matchedPath}`;
  }

  private async extractCandidatesFromIframe(
    iframeUrl: string,
  ): Promise<LacartoonsExtractedCandidate[]> {
    // 1. Primary LACartoons hoster: cubeembed.rpmvid.com -> turboembed.com
    if (/rpmvid|cubeembed|turboembed|turbovio/i.test(iframeUrl)) {
      return await extractTurboembedCandidates(iframeUrl, this.fetchFn);
    }

    // 2. Secondary LACartoons hoster: embedorigin.cc / streamorigin.cc
    if (/embedorigin|streamorigin/i.test(iframeUrl)) {
      return await extractEmbedOriginCandidates(iframeUrl, this.fetchFn);
    }

    // 3. Classic LACartoons hoster: ok.ru / odnoklassniki.ru (HLS + MP4 fallback)
    if (/(?:^|\/\/|(?:www|m)\.)(?:ok\.ru|odnoklassniki\.ru)\//i.test(iframeUrl)) {
      return await extractOkRuCandidates(iframeUrl, this.fetchFn);
    }

    // 4. Shared hoster extractors (voe, streamwish, vidhide, doodstream, etc.)
    const extractor = findHosterExtractor("", iframeUrl, DEFAULT_HOSTER_EXTRACTORS);
    if (!extractor) return [];

    let embedOrigin = `${LACARTOONS_BASE_URL}/`;
    try {
      embedOrigin = `${new URL(iframeUrl).origin}/`;
    } catch {
      // Keep default referer
    }

    const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
    const urls = await extractHosterCandidateUrls(extractor, iframeUrl, {
      referer: embedOrigin,
      fetchFn: this.fetchFn,
    });
    return urls.map((url) => ({ url, referer: embedOrigin, mediaType }));
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const episodeUrl = await this.resolveEpisodePageUrl(path, options);
    const html = await lacartoonsFetch(episodeUrl, { fetchFn: this.fetchFn });
    const iframes = parseLacartoonsEpisodeIframes(html);

    if (iframes.length === 0) {
      throw new LacartoonsError(
        `[${LACARTOONS_PROVIDER_ID}] No player iframe found for ${episodeUrl}`,
        404,
      );
    }

    const resolvedStreams: LacartoonsExtractedCandidate[] = [];
    let unverifiedFallback: LacartoonsExtractedCandidate | null = null;
    const seenUrls = new Set<string>();

    for (const iframeUrl of iframes) {
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;

      const candidates = await this.extractCandidatesFromIframe(iframeUrl);
      for (const candidate of candidates) {
        if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;
        if (seenUrls.has(candidate.url)) continue;
        seenUrls.add(candidate.url);

        const health = await this.buildHealthChecker(candidate.mediaType)(
          candidate.url,
          candidate.referer,
        );
        if (health.status === "healthy") {
          resolvedStreams.push({
            url: candidate.url,
            referer: health.effectiveReferer || candidate.referer,
            mediaType: candidate.mediaType,
          });
        } else if (health.status === "transient_failure" && !unverifiedFallback) {
          unverifiedFallback = candidate;
        }
      }
    }

    if (resolvedStreams.length === 0 && unverifiedFallback) {
      resolvedStreams.push(unverifiedFallback);
    }

    if (resolvedStreams.length === 0) {
      throw new LacartoonsError(
        `[${LACARTOONS_PROVIDER_ID}] Could not extract any playable stream for ${episodeUrl}`,
        422,
      );
    }

    const primary = resolvedStreams[0];
    const fallback = resolvedStreams[1];

    return {
      url: formatProxyUrl(primary),
      ...(fallback ? { fallbackUrl: formatProxyUrl(fallback) } : {}),
      referer: primary.referer,
      directSegments: false,
      headers: {
        Referer: primary.referer,
      },
    };
  }
}
