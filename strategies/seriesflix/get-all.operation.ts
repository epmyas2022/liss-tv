import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { seriesflixFetch } from "./client";
import { SERIESFLIX_BASE_URL, SERIESFLIX_PROVIDER_ID } from "./types";

const SF_LINK_PREFIX = "sf--";

export interface SeriesflixGetAllDeps {
  fetchFn?: typeof fetch;
}

export function normalizeSeriesflixImageUrl(rawUrl?: string): string {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${SERIESFLIX_BASE_URL}${trimmed}`;
  return trimmed;
}

export function resolveSeriesflixListPath(params: {
  search?: string;
  slug?: string;
  page?: number;
}): string {
  const page = Math.max(1, params.page ?? 1);
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    const encoded = encodeURIComponent(trimmedSearch);
    return page > 1 ? `/page/${page}/?s=${encoded}` : `/?s=${encoded}`;
  }

  const normalizedSlug = (params.slug ?? "").trim().toLowerCase().replace(/^\/+|\/+$/g, "");
  if (
    !normalizedSlug ||
    normalizedSlug === "series" ||
    normalizedSlug === "peliculas" ||
    normalizedSlug === "estrenos"
  ) {
    return page > 1 ? `/series-online/page/${page}/` : "/series-online/";
  }

  const genreSlug = normalizedSlug.replace(/^(?:genero|generos|genre)\//, "");
  return page > 1
    ? `/genero/${encodeURIComponent(genreSlug)}/page/${page}/`
    : `/genero/${encodeURIComponent(genreSlug)}/`;
}

export function buildSeriesflixCanonicalLink(rawHref: string): string | null {
  let pathname: string;
  try {
    pathname = rawHref.startsWith("http")
      ? new URL(rawHref).pathname
      : rawHref.startsWith("/")
        ? rawHref
        : `/${rawHref}`;
  } catch {
    return null;
  }

  const clean = pathname.replace(/\/+$/, "");
  const serieMatch = clean.match(/^\/serie\/([^/]+)$/i);
  if (!serieMatch) return null;

  const slug = serieMatch[1].replace(/^sf--/i, "");
  return `/serie/${SF_LINK_PREFIX}${slug}`;
}

function extractLastPageNumber($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".nav-links a, .wp-pagenavi a, .navigation a, .pagination a").each((_, el) => {
    const text = $(el).text().trim();
    if (/^\d+$/.test(text)) {
      const n = Number.parseInt(text, 10);
      if (n > maxPage) maxPage = n;
    }
    const href = $(el).attr("href") ?? "";
    const pageMatch = href.match(/\/page\/(\d+)/i);
    if (pageMatch) {
      const n = Number.parseInt(pageMatch[1], 10);
      if (n > maxPage) maxPage = n;
    }
  });
  return maxPage;
}

export function parseSeriesflixCatalog(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("ul.MovieList li article.TPost, main article.TPost").each((_, el) => {
    const $el = $(el);
    const rawHref = $el.find("a[href*='/serie/']").first().attr("href") ?? "";
    const canonicalLink = buildSeriesflixCanonicalLink(rawHref);
    if (!canonicalLink || seenLinks.has(canonicalLink)) return;
    seenLinks.add(canonicalLink);

    const rawTitle = $el.find("h2.Title, .Title").first().text().trim();
    const title = rawTitle.replace(/^Serie\s+/i, "").trim();
    if (!title) return;

    const $img = $el.find("img").first();
    const image = normalizeSeriesflixImageUrl($img.attr("data-src") || $img.attr("src"));
    const year =
      $el.find(".Qlty.Yr, .Info .Date").first().text().trim().match(/\b(?:19|20)\d{2}\b/)?.[0] ?? "";
    const ratingText = $el.find(".Vote, .Average").first().text().trim();
    const rating = ratingText.match(/\d+(?:\.\d+)?/)?.[0] ?? "";

    movies.push({
      link: canonicalLink,
      title,
      image,
      rating,
      year,
      type: "serie",
      provider: SERIESFLIX_PROVIDER_ID,
      context: {
        provider: SERIESFLIX_PROVIDER_ID,
        upstreamUrl: rawHref.startsWith("http")
          ? rawHref
          : `${SERIESFLIX_BASE_URL}${rawHref.startsWith("/") ? "" : "/"}${rawHref}`,
      },
    });
  });

  const lastPageNumber = extractLastPageNumber($, currentPage);
  return {
    movies,
    lastPageNumber,
    hasMore: currentPage < lastPageNumber,
  };
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: SeriesflixGetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = Math.max(1, pageNumber ?? 1);
    const path = resolveSeriesflixListPath({ search, slug, page });

    try {
      const html = await seriesflixFetch(path, { fetchFn: this.fetchFn });
      return parseSeriesflixCatalog(html, page);
    } catch (err) {
      console.warn(`[SeriesFlix] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
