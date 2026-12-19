import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { lacartoonsFetch } from "./client";
import { LACARTOONS_BASE_URL, LACARTOONS_PROVIDER_ID } from "./types";

const LC_LINK_PREFIX = "lc--";

export interface LacartoonsGetAllDeps {
  fetchFn?: typeof fetch;
}

export function normalizeLacartoonsImageUrl(rawUrl?: string): string {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${LACARTOONS_BASE_URL}${trimmed}`;
  return trimmed;
}

export function resolveLacartoonsListPath(params: {
  search?: string;
  page?: number;
}): string {
  const page = Math.max(1, params.page ?? 1);
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    const qs = new URLSearchParams({ utf8: "✓", Titulo: trimmedSearch });
    if (page > 1) qs.set("page", String(page));
    return `/?${qs.toString()}`;
  }
  return page > 1 ? `/?page=${page}` : "/";
}

export function buildLacartoonsCanonicalLink(rawHref: string): string | null {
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
  const match = clean.match(/^\/serie\/(?:lc--)?(\d+)$/i);
  if (!match) return null;

  return `/serie/${LC_LINK_PREFIX}${match[1]}`;
}

function extractLastPageNumber($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".pagination a, nav a[href*='page=']").each((_, el) => {
    const text = $(el).text().trim();
    if (/^\d+$/.test(text)) {
      const n = Number.parseInt(text, 10);
      if (n > maxPage) maxPage = n;
    }
    const href = $(el).attr("href") ?? "";
    const pageMatch = href.match(/[?&]page=(\d+)/i);
    if (pageMatch) {
      const n = Number.parseInt(pageMatch[1], 10);
      if (n > maxPage) maxPage = n;
    }
  });
  return maxPage;
}

export function parseLacartoonsCatalog(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("a[href*='/serie/']").each((_, el) => {
    const $el = $(el);
    const rawHref = ($el.attr("href") ?? "").trim();
    if (rawHref.includes("/capitulo/")) return;

    const canonicalLink = buildLacartoonsCanonicalLink(rawHref);
    if (!canonicalLink || seenLinks.has(canonicalLink)) return;

    const title =
      $el.find(".nombre-serie, p.nombre-serie, h3, h2").first().text().replace(/\s+/g, " ").trim() ||
      $el.text().replace(/\s+/g, " ").trim();
    if (!title) return;

    seenLinks.add(canonicalLink);

    const $img = $el.find("img").first();
    const image = normalizeLacartoonsImageUrl($img.attr("data-src") || $img.attr("src"));
    const serieId = canonicalLink.replace(/^\/serie\/lc--/i, "");

    movies.push({
      link: canonicalLink,
      title,
      image,
      rating: "",
      year: "",
      type: "serie",
      provider: LACARTOONS_PROVIDER_ID,
      context: {
        provider: LACARTOONS_PROVIDER_ID,
        serieId,
        upstreamUrl: `${LACARTOONS_BASE_URL}/serie/${serieId}`,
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

  constructor(deps?: LacartoonsGetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    search?: string,
    _slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = Math.max(1, pageNumber ?? 1);
    const path = resolveLacartoonsListPath({ search, page });

    try {
      const html = await lacartoonsFetch(path, { fetchFn: this.fetchFn });
      return parseLacartoonsCatalog(html, page);
    } catch (err) {
      console.warn(`[LACartoons] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
