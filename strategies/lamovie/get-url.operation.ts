import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  findHosterExtractor,
  formatM3u8ProxyUrl,
  getHosterPriority,
  isDeadCdn,
  verifyHlsManifestHealth,
  type HosterExtractor,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { LAMOVIE_BASE_URL, LaMovieError, lamovieFetchJson } from "./client";
import type {
  LaMovieEmbed,
  LaMovieEpisodesListResponse,
  LaMoviePlayerResponse,
  LaMoviePostType,
  LaMovieSingleResponse,
} from "./types";

const EPISODES_PER_PAGE = 100;
const MAX_RESOLVED_STREAMS = 2;

export interface LaMovieGetUrlDeps {
  fetchFn?: typeof fetch;
  extractors?: readonly HosterExtractor[];
  validateStream?: StreamHealthChecker;
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = parseInt(value.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return undefined;
}

function toNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return parseInt(value.trim(), 10);
  }
  return undefined;
}

function resolveSlug(path: string, options?: GetUrlOptions): string {
  const fromOptions =
    (options?.params?.slug as string | undefined) ??
    (options?.detailContext?.slug as string | undefined);
  if (fromOptions && fromOptions.trim()) return fromOptions.trim();

  return path
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/?(?:peliculas?|series?|tvshows?|animes?|novelas?|novels?)\//i, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");
}

function scoreEmbedLanguage(embed: LaMovieEmbed, preferredLang: string): number {
  const label = (
    embed.language ||
    embed.lang ||
    embed.legacyLanguageLabel ||
    ""
  ).toLowerCase();
  const normalizedPref = preferredLang.toLowerCase();

  if (normalizedPref === "lat" || normalizedPref.includes("latino")) {
    if (label.includes("latino") || label.includes("lat")) return 2;
    return 1;
  }
  if (label.includes(normalizedPref)) return 2;
  if (label.includes("latino") || label.includes("lat")) return 1.5;
  return 1;
}

function resolveOriginReferer(embedUrl: string): string {
  try {
    return `${new URL(embedUrl).origin}/`;
  } catch {
    return `${LAMOVIE_BASE_URL}/`;
  }
}

interface ResolvedStream {
  m3u8Url: string;
  hosterReferer: string;
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];
  private readonly validateStream: StreamHealthChecker;

  constructor(deps: LaMovieGetUrlDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
    this.extractors = deps.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
    this.validateStream =
      deps.validateStream ??
      ((m3u8Url, referer) => verifyHlsManifestHealth(m3u8Url, referer, this.fetchFn));
  }

  private async resolveSinglePostId(
    slug: string,
    candidates: readonly LaMoviePostType[],
  ): Promise<number | undefined> {
    let lastUpstreamError: unknown;

    for (const postType of candidates) {
      try {
        const res = await lamovieFetchJson<LaMovieSingleResponse>(
          `/single/${postType}?slug=${encodeURIComponent(slug)}&postType=${postType}`,
          {},
          this.fetchFn,
        );
        if (!res.error && res.data && res.data._id > 0) {
          return res.data._id;
        }
      } catch (err) {
        if (err instanceof LaMovieError && err.status === 404) {
          continue;
        }
        lastUpstreamError = err;
      }
    }

    if (lastUpstreamError !== undefined) {
      throw lastUpstreamError;
    }
    return undefined;
  }

  private async resolveEpisodePostId(
    showId: number,
    season: number,
    episode: number,
  ): Promise<number | undefined> {
    let page = 1;
    let lastPage = 1;

    while (page <= lastPage) {
      const res = await lamovieFetchJson<LaMovieEpisodesListResponse>(
        `/single/episodes/list?_id=${showId}&season=${season}&page=${page}&postsPerPage=${EPISODES_PER_PAGE}`,
        {},
        this.fetchFn,
      );
      if (res.error) return undefined;

      const posts = Array.isArray(res.data?.posts) ? res.data.posts : [];
      const match = posts.find(
        (ep) => ep.season_number === season && ep.episode_number === episode,
      );
      if (match && match._id > 0) {
        return match._id;
      }

      lastPage = res.data?.pagination?.last_page ?? page;
      page++;
    }

    return undefined;
  }

  private async resolveTargetPostId(
    path: string,
    options?: GetUrlOptions,
  ): Promise<number> {
    const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
    const season =
      toNonNegativeInt(options?.season) ??
      toNonNegativeInt(options?.params?.season) ??
      toNonNegativeInt(hashMatch?.[1]) ??
      toNonNegativeInt(options?.detailContext?.season);
    const episode =
      toPositiveInt(options?.episode) ??
      toPositiveInt(options?.params?.episode) ??
      toPositiveInt(hashMatch?.[2]) ??
      toPositiveInt(options?.detailContext?.episode);

    if (season !== undefined && episode !== undefined) {
      const ctxEpisodePostId =
        toPositiveInt(options?.detailContext?.episodePostId) ??
        toPositiveInt(options?.params?.episodePostId);
      const ctxSeason = toNonNegativeInt(options?.detailContext?.season);
      const ctxEpisode = toPositiveInt(options?.detailContext?.episode);
      const coordsMatchContext =
        (ctxSeason === undefined || ctxSeason === season) &&
        (ctxEpisode === undefined || ctxEpisode === episode);

      if (ctxEpisodePostId && coordsMatchContext) {
        return ctxEpisodePostId;
      }

      const cachedShowId =
        toPositiveInt(options?.detailContext?.showPostId) ??
        toPositiveInt(options?.params?.showPostId);
      const slug = resolveSlug(path, options);
      const hintedPostType = (options?.detailContext?.postType ??
        options?.params?.postType) as LaMoviePostType | undefined;
      const showCandidates: LaMoviePostType[] = hintedPostType
        ? [hintedPostType, "tvshows", "animes", "novels"].filter(
            (v, i, arr) => arr.indexOf(v) === i && v !== "movies",
          ) as LaMoviePostType[]
        : ["tvshows", "animes", "novels"];

      const showId = cachedShowId ?? (await this.resolveSinglePostId(slug, showCandidates));
      if (!showId) {
        throw new LaMovieError(`[LaMovie] Unable to locate show postId for ${path}`, 404);
      }

      const episodeId = await this.resolveEpisodePostId(showId, season, episode);
      if (!episodeId) {
        throw new LaMovieError(
          `[LaMovie] Unable to locate episode postId for ${slug} ${season}x${episode}`,
          404,
        );
      }
      return episodeId;
    }

    const moviePostId =
      toPositiveInt(options?.detailContext?.postId) ??
      toPositiveInt(options?.params?.postId);
    if (moviePostId) {
      return moviePostId;
    }

    const slug = resolveSlug(path, options);
    const resolvedMovieId = await this.resolveSinglePostId(slug, ["movies"]);
    if (!resolvedMovieId) {
      throw new LaMovieError(`[LaMovie] Unable to locate postId for ${path}`, 404);
    }
    return resolvedMovieId;
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const postId = await this.resolveTargetPostId(path, options);
    const playerRes = await lamovieFetchJson<LaMoviePlayerResponse>(
      `/player?postId=${postId}&demo=0`,
      {},
      this.fetchFn,
    );

    const embeds = (Array.isArray(playerRes.data?.embeds) ? playerRes.data.embeds : []).filter(
      (embed): embed is LaMovieEmbed & { url: string } =>
        typeof embed?.url === "string" &&
        (embed.url.startsWith("http://") || embed.url.startsWith("https://")),
    );

    const preferredLanguage =
      options?.language || (options?.params?.lang as string | undefined) || "LAT";

    const prioritizedEmbeds = [...embeds].sort((a, b) => {
      const langDiff =
        scoreEmbedLanguage(b, preferredLanguage) - scoreEmbedLanguage(a, preferredLanguage);
      if (langDiff !== 0) return langDiff;
      return (
        getHosterPriority(a.server || "", a.url, this.extractors) -
        getHosterPriority(b.server || "", b.url, this.extractors)
      );
    });

    const resolvedStreams: ResolvedStream[] = [];

    for (const embed of prioritizedEmbeds) {
      const extractor = findHosterExtractor(embed.server || "", embed.url, this.extractors);
      if (!extractor) continue;

      try {
        const m3u8Url = await extractor.extract(embed.url, {
          referer: `${LAMOVIE_BASE_URL}/`,
          fetchFn: this.fetchFn,
        });
        if (!m3u8Url || isDeadCdn(m3u8Url)) continue;

        const hosterReferer = resolveOriginReferer(embed.url);
        const isHealthy = await this.validateStream(m3u8Url, hosterReferer);
        if (!isHealthy) {
          console.warn(
            `[LaMovie] Skipping unhealthy stream from server '${embed.server ?? extractor.name}' (${m3u8Url})`,
          );
          continue;
        }

        resolvedStreams.push({ m3u8Url, hosterReferer });
        if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) {
          break;
        }
      } catch (err) {
        console.warn(`[LaMovie] Error extracting embed ${embed.url}:`, err);
      }
    }

    if (resolvedStreams.length === 0) {
      throw new LaMovieError(
        `[LaMovie] Could not extract any playable HLS stream for ${path}`,
      );
    }

    const primary = resolvedStreams[0];
    const secondary = resolvedStreams[1];

    return {
      url: formatM3u8ProxyUrl(primary.m3u8Url, primary.hosterReferer),
      fallbackUrl: secondary
        ? formatM3u8ProxyUrl(secondary.m3u8Url, secondary.hosterReferer)
        : undefined,
      directSegments: false,
      headers: {
        Referer: primary.hosterReferer,
      },
    };
  }
}
