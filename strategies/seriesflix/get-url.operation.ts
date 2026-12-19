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
import { SeriesflixError, seriesflixFetch } from "./client";
import { toSeriesflixUpstreamUrl } from "./get-detail.operation";
import {
  extractIframeFallbackFromNuploadUrl,
  extractNuploadWatchTarget,
} from "./nupload.extractor";
import {
  SERIESFLIX_BASE_URL,
  SERIESFLIX_PROVIDER_ID,
  type SeriesflixEmbedOption,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;

export interface SeriesflixGetUrlDeps {
  fetchFn?: typeof fetch;
  healthChecker?: StreamHealthChecker;
}

interface ResolvedStreamEntry {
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

function decodeBase64Url(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    return /^https?:\/\//i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function parseSeriesflixEmbedOptions(html: string): SeriesflixEmbedOption[] {
  const $ = cheerio.load(html);
  const options: SeriesflixEmbedOption[] = [];
  const seenUrls = new Set<string>();

  $(".Button.sgty[data-url], [data-url]").each((idx, el) => {
    const rawAttr = $(el).attr("data-url") ?? "";
    const decodedUrl = decodeBase64Url(rawAttr);
    if (!decodedUrl || seenUrls.has(decodedUrl)) return;
    seenUrls.add(decodedUrl);

    const label = $(el).text().replace(/\s+/g, " ").trim();
    const upper = label.toUpperCase();
    const language = upper.includes("LATINO")
      ? "LAT"
      : upper.includes("CASTELLANO")
        ? "ESP"
        : upper.includes("SUB")
          ? "SUB"
          : "LAT";

    options.push({
      index: idx,
      label,
      language,
      decodedUrl,
    });
  });

  return options;
}

function scoreLanguagePreference(optionLang: string, preferredLang: string): number {
  const pref = preferredLang.toUpperCase();
  if (pref.includes("LAT") && optionLang === "LAT") return 0;
  if ((pref.includes("ESP") || pref.includes("CAS")) && optionLang === "ESP") return 0;
  if (pref.includes("SUB") && optionLang === "SUB") return 0;
  if (optionLang === "LAT") return 1;
  if (optionLang === "ESP") return 2;
  return 3;
}

function scoreSourceType(decodedUrl: string): number {
  const lower = decodedUrl.toLowerCase();
  if (lower.includes("/watch/")) return 0;
  if (lower.includes("/iframe")) return 1;
  return 2;
}

function resolveEpisodePageUrl(path: string, options?: GetUrlOptions): string {
  const episodeSlug =
    (options?.detailContext?.episodeSlug as string | undefined) ??
    (options?.params?.episodeSlug as string | undefined);
  if (episodeSlug) {
    const cleanEp = episodeSlug.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    return `${SERIESFLIX_BASE_URL}/episodio/${cleanEp}/`;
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

  const base = toSeriesflixUpstreamUrl(path);
  if (season !== undefined && episode !== undefined && base.includes("/serie/")) {
    const slug = base
      .replace(/^https?:\/\/[^/]+\/serie\//i, "")
      .replace(/\/+$/, "");
    return `${SERIESFLIX_BASE_URL}/episodio/${slug}-${season}x${episode}/`;
  }

  return base;
}

function formatProxyUrl(stream: ResolvedStreamEntry): string {
  if (stream.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(stream.url, stream.referer);
  }
  return formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: SeriesflixGetUrlDeps) {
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

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const episodeUrl = resolveEpisodePageUrl(path, options);
    const html = await seriesflixFetch(episodeUrl, { fetchFn: this.fetchFn });
    const rawOptions = parseSeriesflixEmbedOptions(html);

    if (rawOptions.length === 0) {
      throw new SeriesflixError(
        `[${SERIESFLIX_PROVIDER_ID}] No player embed options found for ${episodeUrl}`,
        404,
      );
    }

    const preferredLang =
      options?.language || (options?.params?.lang as string | undefined) || "LAT";

    const prioritized = [...rawOptions].sort((a, b) => {
      const langDiff =
        scoreLanguagePreference(a.language, preferredLang) -
        scoreLanguagePreference(b.language, preferredLang);
      if (langDiff !== 0) return langDiff;
      const sourceDiff = scoreSourceType(a.decodedUrl) - scoreSourceType(b.decodedUrl);
      if (sourceDiff !== 0) return sourceDiff;
      return a.index - b.index;
    });

    const resolvedStreams: ResolvedStreamEntry[] = [];
    let unverifiedFallback: ResolvedStreamEntry | null = null;
    const seenUrls = new Set<string>();
    const seenEmbeds = new Set<string>();

    for (const opt of prioritized) {
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;

      // 1. Primary nupload /watch/ stream (either direct ibra.lat HLS or wrapped hoster iframe)
      let targetEmbed: string | null = null;
      if (opt.decodedUrl.includes("/watch/")) {
        const nuploadTarget = await extractNuploadWatchTarget(opt.decodedUrl, this.fetchFn);
        if (!nuploadTarget) continue;

        if (nuploadTarget.kind === "hls") {
          if (!seenUrls.has(nuploadTarget.url)) {
            seenUrls.add(nuploadTarget.url);
            const health = await this.buildHealthChecker("hls")(
              nuploadTarget.url,
              nuploadTarget.referer,
            );
            if (health.status === "healthy") {
              resolvedStreams.push({
                url: nuploadTarget.url,
                referer: health.effectiveReferer || nuploadTarget.referer,
                mediaType: "hls",
              });
            } else if (health.status === "transient_failure" && !unverifiedFallback) {
              unverifiedFallback = {
                url: nuploadTarget.url,
                referer: nuploadTarget.referer,
                mediaType: "hls",
              };
            }
          }
          continue;
        }

        targetEmbed = nuploadTarget.iframeUrl;
      } else {
        targetEmbed = extractIframeFallbackFromNuploadUrl(opt.decodedUrl) ?? opt.decodedUrl;
      }

      // 2. Hoster iframe fallback delegated to shared hoster extractors
      if (seenEmbeds.has(targetEmbed)) continue;
      seenEmbeds.add(targetEmbed);

      const extractor = findHosterExtractor(
        opt.label,
        targetEmbed,
        DEFAULT_HOSTER_EXTRACTORS,
      );
      if (!extractor) continue;

      let embedOrigin = episodeUrl;
      try {
        embedOrigin = `${new URL(targetEmbed).origin}/`;
      } catch {
        // Keep episodeUrl fallback
      }

      const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
      const candidates = await extractHosterCandidateUrls(extractor, targetEmbed, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });

      for (const candidateUrl of candidates) {
        if (seenUrls.has(candidateUrl)) continue;
        seenUrls.add(candidateUrl);
        const health = await this.buildHealthChecker(mediaType)(candidateUrl, embedOrigin);
        if (health.status === "healthy") {
          resolvedStreams.push({
            url: candidateUrl,
            referer: health.effectiveReferer || embedOrigin,
            mediaType,
          });
          break;
        }
        if (health.status === "transient_failure" && !unverifiedFallback) {
          unverifiedFallback = {
            url: candidateUrl,
            referer: embedOrigin,
            mediaType,
          };
        }
      }
    }

    if (resolvedStreams.length === 0 && unverifiedFallback) {
      resolvedStreams.push(unverifiedFallback);
    }

    if (resolvedStreams.length === 0) {
      throw new SeriesflixError(
        `[${SERIESFLIX_PROVIDER_ID}] Could not extract any playable stream for ${episodeUrl}`,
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
