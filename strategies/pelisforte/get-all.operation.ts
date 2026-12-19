import * as cheerio from "cheerio";
import type { MediaItem, MediaType, Movies, StrategyGetAllMovies } from "@/types/movie";
import { pelisforteFetch } from "./client";
import { PELISFORTE_BASE_URL, PELISFORTE_PROVIDER_ID } from "./types";

const PF_LINK_PREFIX = "pf--";
const THUMB_SIZE_SUFFIX_RE = /-\d+x\d+(?=\.(?:jpe?g|png|webp)$)/i;

export interface PelisforteGetAllDeps {
  fetchFn?: typeof fetch;
}

export function resolvePelisforteListPath(params: {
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
  if (!normalizedSlug || normalizedSlug === "peliculas" || normalizedSlug === "movies" || normalizedSlug === "estrenos") {
    return page > 1 ? `/todas-las-peliculas/page/${page}` : "/todas-las-peliculas";
  }

  if (normalizedSlug === "series") {
    return page > 1 ? `/series/page/${page}` : "/series";
  }

  const genreSlug = normalizedSlug.replace(/^(?:genero|generos|genre)\//, "");
  return page > 1
    ? `/generos/${encodeURIComponent(genreSlug)}/page/${page}`
    : `/generos/${encodeURIComponent(genreSlug)}`;
}

export function buildPelisforteCanonicalLink(rawHref: string): {
  link: string;
  type: MediaType;
} | null {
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
  const movieMatch = clean.match(/^\/pelicula\/([^/]+)$/i);
  if (movieMatch) {
    const slug = movieMatch[1].replace(/^pf--/i, "");
    return { link: `/pelicula/${PF_LINK_PREFIX}${slug}`, type: "movie" };
  }

  const serieMatch = clean.match(/^\/serie\/([^/]+)$/i);
  if (serieMatch) {
    const slug = serieMatch[1].replace(/^pf--/i, "");
    return { link: `/serie/${PF_LINK_PREFIX}${slug}`, type: "serie" };
  }

  return null;
}

export function upgradePelisforteImageUrl(rawUrl?: string, srcset?: string): string {
  let best = rawUrl?.trim() ?? "";
  if (srcset) {
    let maxWidth = 0;
    for (const part of srcset.split(",")) {
      const tokens = part.trim().split(/\s+/);
      const url = tokens[0];
      const width = Number.parseInt(tokens[1] ?? "0", 10);
      if (url && width >= maxWidth) {
        maxWidth = width;
        best = url;
      }
    }
  }

  if (!best) return "";
  if (best.startsWith("//")) best = `https:${best}`;
  if (best.startsWith("/")) best = `${PELISFORTE_BASE_URL}${best}`;
  return best.replace(THUMB_SIZE_SUFFIX_RE, "");
}

function extractLastPageNumber($: cheerio.CheerioAPI, currentPage: number): number {
  let maxPage = currentPage;
  $(".wp-pagenavi a, .navigation a, .pagination a, .nav-links a").each((_, el) => {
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

export function parsePelisforteCatalog(html: string, currentPage = 1): Movies {
  const $ = cheerio.load(html);
  const movies: MediaItem[] = [];
  const seenLinks = new Set<string>();

  $("article.post, ul.post-lst li article").each((_, el) => {
    const $el = $(el);
    const rawHref = $el.find("a.lnk-blk, a[href*='/pelicula/'], a[href*='/serie/']").first().attr("href") ?? "";
    const canonical = buildPelisforteCanonicalLink(rawHref);
    if (!canonical || seenLinks.has(canonical.link)) return;
    seenLinks.add(canonical.link);

    const title = $el.find(".entry-title, h2, h3").first().text().trim();
    if (!title) return;

    const $img = $el.find("img").first();
    const image = upgradePelisforteImageUrl(
      $img.attr("data-src") || $img.attr("src"),
      $img.attr("srcset"),
    );

    const rawVote = $el.find(".vote, .rating").first().text().replace(/tmdb/i, "").trim();
    const ratingMatch = rawVote.match(/\d+(?:\.\d+)?/);
    const rating = ratingMatch ? ratingMatch[0] : "";

    const rawYear =
      $el.find(".year, .date").first().text().trim() ||
      rawHref.match(/-((?:19|20)\d{2})(?:-|$)/)?.[1] ||
      "";

    movies.push({
      link: canonical.link,
      title,
      image,
      rating,
      year: rawYear,
      type: canonical.type,
      provider: PELISFORTE_PROVIDER_ID,
      context: {
        provider: PELISFORTE_PROVIDER_ID,
        upstreamUrl: rawHref.startsWith("http")
          ? rawHref
          : `${PELISFORTE_BASE_URL}${rawHref.startsWith("/") ? "" : "/"}${rawHref}`,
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

  constructor(deps?: PelisforteGetAllDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(
    search?: string,
    slug?: string,
    pageNumber?: number,
  ): Promise<Movies | undefined> {
    const page = Math.max(1, pageNumber ?? 1);
    const path = resolvePelisforteListPath({ search, slug, page });

    try {
      const html = await pelisforteFetch(path, { fetchFn: this.fetchFn });
      return parsePelisforteCatalog(html, page);
    } catch (err) {
      console.warn(`[PelisForte] GetAll failed for ${path}:`, err);
      return undefined;
    }
  }
}
