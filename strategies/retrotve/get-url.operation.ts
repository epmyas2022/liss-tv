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
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { RetrotveError, normalizeProtocolRelativeUrl, retrotveFetch } from "./client";
import { extractSendvidMp4 } from "./extractors";
import { extractRetrotveSlug } from "./get-detail.operation";
import {
  RETROTVE_BASE_URL,
  RETROTVE_PROVIDER_ID,
  type RetrotveExtractedStream,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;

export interface RetrotveGetUrlDeps {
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

export function parseRetrotveTrembedUrls(html: string): string[] {
  const $ = cheerio.load(html);
  const urls: string[] = [];
  const seen = new Set<string>();

  $("iframe").each((_, el) => {
    const raw = ($(el).attr("src") || $(el).attr("data-src") || "").replace(/&amp;/g, "&").trim();
    if (!raw || !raw.includes("trembed=")) return;
    const normalized = normalizeProtocolRelativeUrl(raw);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  });

  return urls;
}

function resolveTargetPageUrl(path: string, options?: GetUrlOptions): string {
  const epSlug =
    (options?.detailContext?.episodeSlug as string | undefined) ??
    (options?.params?.episodeSlug as string | undefined);
  if (epSlug) {
    const cleanEp = epSlug.replace(/^\/?seriestv\//i, "").replace(/\/+$/, "");
    return `${RETROTVE_BASE_URL}/seriestv/${cleanEp}/`;
  }

  const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
  const season =
    parsePositiveInt(options?.season) ??
    (hashMatch ? parsePositiveInt(hashMatch[1]) : undefined) ??
    parsePositiveInt(options?.detailContext?.season);
  const episode =
    parsePositiveInt(options?.episode) ??
    (hashMatch ? parsePositiveInt(hashMatch[2]) : undefined) ??
    parsePositiveInt(options?.detailContext?.episode);

  const { slug, isSeries } = extractRetrotveSlug(path);
  if (isSeries && season !== undefined && episode !== undefined) {
    return `${RETROTVE_BASE_URL}/seriestv/${slug}-${season}x${episode}/`;
  }
  return `${RETROTVE_BASE_URL}/${isSeries ? "serie" : "pelicula"}/${slug}/`;
}

function formatProxyUrl(stream: RetrotveExtractedStream): string {
  if (stream.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(stream.url, stream.referer);
  }
  return formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: RetrotveGetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.healthChecker = deps?.healthChecker;
  }

  private async isStreamHealthy(stream: RetrotveExtractedStream): Promise<boolean> {
    if (this.healthChecker) {
      return this.healthChecker(stream.url, stream.referer);
    }
    const result =
      stream.mediaType === "mp4"
        ? await checkDirectVideoHealth(stream.url, stream.referer, this.fetchFn)
        : await checkHlsManifestHealth(stream.url, stream.referer, this.fetchFn);
    return result.status === "healthy";
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const pageUrl = resolveTargetPageUrl(path, options);
    const pageHtml = await retrotveFetch(pageUrl, { fetchFn: this.fetchFn });
    const trembeds = parseRetrotveTrembedUrls(pageHtml);

    if (trembeds.length === 0) {
      throw new RetrotveError(
        `[${RETROTVE_PROVIDER_ID}] No player embeds found for ${pageUrl}`,
        404,
      );
    }

    const resolved: RetrotveExtractedStream[] = [];
    const seenUrls = new Set<string>();
    const fetchImpl = this.fetchFn ?? fetch;

    for (const trembedUrl of trembeds) {
      if (resolved.length >= MAX_RESOLVED_STREAMS) break;

      let innerEmbed = "";
      try {
        const trembedHtml = await retrotveFetch(trembedUrl, {
          referer: pageUrl,
          fetchFn: this.fetchFn,
        });
        const $inner = cheerio.load(trembedHtml);
        innerEmbed = normalizeProtocolRelativeUrl(
          $inner("iframe").first().attr("src") || $inner("iframe").first().attr("data-src") || "",
        );
      } catch {
        continue;
      }

      if (!innerEmbed) continue;

      if (innerEmbed.toLowerCase().includes("sendvid.com/")) {
        const mp4Url = await extractSendvidMp4(innerEmbed, fetchImpl);
        if (mp4Url && !seenUrls.has(mp4Url)) {
          seenUrls.add(mp4Url);
          const candidate: RetrotveExtractedStream = {
            url: mp4Url,
            referer: "https://sendvid.com/",
            mediaType: "mp4",
          };
          if (await this.isStreamHealthy(candidate)) {
            resolved.push(candidate);
          }
        }
        continue;
      }

      const extractor = findHosterExtractor("", innerEmbed, DEFAULT_HOSTER_EXTRACTORS);
      if (!extractor) continue;

      let embedOrigin = pageUrl;
      try {
        embedOrigin = `${new URL(innerEmbed).origin}/`;
      } catch {
        // Keep pageUrl fallback
      }

      const candidates = await extractHosterCandidateUrls(extractor, innerEmbed, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });
      for (const candidateUrl of candidates) {
        if (seenUrls.has(candidateUrl)) continue;
        seenUrls.add(candidateUrl);
        const candidate: RetrotveExtractedStream = {
          url: candidateUrl,
          referer: embedOrigin,
          mediaType: extractor.mediaType ?? "hls",
        };
        if (await this.isStreamHealthy(candidate)) {
          resolved.push(candidate);
          break;
        }
      }
    }

    if (resolved.length === 0) {
      throw new RetrotveError(
        `[${RETROTVE_PROVIDER_ID}] Could not extract any playable stream for ${pageUrl}`,
        422,
      );
    }

    const [primary, secondary] = resolved;
    return {
      url: formatProxyUrl(primary),
      ...(secondary ? { fallbackUrl: formatProxyUrl(secondary) } : {}),
      referer: primary.referer,
      directSegments: false,
      headers: { Referer: primary.referer },
    };
  }
}
