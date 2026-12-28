import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { danimadosFetch } from "./client";
import {
  DANIMADOS_BASE_URL,
  DANIMADOS_LINK_PREFIX,
  DANIMADOS_PROVIDER_ID,
} from "./types";

export interface DanimadosGetAllDeps {
  fetchFn?: typeof fetch;
}

export function extractDanimadosSeriesSlug(rawHref: string): string | null {
  const match = rawHref.match(/\/series\/([^/?#]+)/i);
  return match ? match[1] : null;
}

export function buildDanimadosListPath(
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
  if (trimmedSlug && trimmedSlug !== "series" && trimmedSlug !== "serie") {
    const normalized = trimmedSlug.startsWith("genero/")
      ? trimmedSlug
      : `genero/${trimmedSlug}`;
    return safePage > 1 ? `/${normalized}/page/${safePage}/` : `/${normalized}/`;
  }

  return safePage > 1 ? `/series/page/${safePage}/` : "/series/";
}

function normalizePosterUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const upgraded = trimmed.replace(/\/t\/p\/w(?:92|154|185)\//i, "/t/p/w500/");
  if (upgraded.startsWith("http://") || upgraded.startsWith("https://")) return upgraded;
  if (upgraded.startsWith("//")) return `https:${upgraded}`;
  return `${DANIMADOS_BASE_URL}${upgraded.startsWith("/") ? upgraded : `/${upgraded}`}`;
}

export function parseDanimadosCatalogHtml(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seen = new Set<string>();

  $("article").each((_, el) => {
    const card = $(el);
    const href = card.find("a[href*='/series/']").first().attr("href")?.trim();
    if (!href) return;

    const itemSlug = extractDanimadosSeriesSlug(href);
    if (!itemSlug || seen.has(itemSlug)) return;
    seen.add(itemSlug);

    const img = card.find("img").first();
    const title =
      card.find(".title a, h3").first().text().trim() ||
      img.attr("alt")?.trim() ||
      itemSlug;
    const yearText = card.find(".year").first().text() || card.find(".meta").first().text();
    const yearMatch = yearText.match(/\b(19|20)\d{2}\b/);
    const ratingMatch = card.find(".rating").first().text().match(/\d+(?:\.\d+)?/);
    const image = normalizePosterUrl(img.attr("data-src") || img.attr("src"));

    movies.push({
      title,
      link: `serie/${DANIMADOS_LINK_PREFIX}${itemSlug}`,
      image,
      rating: ratingMatch ? Number.parseFloat(ratingMatch[0]).toFixed(1) : "",
      year: yearMatch ? yearMatch[0] : "",
      type: "serie",
      provider: DANIMADOS_PROVIDER_ID,
      context: {
        provider: DANIMADOS_PROVIDER_ID,
        slug: itemSlug,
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

  constructor(deps: DanimadosGetAllDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber = 1,
  ): Promise<Movies | undefined> {
    const safePage = Number.isFinite(pageNumber) && pageNumber > 0 ? Math.floor(pageNumber) : 1;
    const path = buildDanimadosListPath(search, slug, safePage);
    try {
      const html = await danimadosFetch(path, { fetchFn: this.fetchFn });
      return parseDanimadosCatalogHtml(html, safePage);
    } catch (err) {
      console.error(`[Danimados] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
