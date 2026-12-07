import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { PELIS182_BASE_URL, Pelis182Error, pelis182Fetch } from "./client";

const MOVIE_SLUGS = new Set([
  "",
  "home",
  "movies",
  "movie",
  "peliculas",
  "pelicula",
  "catalogo",
]);

const SERIES_SLUGS = new Set(["series", "serie", "tv"]);

const NON_CONTENT_SEGMENTS = new Set([
  "category",
  "catalogo",
  "feed",
  "wp-json",
  "wp-content",
  "page",
  "tag",
]);

function normalizePageNumber(page?: number): number {
  if (!page || !Number.isFinite(page) || page < 1) return 1;
  return Math.floor(page);
}

function appendPageSegment(basePath: string, page: number): string {
  const clean = basePath.endsWith("/") ? basePath : `${basePath}/`;
  if (page <= 1) return clean;
  return `${clean}page/${page}/`;
}

export function resolvePelis182ListPath(query?: {
  slug?: string;
  search?: string;
  page?: number;
}): { path: string; isSeriesRoute: boolean } {
  const page = normalizePageNumber(query?.page);
  const search = query?.search?.trim();
  if (search) {
    const encoded = encodeURIComponent(search);
    return {
      path: page > 1 ? `/page/${page}/?s=${encoded}` : `/?s=${encoded}`,
      isSeriesRoute: false,
    };
  }

  const rawSlug = (query?.slug ?? "").trim().replace(/^\/+|\/+$/g, "");
  const lowerSlug = rawSlug.toLowerCase();

  if (MOVIE_SLUGS.has(lowerSlug)) {
    return { path: appendPageSegment("/catalogo/", page), isSeriesRoute: false };
  }

  if (SERIES_SLUGS.has(lowerSlug)) {
    return { path: appendPageSegment("/category/series/", page), isSeriesRoute: true };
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
  return {
    path: appendPageSegment(`/category/${cleanGenre}/`, page),
    isSeriesRoute: cleanGenre.toLowerCase() === "series",
  };
}

function normalizeImageUrl(raw?: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:")) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${PELIS182_BASE_URL}${trimmed}`;
  return trimmed;
}

function extractSlugFromHref(rawHref: string): string | null {
  let pathname = rawHref.trim();
  if (!pathname) return null;

  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return null;
    }
  }

  pathname = pathname.split("#")[0].split("?")[0].replace(/^\/+|\/+$/g, "");
  if (!pathname) return null;

  const firstSegment = pathname.split("/")[0]?.toLowerCase() ?? "";
  if (NON_CONTENT_SEGMENTS.has(firstSegment) || pathname.includes("/")) {
    return null;
  }

  return pathname;
}

function parseMetaValues(spans: string[]): { year: string; rating: string } {
  let year = "";
  let rating = "";

  for (const text of spans) {
    const clean = text.trim();
    if (!clean) continue;
    if (!year && /^(19|20)\d{2}$/.test(clean)) {
      year = clean;
      continue;
    }
    if (!rating && /^\d+(?:[.,]\d+)?$/.test(clean)) {
      rating = clean.replace(",", ".");
    }
  }

  return { year, rating };
}

function parsePagination(
  $: cheerio.CheerioAPI,
  currentPage: number,
): { hasMore: boolean; lastPageNumber: number } {
  let maxPage = currentPage;

  $("nav.pagination a.page-numbers, ul.page-numbers a.page-numbers").each((_, el) => {
    const $el = $(el);
    const href = $el.attr("href") ?? "";
    const hrefMatch = href.match(/\/page\/(\d+)\//i);
    if (hrefMatch) {
      const num = Number.parseInt(hrefMatch[1], 10);
      if (Number.isFinite(num) && num > maxPage) maxPage = num;
    }

    const text = $el.text().trim();
    if (/^\d+$/.test(text)) {
      const num = Number.parseInt(text, 10);
      if (Number.isFinite(num) && num > maxPage) maxPage = num;
    }
  });

  const hasNextLink = $("a.next.page-numbers").length > 0;
  const hasMore = hasNextLink || maxPage > currentPage;
  return {
    hasMore,
    lastPageNumber: Math.max(maxPage, hasMore ? currentPage + 1 : currentPage),
  };
}

export function parsePelis182Catalog(
  html: string,
  currentPage = 1,
  isSeriesRoute = false,
): Movies {
  const safePage = normalizePageNumber(currentPage);
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("article.p182-card").each((_, element) => {
    const $card = $(element);
    const $anchor = $card.find("a[href]").first();
    const slug = extractSlugFromHref($anchor.attr("href") ?? "");
    if (!slug) return;

    const badgeText = $card.find(".p182-card__badge").first().text().trim().toLowerCase();
    const isSeries =
      isSeriesRoute ||
      badgeText.includes("serie") ||
      /-temporada-\d+$/i.test(slug);

    const link = isSeries ? `/serie/${slug}` : `/pelicula/${slug}`;
    if (seenLinks.has(link)) return;

    const $img = $card.find(".p182-card__image img").first();
    const title =
      $card.find("h3").first().text().trim() ||
      ($anchor.attr("aria-label") ?? "").trim() ||
      ($img.attr("alt") ?? "").replace(/^Póster de\s+/i, "").trim();

    if (!title) return;

    const image =
      normalizeImageUrl($img.attr("src")) || normalizeImageUrl($img.attr("data-src"));

    const metaSpans: string[] = [];
    $card.find(".p182-card__meta span").each((_, span) => {
      metaSpans.push($(span).text());
    });
    const { year, rating } = parseMetaValues(metaSpans);

    seenLinks.add(link);
    movies.push({
      title,
      link,
      image,
      type: isSeries ? "serie" : "movie",
      year,
      rating,
      provider: "pelis182",
      context: {
        provider: "pelis182",
        slug,
      },
    });
  });

  const { hasMore, lastPageNumber } = parsePagination($, safePage);
  return { movies, hasMore, lastPageNumber };
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn?: typeof fetch;

  constructor(fetchFn?: typeof fetch) {
    this.fetchFn = fetchFn;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = normalizePageNumber(pageNumber);
    const { path, isSeriesRoute } = resolvePelis182ListPath({ search, slug, page });

    try {
      const html = await pelis182Fetch(path, { fetchFn: this.fetchFn });
      return parsePelis182Catalog(html, page, isSeriesRoute);
    } catch (err) {
      if (err instanceof Pelis182Error && err.statusCode === 404 && search?.trim() && page > 1) {
        return { movies: [], hasMore: false, lastPageNumber: page - 1 };
      }
      console.warn(`[Pelis182 GetAll] Failed for ${path}:`, err);
      return undefined;
    }
  }
}
