import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  formatM3u8ProxyUrl,
  verifyHlsManifestHealth,
  type HosterExtractor,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { CineHdPlusError, cineHdPlusFetch } from "./client";
import {
  extractCineHdPlusImdbId,
  toCineHdPlusUpstreamPath,
} from "./get-detail.operation";
import { resolvePlayLatinStreams } from "./playlatinsrc.resolver";
import { resolveUnlimplayStream } from "./unlimplay.resolver";
import type { ResolvedHlsStream } from "./types";

export interface CineHdPlusGetUrlDeps {
  extractors?: readonly HosterExtractor[];
  healthChecker?: StreamHealthChecker;
  fetchFn?: typeof fetch;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function extractEpisodeCoords(
  path: string,
  options?: GetUrlOptions,
): { season?: number; episode?: number } {
  const detailCtx = options?.detailContext;
  const params = options?.params;

  let season =
    parsePositiveInt(options?.season) ??
    parsePositiveInt(detailCtx?.season) ??
    parsePositiveInt(params?.season);
  let episode =
    parsePositiveInt(options?.episode) ??
    parsePositiveInt(detailCtx?.episode) ??
    parsePositiveInt(params?.episode);

  if (season === undefined || episode === undefined) {
    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    if (hashMatch) {
      season = season ?? parsePositiveInt(hashMatch[1]);
      episode = episode ?? parsePositiveInt(hashMatch[2]);
    }
  }

  return { season, episode };
}

function extractImdbFromContext(options?: GetUrlOptions): string | undefined {
  const sources = [options?.detailContext, options?.params];
  for (const bag of sources) {
    if (!bag) continue;
    if (typeof bag.imdbId === "string" && /^tt\d{6,10}$/i.test(bag.imdbId.trim())) {
      return bag.imdbId.trim();
    }
    if (typeof bag.embedUrl === "string") {
      const match = bag.embedUrl.match(/(tt\d{6,10})/i);
      if (match) return match[1];
    }
  }
  return undefined;
}

export class GetUrl implements StrategyGetUrl {
  private readonly extractors?: readonly HosterExtractor[];
  private readonly healthChecker: StreamHealthChecker;
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: CineHdPlusGetUrlDeps) {
    this.extractors = deps?.extractors;
    this.healthChecker = deps?.healthChecker ?? verifyHlsManifestHealth;
    this.fetchFn = deps?.fetchFn;
  }

  private async resolveImdbId(path: string, options?: GetUrlOptions): Promise<string> {
    const fromContext = extractImdbFromContext(options);
    if (fromContext) return fromContext;

    const { upstreamPath } = toCineHdPlusUpstreamPath(path);
    const html = await cineHdPlusFetch(upstreamPath, { fetchFn: this.fetchFn });
    const { imdbId } = extractCineHdPlusImdbId(html);
    if (!imdbId) {
      throw new CineHdPlusError(
        `Unable to locate IMDb ID or embed URL for ${upstreamPath}`,
        { url: upstreamPath },
      );
    }

    return imdbId;
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const { season, episode } = extractEpisodeCoords(path, options);
    const imdbId = await this.resolveImdbId(path, options);
    const preferredLanguage = options?.language;

    const playLatinResult = await resolvePlayLatinStreams({
      imdbId,
      season,
      episode,
      preferredLanguage,
      extractors: this.extractors,
      healthChecker: this.healthChecker,
      fetchFn: this.fetchFn,
    });

    const streams: ResolvedHlsStream[] = [...playLatinResult.streams];

    if (streams.length < 2) {
      const unlimplayStream = await resolveUnlimplayStream({
        imdbId,
        season,
        episode,
        altUrl: playLatinResult.altUrl,
        preferredLanguage,
        strictLanguage:
          streams.length === 1 ? playLatinResult.resolvedLanguage : undefined,
        healthChecker: this.healthChecker,
        fetchFn: this.fetchFn,
      });

      if (unlimplayStream) {
        streams.push(unlimplayStream);
      }
    }

    if (streams.length === 0) {
      throw new CineHdPlusError(
        `Could not extract any playable HLS stream from CineHDPlus for ${imdbId}`,
      );
    }

    const [primary, secondary] = streams;
    return {
      url: formatM3u8ProxyUrl(primary.m3u8Url, primary.hosterReferer),
      ...(secondary
        ? { fallbackUrl: formatM3u8ProxyUrl(secondary.m3u8Url, secondary.hosterReferer) }
        : {}),
      directSegments: false,
      headers: { Referer: primary.hosterReferer },
    };
  }
}
