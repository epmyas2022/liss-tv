import * as cheerio from "cheerio";
import type { MediaItem, Movies, StrategyGetAllMovies } from "@/types/movie";
import { latanimeFetch } from "./client";
import { LATANIME_BASE_URL, LATANIME_PROVIDER_ID } from "./types";

const LA_LINK_PREFIX = "la--";
const LATINO_LABEL_PATTERN = /latino/i;

export interface LatanimeGetAllDeps {
  fetchFn?: typeof fetch;
}

export function normalizeLatanimeImageUrl(rawUrl?: string): string {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${LATANIME_BASE_URL}${trimmed}`;
  return trimmed;
}

export function resolveLatanimeListPath(params: {
  search?: string;
  page?: number;
}): string {
  const page = Math.max(1, params.page ?? 1);
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    return `/buscar?q=${encodeURIComponent(trimmedSearch)}`;
  }
  return page > 1
    ? `/animes?categoria=latino&p=${page}`
    : "/animes?categoria=latino";
}

export function buildLatanimeCanonicalLink(rawHref: string): string | null {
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
  const match = clean.match(/^\/(?:anime|serie)\/(?:la--)?([a-z0-9][a-z0-9-]*)$/i);
  if (!match) return null;

  return `/serie/${LA_LINK_PREFIX}${match[1]}`;
}

function extractLastPageNumber($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".pagination a").each((_, el) => {
    const text = $(el).text().trim();
    if (/^\d+$/.test(text)) {
      maxPage = Math.max(maxPage, Number.parseInt(text, 10));
    }
    const pageMatch = ($(el).attr("href") ?? "").match(/[?&]p=(\d+)/i);
    if (pageMatch) {
      maxPage = Math.max(maxPage, Number.parseInt(pageMatch[1], 10));
    }
  });
  return maxPage;
}

export function parseLatanimeCatalog(
  html: string,
  currentPage = 1,
  onlyLatino = false,
): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("a[href*='/anime/']").each((_, el) => {
    const $el = $(el);
    const $details = $el.find(".seriedetails");
    if ($details.length === 0) return;

    const languageLabel = $details.find(".opacity-75").first().text().trim();
    if (onlyLatino && !LATINO_LABEL_PATTERN.test(languageLabel)) return;

    const canonicalLink = buildLatanimeCanonicalLink($el.attr("href") ?? "");
    if (!canonicalLink || seenLinks.has(canonicalLink)) return;

    const title = $details.find("h2, h3").first().text().replace(/\s+/g, " ").trim();
    if (!title) return;
    seenLinks.add(canonicalLink);

    const $img = $el.find("img").first();
    const slug = canonicalLink.replace(/^\/serie\/la--/i, "");

    movies.push({
      link: canonicalLink,
      title,
      image: normalizeLatanimeImageUrl($img.attr("data-src") || $img.attr("src")),
      rating: $details.find(".bi-star-fill").parent().text().trim().match(/\d+(?:\.\d+)?/)?.[0] ?? "",
      year: $details.text().match(/\b(?:19|20)\d{2}\b/)?.[0] ?? "",
      type: "serie",
      provider: LATANIME_PROVIDER_ID,
      context: {
        provider: LATANIME_PROVIDER_ID,
        slug,
        upstreamUrl: `${LATANIME_BASE_URL}/anime/${slug}`,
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

  constructor(deps?: LatanimeGetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    search?: string,
    _slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = Math.max(1, pageNumber ?? 1);
    const path = resolveLatanimeListPath({ search, page });
    const isSearch = Boolean(search?.trim());

    try {
      const html = await latanimeFetch(path, { fetchFn: this.fetchFn });
      return parseLatanimeCatalog(html, page, isSearch);
    } catch (err) {
      console.warn(`[Latanime] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
