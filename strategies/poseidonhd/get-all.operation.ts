import type { MediaItem, MediaType, Movies, StrategyGetAllMovies } from "@/types/movie";
import { extractNextDataProps, poseidonHdFetch } from "@/strategies/poseidonhd/client";
import {
  POSEIDONHD_PROVIDER_ID,
  type PoseidonListItem,
  type PoseidonListPageProps,
} from "@/strategies/poseidonhd/types";

const MOVIE_SLUGS = new Set([
  "",
  "home",
  "movies",
  "movie",
  "peliculas",
  "pelicula",
  "estrenos",
]);

const SERIES_SLUGS = new Set(["series", "serie", "tv"]);

export interface PoseidonHdGetAllDeps {
  fetchFn?: typeof fetch;
}

function normalizePageNumber(page?: number): number {
  if (!page || !Number.isFinite(page) || page < 1) return 1;
  return Math.floor(page);
}

export function resolvePoseidonListPath(query?: {
  slug?: string;
  search?: string;
  page?: number;
}): { path: string; isSeriesRoute: boolean } {
  const page = normalizePageNumber(query?.page);
  const search = query?.search?.trim();
  if (search) {
    const encoded = encodeURIComponent(search);
    const path =
      page > 1 ? `/search?q=${encoded}&page=${page}` : `/search?q=${encoded}`;
    return { path, isSeriesRoute: false };
  }

  const rawSlug = (query?.slug ?? "").trim().replace(/^\/+|\/+$/g, "");
  const lowerSlug = rawSlug.toLowerCase();

  if (MOVIE_SLUGS.has(lowerSlug)) {
    return {
      path: page > 1 ? `/peliculas/page/${page}` : "/peliculas",
      isSeriesRoute: false,
    };
  }

  if (SERIES_SLUGS.has(lowerSlug)) {
    return {
      path: page > 1 ? `/series/page/${page}` : "/series",
      isSeriesRoute: true,
    };
  }

  let genreSlug = rawSlug;
  if (lowerSlug.startsWith("generos/")) {
    genreSlug = rawSlug.slice("generos/".length);
  } else if (lowerSlug.startsWith("genero/")) {
    genreSlug = rawSlug.slice("genero/".length);
  } else if (lowerSlug.startsWith("category/")) {
    genreSlug = rawSlug.slice("category/".length);
  }

  const cleanGenre = genreSlug.replace(/^\/+|\/+$/g, "");
  const basePath = `/generos/${encodeURIComponent(cleanGenre)}`;
  return {
    path: page > 1 ? `${basePath}/page/${page}` : basePath,
    isSeriesRoute: false,
  };
}

function extractYear(releaseDate?: string): string {
  if (!releaseDate) return "";
  const match = releaseDate.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : "";
}

function formatRating(average?: number | string): string {
  if (average === undefined || average === null || average === "") return "";
  const num = Number(average);
  if (!Number.isFinite(num) || num <= 0) return "";
  return num.toFixed(1);
}

export function buildPoseidonCanonicalLink(
  rawSlug: string,
  fallbackIsSerie: boolean,
): { link: string; type: MediaType } {
  const clean = rawSlug.trim().replace(/^\/+/, "");
  const isSerie =
    clean.startsWith("series/") ||
    clean.startsWith("serie/") ||
    (!clean.startsWith("movies/") &&
      !clean.startsWith("pelicula/") &&
      fallbackIsSerie);

  const stripped = clean
    .replace(/^series\//i, "")
    .replace(/^serie\//i, "")
    .replace(/^movies\//i, "")
    .replace(/^pelicula\//i, "");

  const parts = stripped.split("/").filter(Boolean);
  const encodedSlug =
    parts.length >= 2
      ? `ph-${parts[0]}--${parts.slice(1).join("-")}`
      : `ph-${stripped}`;

  const type: MediaType = isSerie ? "serie" : "movie";
  const prefix = type === "serie" ? "serie" : "pelicula";
  return {
    link: `/${prefix}/${encodedSlug}`,
    type,
  };
}

function mapListItem(
  item: PoseidonListItem,
  isSeriesRoute: boolean,
): MediaItem | null {
  const rawSlug = item.url?.slug?.trim();
  const title = item.titles?.name?.trim() || item.titles?.original?.name?.trim();
  if (!rawSlug || !title) return null;

  const { link, type } = buildPoseidonCanonicalLink(rawSlug, isSeriesRoute);
  const tmdbId =
    item.TMDbId !== undefined && item.TMDbId !== null && String(item.TMDbId).trim() !== ""
      ? String(item.TMDbId).trim()
      : undefined;
  const originalTitle = item.titles?.original?.name?.trim();
  const distinctOriginalTitle =
    originalTitle && originalTitle.toLowerCase() !== title.toLowerCase()
      ? originalTitle
      : undefined;

  return {
    id: tmdbId,
    title,
    link,
    image: item.images?.poster?.trim() ?? "",
    rating: formatRating(item.rate?.average),
    year: extractYear(item.releaseDate),
    type,
    provider: POSEIDONHD_PROVIDER_ID,
    context: {
      provider: POSEIDONHD_PROVIDER_ID,
      ...(tmdbId ? { tmdbId } : {}),
      ...(distinctOriginalTitle ? { originalTitle: distinctOriginalTitle } : {}),
    },
  };
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: PoseidonHdGetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = normalizePageNumber(pageNumber);
    const { path, isSeriesRoute } = resolvePoseidonListPath({
      slug,
      search,
      page,
    });

    const html = await poseidonHdFetch(path, { fetchFn: this.fetchFn });
    const props = extractNextDataProps<PoseidonListPageProps>(html);
    if (!props) {
      return { movies: [], lastPageNumber: page, hasMore: false };
    }

    const rawItems = Array.isArray(props.movies) ? props.movies : [];
    const movies: MediaItem[] = [];
    const seen = new Set<string>();

    for (const raw of rawItems) {
      const mapped = mapListItem(raw, isSeriesRoute);
      if (!mapped || seen.has(mapped.link)) continue;
      seen.add(mapped.link);
      movies.push(mapped);
    }

    const lastPageNumber =
      typeof props.pages === "number" && Number.isFinite(props.pages) && props.pages >= 1
        ? Math.floor(props.pages)
        : page;

    return {
      movies,
      lastPageNumber,
      hasMore: page < lastPageNumber,
    };
  }
}
