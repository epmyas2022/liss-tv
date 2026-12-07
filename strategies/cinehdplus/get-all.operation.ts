import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { CINEHDPLUS_BASE_URL, cineHdPlusFetch } from "./client";

const MOVIE_SLUGS = new Set([
  "",
  "home",
  "movies",
  "movie",
  "peliculas",
  "pelicula",
  "film",
]);

const SERIES_SLUGS = new Set(["series", "serie", "tv"]);

function normalizePageNumber(page?: number): number {
  if (!page || !Number.isFinite(page) || page < 1) return 1;
  return Math.floor(page);
}

function appendPageQuery(path: string, page: number): string {
  if (page <= 1) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}page=${page}`;
}

export function resolveCineHdPlusListPath(query?: {
  slug?: string;
  search?: string;
  page?: number;
}): string {
  const page = normalizePageNumber(query?.page);
  const search = query?.search?.trim();
  if (search) {
    return appendPageQuery(`/buscar?q=${encodeURIComponent(search)}`, page);
  }

  const rawSlug = (query?.slug ?? "").trim().replace(/^\/+|\/+$/g, "");
  const lowerSlug = rawSlug.toLowerCase();

  if (MOVIE_SLUGS.has(lowerSlug)) {
    return appendPageQuery("/film", page);
  }
  if (SERIES_SLUGS.has(lowerSlug)) {
    return appendPageQuery("/series", page);
  }
  if (lowerSlug.startsWith("generos/")) {
    const genreSlug = rawSlug.slice("generos/".length);
    return appendPageQuery(`/genero/${genreSlug}`, page);
  }
  if (lowerSlug.startsWith("genero/")) {
    return appendPageQuery(`/${rawSlug}`, page);
  }

  return appendPageQuery(`/${rawSlug}`, page);
}

function normalizeImageUrl(raw?: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${CINEHDPLUS_BASE_URL}${trimmed}`;
  return trimmed;
}

function parseCardPath(rawHref: string): {
  link: string;
  type: "movie" | "serie";
  slug: string;
  upstreamPath: string;
} | null {
  let pathname = rawHref.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return null;
    }
  }

  pathname = pathname.split("#")[0].split("?")[0].replace(/\/+$/, "");

  const filmMatch = pathname.match(/^\/film\/([^/]+)$/);
  if (filmMatch) {
    const slug = filmMatch[1];
    return {
      link: `/pelicula/${slug}`,
      type: "movie",
      slug,
      upstreamPath: `/film/${slug}`,
    };
  }

  const serieMatch = pathname.match(/^\/serie\/([^/]+)$/);
  if (serieMatch) {
    const slug = serieMatch[1];
    return {
      link: `/serie/${slug}`,
      type: "serie",
      slug,
      upstreamPath: `/serie/${slug}`,
    };
  }

  return null;
}

function parseRating(raw: string): string | undefined {
  const normalized = raw.replace(",", ".");
  const match = normalized.match(/\d+(?:\.\d+)?/);
  return match ? match[0] : undefined;
}

function parseYear(raw: string): string | undefined {
  const match = raw.match(/\b(19|20)\d{2}\b/);
  return match ? match[0] : undefined;
}

function parsePagination($: cheerio.CheerioAPI, currentPage: number): {
  hasMore: boolean;
  lastPageNumber: number;
} {
  let maxPage = currentPage;
  const checkHref = (href?: string) => {
    if (!href) return;
    const match = href.match(/[?&]page=(\d+)/i);
    if (!match) return;
    const pageNum = Number.parseInt(match[1], 10);
    if (Number.isFinite(pageNum) && pageNum > maxPage) {
      maxPage = pageNum;
    }
  };

  $(".carica a[href]").each((_, el) => checkHref($(el).attr("href")));
  $("a[href*='page=']").each((_, el) => checkHref($(el).attr("href")));

  const hasMore = maxPage > currentPage;
  return {
    hasMore,
    lastPageNumber: hasMore ? Math.max(maxPage, currentPage + 1) : currentPage,
  };
}

export function parseCineHdPlusCatalog(html: string, currentPage = 1): Movies {
  const safePage = normalizePageNumber(currentPage);
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("a.cv[href]").each((_, element) => {
    const $card = $(element);
    const parsedPath = parseCardPath($card.attr("href") ?? "");
    if (!parsedPath || seenLinks.has(parsedPath.link)) return;

    const $img = $card.find(".cv-art img").first();
    const title =
      $card.find(".cv-t").first().text().trim() ||
      ($card.attr("title") ?? "").trim() ||
      ($img.attr("alt") ?? "").trim();

    if (!title) return;

    const image = normalizeImageUrl($img.attr("src") || $img.attr("data-src"));
    const year = parseYear($card.find(".cv-m").first().text());
    const rating = parseRating($card.find(".rate").first().text());

    seenLinks.add(parsedPath.link);
    movies.push({
      title,
      link: parsedPath.link,
      image,
      type: parsedPath.type,
      year,
      rating,
      provider: "cinehdplus",
      context: {
        provider: "cinehdplus",
        slug: parsedPath.slug,
        upstreamPath: parsedPath.upstreamPath,
      },
    });
  });

  const { hasMore, lastPageNumber } = parsePagination($, safePage);

  return {
    movies,
    hasMore,
    lastPageNumber,
  };
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn?: typeof fetch;

  constructor(fetchFn?: typeof fetch) {
    this.fetchFn = fetchFn;
  }

  async execute(query?: {
    slug?: string;
    search?: string;
    page?: number;
  }): Promise<Movies | undefined> {
    const page = normalizePageNumber(query?.page);
    const path = resolveCineHdPlusListPath(query);

    try {
      const html = await cineHdPlusFetch(path, { fetchFn: this.fetchFn });
      return parseCineHdPlusCatalog(html, page);
    } catch (err) {
      console.warn(`[CineHDPlus GetAll] Failed for ${path}:`, err);
      return undefined;
    }
  }
}
