import type { Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { LaMovieError, getGenreMap, lamovieFetchJson } from "./client";
import {
  isCatalogPostType,
  mapEpisodeToDomain,
  mapPostToMediaDetail,
  resolveLaMovieImage,
  type ShowEpisodeContext,
} from "./mappers";
import type {
  LaMovieEpisode,
  LaMovieEpisodesListResponse,
  LaMoviePost,
  LaMoviePostType,
  LaMovieSingleResponse,
} from "./types";

const EPISODES_PER_PAGE = 100;
const SEASON_FETCH_CONCURRENCY = 4;

function normalizePath(link: string): string {
  let pathname = link.trim();
  if (pathname.startsWith("http://") || pathname.startsWith("https://")) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      pathname = pathname.replace(/^https?:\/\/[^/]+/i, "");
    }
  }
  const stripped = pathname.replace(/[?#].*$/, "").replace(/\/+$/, "");
  return stripped.startsWith("/") ? stripped : `/${stripped}`;
}

function getCandidatePostTypes(cleanPath: string): readonly LaMoviePostType[] {
  if (cleanPath.startsWith("/pelicula/") || cleanPath.startsWith("/peliculas/")) {
    return ["movies"];
  }
  if (cleanPath.startsWith("/anime/") || cleanPath.startsWith("/animes/")) {
    return ["animes", "tvshows", "novels"];
  }
  if (cleanPath.startsWith("/novela/") || cleanPath.startsWith("/novelas/")) {
    return ["novels", "tvshows", "animes"];
  }
  return ["tvshows", "animes", "novels", "movies"];
}

function extractSlug(cleanPath: string): string {
  return cleanPath
    .replace(/^\/?(?:peliculas?|series?|tvshows?|animes?|novelas?|novels?)\//i, "")
    .replace(/\/+$/, "");
}

function parseSortedSeasonNumbers(rawSeasons?: Array<string | number>): number[] {
  if (!Array.isArray(rawSeasons)) return [];
  const unique = new Set<number>();
  for (const s of rawSeasons) {
    const num = Number(s);
    if (Number.isInteger(num) && num >= 0) {
      unique.add(num);
    }
  }
  return [...unique].sort((a, b) => a - b);
}

async function fetchSeasonEpisodesPage(
  showId: number,
  seasonNumber: number,
  page: number,
  fetchFn: typeof fetch,
): Promise<LaMovieEpisodesListResponse> {
  return lamovieFetchJson<LaMovieEpisodesListResponse>(
    `/single/episodes/list?_id=${showId}&season=${seasonNumber}&page=${page}&postsPerPage=${EPISODES_PER_PAGE}`,
    {},
    fetchFn,
  );
}

async function fetchAllEpisodesForSeason(
  showId: number,
  seasonNumber: number,
  firstPageResponse: LaMovieEpisodesListResponse | undefined,
  fetchFn: typeof fetch,
): Promise<LaMovieEpisode[]> {
  const first =
    firstPageResponse ??
    (await fetchSeasonEpisodesPage(showId, seasonNumber, 1, fetchFn));
  if (first.error) return [];

  const collected: LaMovieEpisode[] = Array.isArray(first.data?.posts)
    ? [...first.data.posts]
    : [];
  const lastPage = first.data?.pagination?.last_page ?? 1;

  for (let page = 2; page <= lastPage; page++) {
    const next = await fetchSeasonEpisodesPage(showId, seasonNumber, page, fetchFn);
    if (!next.error && Array.isArray(next.data?.posts)) {
      collected.push(...next.data.posts);
    }
  }

  return collected.sort((a, b) => a.episode_number - b.episode_number);
}

async function fetchAllSeasons(
  post: LaMoviePost,
  postType: LaMoviePostType,
  fetchFn: typeof fetch,
): Promise<Season[]> {
  const probe = await fetchSeasonEpisodesPage(post._id, 1, 1, fetchFn);
  if (probe.error) return [];

  const seasonNumbers = parseSortedSeasonNumbers(probe.data?.seasons);
  const targetSeasons = seasonNumbers.length > 0 ? seasonNumbers : [1];
  const poster =
    resolveLaMovieImage(post.images?.poster) ||
    resolveLaMovieImage(post.images?.backdrop);
  const showCtx: ShowEpisodeContext = {
    id: post._id,
    slug: post.slug,
    postType,
    poster,
  };

  const seasonResults = new Map<number, Season>();

  const loadSeason = async (seasonNum: number): Promise<void> => {
    try {
      const episodes = await fetchAllEpisodesForSeason(
        post._id,
        seasonNum,
        seasonNum === 1 ? probe : undefined,
        fetchFn,
      );
      if (episodes.length > 0) {
        seasonResults.set(seasonNum, {
          season: String(seasonNum),
          episodes: episodes.map((ep) => mapEpisodeToDomain(ep, showCtx)),
        });
      }
    } catch (err) {
      console.warn(
        `[LaMovie] Failed loading season ${seasonNum} for ${post.slug}:`,
        err,
      );
    }
  };

  for (let i = 0; i < targetSeasons.length; i += SEASON_FETCH_CONCURRENCY) {
    const batch = targetSeasons.slice(i, i + SEASON_FETCH_CONCURRENCY);
    await Promise.all(batch.map(loadSeason));
  }

  return targetSeasons
    .map((num) => seasonResults.get(num))
    .filter((season): season is Season => season !== undefined);
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn: typeof fetch;

  constructor(fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  private async fetchSinglePost(
    slug: string,
    candidates: readonly LaMoviePostType[],
  ): Promise<LaMoviePost | undefined> {
    let lastUpstreamError: unknown;

    for (const postType of candidates) {
      try {
        const res = await lamovieFetchJson<LaMovieSingleResponse>(
          `/single/${postType}?slug=${encodeURIComponent(slug)}&postType=${postType}`,
          {},
          this.fetchFn,
        );
        if (!res.error && res.data && res.data._id > 0) {
          return { ...res.data, type: res.data.type || postType };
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

  async operation(
    link: string,
  ): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const cleanPath = normalizePath(link);
    const slug = extractSlug(cleanPath);
    if (!slug) return undefined;

    const candidates = getCandidatePostTypes(cleanPath);
    const [post, genreMap] = await Promise.all([
      this.fetchSinglePost(slug, candidates),
      getGenreMap(this.fetchFn),
    ]);

    if (!post || !isCatalogPostType(post.type)) {
      return undefined;
    }

    const seasons =
      post.type === "movies"
        ? undefined
        : await fetchAllSeasons(post, post.type, this.fetchFn);

    return mapPostToMediaDetail(post, genreMap, seasons);
  }
}
