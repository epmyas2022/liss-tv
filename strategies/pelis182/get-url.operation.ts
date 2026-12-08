import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  formatM3u8ProxyUrl,
  verifyHlsManifestHealth,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { Pelis182Error, pelis182Fetch } from "./client";
import {
  parsePelis182PlayerTargets,
  toPelis182UpstreamPath,
} from "./get-detail.operation";
import { resolvePaulinitoStream } from "./paulinito.resolver";
import type { ResolvedPelis182Stream } from "./types";

const MAX_RESOLVED_STREAMS = 2;

export interface Pelis182GetUrlDeps {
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

function extractRequestedCoords(
  path: string,
  options?: GetUrlOptions,
): { season?: number; episode?: number } {
  const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
  const hashSeason = hashMatch ? parsePositiveInt(hashMatch[1]) : undefined;
  const hashEpisode = hashMatch ? parsePositiveInt(hashMatch[2]) : undefined;

  const optSeason = parsePositiveInt(options?.season);
  const optEpisode = parsePositiveInt(options?.episode);
  const ctxSeason = parsePositiveInt(options?.detailContext?.season);
  const ctxEpisode = parsePositiveInt(options?.detailContext?.episode);

  // If v1-catalog hoisted stale detailContext coords onto options while path has explicit #sN-eM, prefer path hash
  const hoistedFromStaleContext =
    hashSeason !== undefined &&
    hashEpisode !== undefined &&
    ctxSeason !== undefined &&
    ctxEpisode !== undefined &&
    optSeason === ctxSeason &&
    optEpisode === ctxEpisode &&
    (hashSeason !== ctxSeason || hashEpisode !== ctxEpisode);

  if (hoistedFromStaleContext) {
    return { season: hashSeason, episode: hashEpisode };
  }

  const season =
    optSeason ??
    hashSeason ??
    parsePositiveInt(options?.params?.season) ??
    ctxSeason;
  const episode =
    optEpisode ??
    hashEpisode ??
    parsePositiveInt(options?.params?.episode) ??
    ctxEpisode;

  return { season, episode };
}

function extractFastPathPlayerUrls(
  options: GetUrlOptions | undefined,
  requestedSeason?: number,
  requestedEpisode?: number,
): string[] {
  const ctx = options?.detailContext;
  if (!ctx) return [];

  if (requestedSeason !== undefined || requestedEpisode !== undefined) {
    const ctxSeason = parsePositiveInt(ctx.season);
    const ctxEpisode = parsePositiveInt(ctx.episode);
    if (
      (requestedSeason !== undefined && ctxSeason !== requestedSeason) ||
      (requestedEpisode !== undefined && ctxEpisode !== requestedEpisode)
    ) {
      return [];
    }
  }

  const urls: string[] = [];
  const add = (val: unknown) => {
    if (typeof val === "string" && /^https?:\/\//i.test(val.trim())) {
      const clean = val.trim();
      if (!urls.includes(clean)) urls.push(clean);
    }
  };

  if (Array.isArray(ctx.playerUrls)) {
    for (const entry of ctx.playerUrls) add(entry);
  }
  add(ctx.playerUrl);

  return urls;
}

export class GetUrl implements StrategyGetUrl {
  private readonly healthChecker?: StreamHealthChecker;
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: Pelis182GetUrlDeps) {
    this.healthChecker = deps?.healthChecker;
    this.fetchFn = deps?.fetchFn;
  }

  private async resolveCandidatePlayerUrls(
    path: string,
    options?: GetUrlOptions,
  ): Promise<string[]> {
    const { season, episode } = extractRequestedCoords(path, options);
    const fastPath = extractFastPathPlayerUrls(options, season, episode);
    if (fastPath.length > 0) return fastPath;

    const { upstreamPath, slug } = toPelis182UpstreamPath(path);
    const html = await pelis182Fetch(upstreamPath, { fetchFn: this.fetchFn });
    const targets = parsePelis182PlayerTargets(html, slug);

    if (season !== undefined || episode !== undefined) {
      if (targets.episodes.length === 0) return [];

      if (season !== undefined && episode !== undefined) {
        const exact = targets.episodes.find(
          (ep) => ep.season === season && ep.episode === episode,
        );
        if (exact) return [exact.playerUrl];

        const distinctSeasons = new Set(targets.episodes.map((ep) => ep.season));
        if (distinctSeasons.size === 1) {
          const byEpisode = targets.episodes.find((ep) => ep.episode === episode);
          if (byEpisode) return [byEpisode.playerUrl];
        }
        return [];
      }

      if (episode !== undefined) {
        const byEpisode = targets.episodes.find((ep) => ep.episode === episode);
        return byEpisode ? [byEpisode.playerUrl] : [];
      }

      const bySeason = targets.episodes.find((ep) => ep.season === season);
      return bySeason ? [bySeason.playerUrl] : [];
    }

    if (targets.moviePlayerUrls.length > 0) {
      return targets.moviePlayerUrls;
    }

    if (targets.episodes.length > 0) {
      return [targets.episodes[0].playerUrl];
    }

    return [];
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const candidateUrls = await this.resolveCandidatePlayerUrls(path, options);
    if (candidateUrls.length === 0) {
      throw new Pelis182Error(`Unable to locate player URL for ${path}`, { url: path });
    }

    const fetchImpl = this.fetchFn ?? fetch;
    const healthChecker: StreamHealthChecker =
      this.healthChecker ??
      ((m3u8Url, referer) => verifyHlsManifestHealth(m3u8Url, referer, fetchImpl));

    const resolvedStreams: ResolvedPelis182Stream[] = [];
    const seenM3u8 = new Set<string>();

    for (const playerUrl of candidateUrls) {
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;

      const stream = await resolvePaulinitoStream(playerUrl, {
        healthChecker,
        fetchFn: fetchImpl,
      });
      if (!stream || seenM3u8.has(stream.m3u8Url)) continue;

      seenM3u8.add(stream.m3u8Url);
      resolvedStreams.push(stream);
    }

    if (resolvedStreams.length === 0) {
      throw new Pelis182Error(
        `Could not extract any playable HLS stream from Pelis182 for ${path}`,
        { url: path },
      );
    }

    const [primary, secondary] = resolvedStreams;
    return {
      url: formatM3u8ProxyUrl(primary.m3u8Url, primary.hosterReferer, true),
      ...(secondary
        ? {
            fallbackUrl: formatM3u8ProxyUrl(
              secondary.m3u8Url,
              secondary.hosterReferer,
              true,
            ),
          }
        : {}),
      directSegments: true,
      headers: { Referer: primary.hosterReferer },
    };
  }
}
