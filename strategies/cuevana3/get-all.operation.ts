import type { MediaItem, MediaType, Movies, StrategyGetAllMovies } from "@/types/movie";
import { cuevana3Fetch, extractCuevana3NextData } from "./client";
import {
  CUEVANA3_PROVIDER_ID,
  CUEVANA3_SLUG_PREFIX,
  type Cuevana3ListItem,
  type Cuevana3ListPageProps,
} from "./types";

const MOVIE_SLUGS = new Set(["", "home", "movies", "movie", "peliculas", "pelicula"]);
const SERIES_SLUGS = new Set(["series", "serie", "tv"]);
const GENRE_PREFIXES = ["generos/", "genero/", "category/"];
const TMDB_ORIGINAL_SIZE = "/t/p/original/";
const TMDB_POSTER_SIZE = "/t/p/w500/";

export interface Cuevana3GetAllDeps {
  fetchFn?: typeof fetch;
}

export interface Cuevana3ListQuery {
  slug?: string;
  search?: string;
  page?: number;
}

function normalizePageNumber(page?: number): number {
  if (!page || !Number.isFinite(page) || page < 1) return 1;
  return Math.floor(page);
}

function withPage(basePath: string, page: number): string {
  return page > 1 ? `${basePath}/page/${page}` : basePath;
}

function stripGenrePrefix(slug: string): string {
  const lower = slug.toLowerCase();
  const prefix = GENRE_PREFIXES.find((p) => lower.startsWith(p));
  return prefix ? slug.slice(prefix.length) : slug;
}

export function resolveCuevana3ListPath(query?: Cuevana3ListQuery): {
  path: string;
  isSeriesRoute: boolean;
} {
  const page = normalizePageNumber(query?.page);
  const search = query?.search?.trim();
  if (search) {
    const encoded = encodeURIComponent(search);
    const path = page > 1 ? `/search?q=${encoded}&page=${page}` : `/search?q=${encoded}`;
    return { path, isSeriesRoute: false };
  }

  const rawSlug = (query?.slug ?? "").trim().replace(/^\/+|\/+$/g, "");
  const lowerSlug = rawSlug.toLowerCase();
  if (MOVIE_SLUGS.has(lowerSlug)) {
    return { path: withPage("/peliculas", page), isSeriesRoute: false };
  }
  if (SERIES_SLUGS.has(lowerSlug)) {
    return { path: withPage("/series", page), isSeriesRoute: true };
  }
  if (lowerSlug === "estrenos") {
    return { path: withPage("/peliculas/estrenos", page), isSeriesRoute: false };
  }

  const genre = encodeURIComponent(stripGenrePrefix(rawSlug));
  return { path: withPage(`/genero/${genre}`, page), isSeriesRoute: false };
}

export function buildCuevana3CanonicalLink(
  rawUrlSlug: string,
  slugName: string,
  fallbackIsSerie: boolean,
): { link: string; type: MediaType } {
  const clean = rawUrlSlug.trim().replace(/^\/+/, "");
  const isSerie =
    clean.startsWith("series/") || (!clean.startsWith("movies/") && fallbackIsSerie);
  const type: MediaType = isSerie ? "serie" : "movie";
  const prefix = isSerie ? "serie" : "pelicula";
  return { link: `/${prefix}/${CUEVANA3_SLUG_PREFIX}${slugName}`, type };
}

export function normalizeCuevana3PosterUrl(url?: string): string {
  const trimmed = url?.trim() ?? "";
  return trimmed.replace(TMDB_ORIGINAL_SIZE, TMDB_POSTER_SIZE);
}

export function extractCuevana3Year(releaseDate?: string): string {
  return releaseDate?.match(/\b(19|20)\d{2}\b/)?.[0] ?? "";
}

export function formatCuevana3Rating(average?: number | string): string {
  const num = Number(average);
  if (average === undefined || average === "" || !Number.isFinite(num) || num <= 0) return "";
  return num.toFixed(1);
}

function resolveSlugName(item: Cuevana3ListItem): string | undefined {
  const fromSlug = item.slug?.name?.trim();
  if (fromSlug) return fromSlug;
  return item.url?.slug?.split("/").filter(Boolean).pop();
}

function mapListItem(item: Cuevana3ListItem, isSeriesRoute: boolean): MediaItem | null {
  const rawUrlSlug = item.url?.slug?.trim();
  const slugName = resolveSlugName(item);
  const title = item.titles?.name?.trim() || item.titles?.original?.name?.trim();
  if (!rawUrlSlug || !slugName || !title) return null;

  const { link, type } = buildCuevana3CanonicalLink(rawUrlSlug, slugName, isSeriesRoute);
  return {
    id: link,
    link,
    title,
    image: normalizeCuevana3PosterUrl(item.images?.poster),
    year: extractCuevana3Year(item.releaseDate),
    rating: formatCuevana3Rating(item.rate?.average),
    type,
    provider: CUEVANA3_PROVIDER_ID,
  };
}

function resolveLastPage(pages: unknown, currentPage: number): number {
  return typeof pages === "number" && Number.isFinite(pages) && pages >= 1
    ? Math.floor(pages)
    : currentPage;
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: Cuevana3GetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(search?: string, slug?: string, pageNumber?: number): Promise<Movies | undefined> {
    const page = normalizePageNumber(pageNumber);
    const { path, isSeriesRoute } = resolveCuevana3ListPath({ slug, search, page });
    const html = await cuevana3Fetch(path, { fetchFn: this.fetchFn });
    const props = extractCuevana3NextData<Cuevana3ListPageProps>(html);
    if (!props) return { movies: [], lastPageNumber: page, hasMore: false };

    const movies: MediaItem[] = [];
    const seen = new Set<string>();
    for (const raw of props.movies ?? []) {
      const mapped = mapListItem(raw, isSeriesRoute);
      if (!mapped || seen.has(mapped.link)) continue;
      seen.add(mapped.link);
      movies.push(mapped);
    }

    const lastPageNumber = resolveLastPage(props.pages, page);
    return { movies, lastPageNumber, hasMore: page < lastPageNumber };
  }
}
