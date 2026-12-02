import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { pelismartFetch } from "./client";

const VALID_MEDIA_PATH_RE = /\/(?:pelicula|serie|anime)\//i;

function normalizeImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
}

function parseMaxPage($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".catalog__paginator a[href]").each((_, el) => {
    const textPage = parseInt($(el).text().trim(), 10);
    if (!Number.isNaN(textPage) && textPage > maxPage) {
      maxPage = textPage;
    }

    const href = $(el).attr("href") || "";
    const pageMatch = href.match(/[?&]page=(\d+)/);
    if (pageMatch) {
      const hrefPage = parseInt(pageMatch[1], 10);
      if (!Number.isNaN(hrefPage) && hrefPage > maxPage) {
        maxPage = hrefPage;
      }
    }
  });
  return maxPage;
}

export function parsePelismartCatalog(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $(".card").each((_, el) => {
    const $card = $(el);
    const titleLink = $card.find(".card__title a[href]").first();
    const coverLink = $card.find(".card__cover a[href]").first();
    const rawHref = (titleLink.attr("href") || coverLink.attr("href") || "").trim();

    if (!rawHref || !VALID_MEDIA_PATH_RE.test(rawHref)) return;

    const imgEl = $card.find(".card__cover img").first();
    const title = (titleLink.text().trim() || imgEl.attr("alt")?.trim() || "").trim();
    if (!title) return;

    const strippedPath = rawHref
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/#.*$/, "")
      .replace(/\?.*$/, "")
      .replace(/\/+$/, "");

    const isAnime = strippedPath.includes("/anime/");
    const isSerie = isAnime || strippedPath.includes("/serie/");
    const cleanSlug = strippedPath.replace(/^\/?(?:pelicula|serie|anime)\//i, "");
    if (!cleanSlug) return;

    const normalizedLink = isSerie ? `/serie/${cleanSlug}` : `/pelicula/${cleanSlug}`;
    if (seenLinks.has(normalizedLink)) return;
    seenLinks.add(normalizedLink);

    const image = normalizeImageUrl(imgEl.attr("src") || imgEl.attr("data-src") || "");
    const rawYear = $card.find(".card__info-movies .year").first().text().trim();
    const yearMatch = (rawYear || $card.text()).match(/\b(19\d\d|20\d\d)\b/);
    const year = yearMatch ? yearMatch[0] : "";
    const rating = $card.find(".card__rate").first().text().replace(/[^0-9.]/g, "").trim();

    movies.push({
      id: cleanSlug,
      link: normalizedLink,
      title,
      image,
      year,
      rating,
      type: isSerie ? "serie" : "movie",
      provider: "pelismart",
      context: {
        provider: "pelismart",
        slug: cleanSlug,
        ...(isAnime ? { upstreamType: "anime" } : {}),
      },
    });
  });

  const lastPageNumber = parseMaxPage($, currentPage);

  return {
    movies,
    lastPageNumber,
    hasMore: lastPageNumber > currentPage,
  };
}

function buildCatalogEndpoint(search?: string, slug?: string, pageNumber = 1): string {
  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    return `/search?s=${encodeURIComponent(trimmedSearch)}&page=${pageNumber}`;
  }

  const cleanSlug = slug?.trim().replace(/^\/+/, "");
  if (!cleanSlug || cleanSlug === "home" || cleanSlug === "movies") {
    return `/peliculas?page=${pageNumber}`;
  }
  if (cleanSlug === "series") {
    return `/series?page=${pageNumber}`;
  }
  if (cleanSlug === "animes") {
    return `/animes?page=${pageNumber}`;
  }

  return `/${cleanSlug}?page=${pageNumber}`;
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
    const endpoint = buildCatalogEndpoint(search, slug, pageNumber);

    try {
      const res = await pelismartFetch(endpoint, {}, this.fetchFn);
      const html = await res.text();
      return parsePelismartCatalog(html, pageNumber);
    } catch (err) {
      console.warn(`[Pelismart] GetAll failed for ${endpoint}:`, err);
      return undefined;
    }
  }
}
