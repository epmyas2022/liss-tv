import * as cheerio from "cheerio";
import type { MediaItem, MediaType, Movies, StrategyGetAllMovies } from "@/types/movie";
import { peliplayhdFetch } from "./client";
import {
  PELIPLAYHD_BASE_URL,
  PELIPLAYHD_LINK_PREFIX,
  PELIPLAYHD_PROVIDER_ID,
} from "./types";

export interface PeliplayhdGetAllDeps {
  fetchFn?: typeof fetch;
}

function normalizeImageUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return `${PELIPLAYHD_BASE_URL}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
}

export function extractPeliplayhdSlug(rawHref: string): {
  kind: "peliculas" | "series";
  slug: string;
  mediaType: MediaType;
} | null {
  const match = rawHref.match(/\/(peliculas|series)\/([^/?#]+)/i);
  if (!match) return null;
  const kind = match[1].toLowerCase() === "series" ? "series" : "peliculas";
  return {
    kind,
    slug: match[2],
    mediaType: kind === "series" ? "serie" : "movie",
  };
}

export function buildPeliplayhdListPath(
  search?: string,
  slug?: string,
  pageNumber = 1,
): string {
  const safePage = Number.isFinite(pageNumber) && pageNumber > 1 ? Math.floor(pageNumber) : 1;
  const trimmedSearch = search?.trim();
  if (trimmedSearch) {
    const base = safePage > 1 ? `/page/${safePage}/` : "/";
    return `${base}?s=${encodeURIComponent(trimmedSearch)}`;
  }

  const trimmedSlug = slug?.trim().replace(/^\/+|\/+$/g, "");
  if (trimmedSlug === "series" || trimmedSlug === "serie") {
    return safePage > 1 ? `/series/page/${safePage}/` : "/series/";
  }
  if (trimmedSlug === "peliculas" || trimmedSlug === "movies" || trimmedSlug === "movie") {
    return safePage > 1 ? `/peliculas/page/${safePage}/` : "/peliculas/";
  }
  if (trimmedSlug) {
    const normalized = trimmedSlug.startsWith("category/")
      ? trimmedSlug
      : `category/${trimmedSlug}`;
    return safePage > 1 ? `/${normalized}/page/${safePage}/` : `/${normalized}/`;
  }

  return safePage > 1 ? `/peliculas/page/${safePage}/` : "/peliculas/";
}

export function parsePeliplayhdCatalogHtml(
  html: string,
  currentPage = 1,
): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seen = new Set<string>();

  $("article.post").each((_, el) => {
    const card = $(el);
    const href = card.find("a.lnk-blk[href], a[href]").first().attr("href")?.trim();
    if (!href) return;

    const parsed = extractPeliplayhdSlug(href);
    if (!parsed) return;

    const key = `${parsed.kind}:${parsed.slug}`;
    if (seen.has(key)) return;
    seen.add(key);

    const img = card.find("img").first();
    const title =
      card.find(".entry-title").first().text().trim() ||
      img.attr("alt")?.replace(/^Image\s+/i, "").trim() ||
      parsed.slug;
    const year = card.find(".year").first().text().trim();
    const ratingText = card.find(".vote").first().text().replace(/TMDB/i, "").trim();
    const rating = ratingText && /^\d+(?:\.\d+)?$/.test(ratingText)
      ? Number.parseFloat(ratingText).toFixed(1)
      : "";
    const image = normalizeImageUrl(img.attr("src") || img.attr("data-src"));
    const linkPrefix = parsed.mediaType === "serie" ? "serie" : "pelicula";

    movies.push({
      title,
      link: `${linkPrefix}/${PELIPLAYHD_LINK_PREFIX}${parsed.slug}`,
      image,
      rating,
      year,
      type: parsed.mediaType,
      provider: PELIPLAYHD_PROVIDER_ID,
      context: {
        provider: PELIPLAYHD_PROVIDER_ID,
        slug: parsed.slug,
        upstreamType: parsed.kind,
      },
    });
  });

  let lastPageNumber = currentPage;
  $("a[href*='/page/']").each((_, el) => {
    const match = ($(el).attr("href") ?? "").match(/\/page\/(\d+)/);
    if (!match) return;
    const num = Number.parseInt(match[1], 10);
    if (Number.isFinite(num) && num > lastPageNumber) lastPageNumber = num;
  });

  return {
    movies,
    lastPageNumber,
    hasMore: currentPage < lastPageNumber,
  };
}

export class GetAll implements StrategyGetAllMovies {
  private readonly fetchFn: typeof fetch;

  constructor(deps: PeliplayhdGetAllDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber = 1,
  ): Promise<Movies | undefined> {
    const safePage = Number.isFinite(pageNumber) && pageNumber > 0 ? Math.floor(pageNumber) : 1;
    const path = buildPeliplayhdListPath(search, slug, safePage);
    try {
      const html = await peliplayhdFetch(path, { fetchFn: this.fetchFn });
      return parsePeliplayhdCatalogHtml(html, safePage);
    } catch (err) {
      console.error(`[PeliPlayHD] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
