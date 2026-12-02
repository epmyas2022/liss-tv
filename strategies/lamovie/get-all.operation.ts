import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { lamovieFetchJson } from "./client";
import { mapPostToMediaItem } from "./mappers";
import type { LaMovieListingResponse } from "./types";

const POSTS_PER_PAGE = 24;

function buildListingEndpoint(search?: string, slug?: string, pageNumber = 1): string {
  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    return `/search?q=${encodeURIComponent(trimmedSearch)}&postType=any&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
  }

  const normalizedSlug = slug?.trim().toLowerCase().replace(/^\/+|\/+$/g, "") || "";
  if (
    !normalizedSlug ||
    normalizedSlug === "home" ||
    normalizedSlug === "movies" ||
    normalizedSlug === "peliculas"
  ) {
    return `/listing/movies?postType=movies&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
  }
  if (normalizedSlug === "series" || normalizedSlug === "tvshows") {
    return `/listing/tvshows?postType=tvshows&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
  }
  if (normalizedSlug === "animes" || normalizedSlug === "anime") {
    return `/listing/animes?postType=animes&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
  }
  if (normalizedSlug === "novelas" || normalizedSlug === "novels") {
    return `/listing/novels?postType=novels&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
  }

  return `/listing/${encodeURIComponent(normalizedSlug)}?postType=${encodeURIComponent(
    normalizedSlug,
  )}&page=${pageNumber}&postsPerPage=${POSTS_PER_PAGE}`;
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn: typeof fetch;

  constructor(fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber = 1,
  ): Promise<Movies | undefined> {
    const endpoint = buildListingEndpoint(search, slug, pageNumber);

    try {
      const response = await lamovieFetchJson<LaMovieListingResponse>(
        endpoint,
        {},
        this.fetchFn,
      );

      if (response.error && response.message?.toLowerCase() === "empty") {
        return {
          movies: [],
          lastPageNumber: 1,
          hasMore: false,
        };
      }

      if (response.error) {
        return undefined;
      }

      const rawPosts = Array.isArray(response.data?.posts) ? response.data.posts : [];
      const seenLinks = new Set<string>();
      const movies: MediaItem[] = [];

      for (const post of rawPosts) {
        const mapped = mapPostToMediaItem(post);
        if (!mapped || seenLinks.has(mapped.link)) continue;
        seenLinks.add(mapped.link);
        movies.push(mapped);
      }

      const lastPageNumber = response.data?.pagination?.last_page ?? pageNumber;
      return {
        movies,
        lastPageNumber,
        hasMore: lastPageNumber > pageNumber,
      };
    } catch (err) {
      console.warn(`[LaMovie] GetAll failed for ${endpoint}:`, err);
      return undefined;
    }
  }
}
