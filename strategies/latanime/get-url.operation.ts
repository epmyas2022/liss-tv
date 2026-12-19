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
import { LatanimeError, latanimeFetch } from "./client";
import { extractLatanimeSlug } from "./get-detail.operation";
import {
  LATANIME_BASE_URL,
  LATANIME_PROVIDER_ID,
  type LatanimePlayerOption,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;
const DEFAULT_EPISODE = 1;

export interface LatanimeGetUrlDeps {
  fetchFn?: typeof fetch;
  healthChecker?: StreamHealthChecker;
}

interface ResolvedStream {
  url: string;
  referer: string;
  mediaType: HosterMediaType;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const n = Number.parseInt(value.trim(), 10);
    return n > 0 ? n : undefined;
  }
  return undefined;
}

function decodePlayerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    return /^https?:\/\//i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function parseLatanimePlayerOptions(html: string): LatanimePlayerOption[] {
  const $ = cheerio.load(html);
  const options: LatanimePlayerOption[] = [];
  const seen = new Set<string>();

  $("[data-player]").each((index, el) => {
    const embedUrl = decodePlayerUrl($(el).attr("data-player") ?? "");
    if (!embedUrl || seen.has(embedUrl)) return;
    seen.add(embedUrl);
    options.push({
      index,
      label: $(el).text().replace(/\s+/g, " ").trim().toLowerCase(),
      embedUrl,
    });
  });

  return options;
}

export function resolveLatanimeEpisodeUrl(path: string, options?: GetUrlOptions): string {
  const episodeSlug =
    (options?.detailContext?.episodeSlug as string | undefined) ??
    (options?.params?.episodeSlug as string | undefined);
  if (episodeSlug) {
    return `${LATANIME_BASE_URL}/ver/${episodeSlug.replace(/^\/?ver\//i, "")}`;
  }

  const slug = extractLatanimeSlug(path);
  if (!slug) {
    throw new LatanimeError(`[${LATANIME_PROVIDER_ID}] Invalid Latanime path: ${path}`, 400);
  }

  const hashMatch = path.match(/#s\d+-e(\d+)/i);
  const episode =
    parsePositiveInt(options?.episode) ??
    (hashMatch ? parsePositiveInt(hashMatch[1]) : undefined) ??
    parsePositiveInt(options?.detailContext?.episode) ??
    DEFAULT_EPISODE;

  return `${LATANIME_BASE_URL}/ver/${slug}-episodio-${episode}`;
}

function formatProxyUrl(stream: ResolvedStream): string {
  return stream.mediaType === "mp4"
    ? formatDirectVideoProxyUrl(stream.url, stream.referer)
    : formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: LatanimeGetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.healthChecker = deps?.healthChecker;
  }

  private buildHealthChecker(mediaType: HosterMediaType): DetailedStreamHealthChecker {
    if (this.healthChecker) {
      const custom = this.healthChecker;
      return async (url, referer) =>
        (await custom(url, referer))
          ? { status: "healthy", effectiveReferer: referer }
          : { status: "dead", reason: "custom-health-checker" };
    }
    return mediaType === "mp4"
      ? (url, referer) => checkDirectVideoHealth(url, referer, this.fetchFn)
      : (url, referer) => checkHlsManifestHealth(url, referer, this.fetchFn);
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const episodeUrl = resolveLatanimeEpisodeUrl(path, options);
    const html = await latanimeFetch(episodeUrl, { fetchFn: this.fetchFn });
    const playerOptions = parseLatanimePlayerOptions(html)
      .map((opt) => ({
        opt,
        extractor: findHosterExtractor(opt.label, opt.embedUrl, DEFAULT_HOSTER_EXTRACTORS),
      }))
      .filter((entry) => entry.extractor !== undefined && entry.extractor !== null)
      .sort((a, b) => (a.extractor?.priority ?? 0) - (b.extractor?.priority ?? 0));

    if (playerOptions.length === 0) {
      throw new LatanimeError(
        `[${LATANIME_PROVIDER_ID}] No supported players found for ${episodeUrl}`,
        404,
      );
    }

    const resolved: ResolvedStream[] = [];
    let unverifiedFallback: ResolvedStream | null = null;
    const seenUrls = new Set<string>();

    for (const { opt, extractor } of playerOptions) {
      if (resolved.length >= MAX_RESOLVED_STREAMS) break;
      if (!extractor) continue;

      const embedOrigin = `${new URL(opt.embedUrl).origin}/`;
      const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
      const candidates = await extractHosterCandidateUrls(extractor, opt.embedUrl, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });

      for (const candidateUrl of candidates) {
        if (seenUrls.has(candidateUrl)) continue;
        seenUrls.add(candidateUrl);

        const health = await this.buildHealthChecker(mediaType)(candidateUrl, embedOrigin);
        if (health.status === "healthy") {
          resolved.push({
            url: candidateUrl,
            referer: health.effectiveReferer || embedOrigin,
            mediaType,
          });
          break;
        }
        if (health.status === "transient_failure" && !unverifiedFallback) {
          unverifiedFallback = { url: candidateUrl, referer: embedOrigin, mediaType };
        }
      }
    }

    if (resolved.length === 0 && unverifiedFallback) {
      resolved.push(unverifiedFallback);
    }

    if (resolved.length === 0) {
      throw new LatanimeError(
        `[${LATANIME_PROVIDER_ID}] Could not extract any playable stream for ${episodeUrl}`,
        422,
      );
    }

    const [primary, fallback] = resolved;
    return {
      url: formatProxyUrl(primary),
      ...(fallback ? { fallbackUrl: formatProxyUrl(fallback) } : {}),
      referer: primary.referer,
      directSegments: false,
      headers: { Referer: primary.referer },
    };
  }
}
