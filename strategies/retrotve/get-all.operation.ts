import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { normalizeProtocolRelativeUrl, retrotveFetch } from "./client";
import { RETROTVE_PROVIDER_ID, RETROTVE_SLUG_PREFIX } from "./types";

const MOVIE_SLUGS = new Set(["", "home", "peliculas", "pelicula", "movies", "movie"]);
const SERIES_SLUGS = new Set(["series", "serie", "tv", "lista-de-series"]);

export function buildRetrotveListPath(
  search?: string,
  slug?: string,
  pageNumber = 1,
): string {
  const page = pageNumber > 1 ? Math.floor(pageNumber) : 1;
  const trimmedSearch = search?.trim() ?? "";
  if (trimmedSearch) {
    const encoded = encodeURIComponent(trimmedSearch);
    return page > 1 ? `/page/${page}/?s=${encoded}` : `/?s=${encoded}`;
  }

  const normalizedSlug = (slug ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  let basePath = "/peliculas";
  if (MOVIE_SLUGS.has(normalizedSlug)) {
    basePath = "/peliculas";
  } else if (SERIES_SLUGS.has(normalizedSlug)) {
    basePath = "/lista-de-series";
  } else {
    basePath = `/${normalizedSlug}`;
  }

  return page > 1 ? `${basePath}/page/${page}/` : `${basePath}/`;
}

function parseMaxPage($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".pagination a, .wp-pagenavi a, a.page-numbers").each((_, el) => {
    const num = Number.parseInt($(el).text().trim(), 10);
    if (Number.isFinite(num) && num > maxPage) {
      maxPage = num;
    }
  });
  return maxPage;
}

export function parseRetrotveCatalog(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seen = new Set<string>();

  $("article.TPost, article").each((_, el) => {
    const $el = $(el);
    const $link = $el.find("a[href*='/pelicula/'], a[href*='/serie/']").first();
    const href = ($link.attr("href") ?? "").trim();
    const match = href.match(/\/(pelicula|serie)\/([^/?#]+)\/?/i);
    if (!match) return;

    const isSeries = match[1].toLowerCase() === "serie";
    const slug = match[2];
    const link = `/${isSeries ? "serie" : "pelicula"}/${RETROTVE_SLUG_PREFIX}${slug}`;
    if (seen.has(link)) return;
    seen.add(link);

    const title =
      $el.find(".Title").first().text().replace(/\s+/g, " ").trim() ||
      $el.find("img").attr("alt")?.replace(/^Image\s+/i, "").trim() ||
      "";
    if (!title) return;

    const $img = $el.find(".Image img, img").first();
    const image = normalizeProtocolRelativeUrl($img.attr("data-src") || $img.attr("src") || "");
    const yearMatch = $el.find(".Year, .Date").first().text().match(/\b(19|20)\d{2}\b/);
    const year = yearMatch ? yearMatch[0] : "";

    movies.push({
      id: slug,
      title,
      image,
      link,
      rating: "",
      year,
      type: isSeries ? "serie" : "movie",
      provider: RETROTVE_PROVIDER_ID,
      context: {
        provider: RETROTVE_PROVIDER_ID,
        slug,
        upstreamUrl: href,
      },
    });
  });

  const lastPageNumber = parseMaxPage($, currentPage);
  return {
    movies,
    lastPageNumber,
    hasMore: currentPage < lastPageNumber,
  };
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
    const page = pageNumber && pageNumber > 0 ? pageNumber : 1;
    const path = buildRetrotveListPath(search, slug, page);

    try {
      const html = await retrotveFetch(path, { fetchFn: this.fetchFn });
      return parseRetrotveCatalog(html, page);
    } catch (err) {
      console.warn(`[RetroTVE] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
