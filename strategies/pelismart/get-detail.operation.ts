import * as cheerio from "cheerio";
import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import { pelismartFetch } from "./client";

const MAX_TAGS = 4;

function isValidImageUrl(url?: string): boolean {
  if (!url) return false;
  const normalized = url.trim().toLowerCase();
  if (
    !normalized ||
    normalized.endsWith(".svg") ||
    normalized.includes("logo") ||
    normalized.includes("icon")
  ) {
    return false;
  }
  return true;
}

function normalizeImageUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  return trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
}

function upgradeTmdbToOriginal(url: string): string {
  if (!url) return "";
  return url.includes("image.tmdb.org")
    ? url.replace(/\/t\/p\/w\d+\//, "/t/p/original/")
    : url;
}

const SITE_BRAND_TITLE_RE = /^pelismart(?:\s*[-|:]|$)/i;

function extractTitle($: cheerio.CheerioAPI): string {
  const detailHeading = $(".details__title h1").first().text().trim();
  if (detailHeading) return detailHeading.replace(/\s*\(\d{4}\)$/, "").trim();

  let fallbackHeading = "";
  $("h1").each((_, el) => {
    if (fallbackHeading) return;
    const candidate = $(el).text().trim();
    if (candidate && !SITE_BRAND_TITLE_RE.test(candidate)) {
      fallbackHeading = candidate;
    }
  });
  if (fallbackHeading) return fallbackHeading.replace(/\s*\(\d{4}\)$/, "").trim();

  const ogTitle = ($("meta[property='og:title']").attr("content") || "").trim();
  if (SITE_BRAND_TITLE_RE.test(ogTitle)) return "";
  return ogTitle
    .replace(/^Ver\s+/i, "")
    .replace(/\s*\(\d{4}\).*$/i, "")
    .replace(/\s*[-|:]\s*pelismart.*$/i, "")
    .trim();
}

function extractImages($: cheerio.CheerioAPI): { image: string; backgroundImage: string } {
  const rawPoster =
    $(".details__cover img").first().attr("src") ||
    $(".details__cover img").first().attr("data-src") ||
    "";
  let poster = isValidImageUrl(rawPoster) ? normalizeImageUrl(rawPoster) : "";

  if (!poster) {
    const ogImage = $("meta[property='og:image']").attr("content") || "";
    if (isValidImageUrl(ogImage)) {
      poster = normalizeImageUrl(ogImage);
    }
  }

  const rawBackdrop =
    $(".backdrop img").first().attr("src") ||
    $(".backdrop img").first().attr("data-src") ||
    "";
  let backgroundImage = isValidImageUrl(rawBackdrop)
    ? upgradeTmdbToOriginal(normalizeImageUrl(rawBackdrop))
    : "";

  if (!backgroundImage && poster) {
    backgroundImage = upgradeTmdbToOriginal(poster);
  }

  const image = poster || backgroundImage;
  return { image, backgroundImage: backgroundImage || image };
}

function extractMovieVidurl($: cheerio.CheerioAPI): string | undefined {
  const buttonUrl = $("button.server-btn[data-url*='/vidurl/']").first().attr("data-url")?.trim();
  if (buttonUrl) return buttonUrl;

  const iframeUrl = $(".player-frame iframe[src*='/vidurl/'], iframe[src*='/vidurl/']")
    .first()
    .attr("src")
    ?.trim();
  return iframeUrl || undefined;
}

function extractSeasons(
  $: cheerio.CheerioAPI,
  cleanSlug: string,
  posterImage: string,
  isAnime: boolean,
): Season[] {
  const seasons: Season[] = [];

  $(".episodios-todos").each((idx, seasonEl) => {
    const $season = $(seasonEl);
    const idMatch = ($season.attr("id") || "").match(/season-(\d+)/i);
    const firstLinkSeason = $season.find("a.episode-link").first().attr("data-season");
    const seasonNum = idMatch?.[1] || firstLinkSeason || String(idx + 1);
    const episodes: Episode[] = [];

    $season.find("li").each((_, liEl) => {
      const $li = $(liEl);
      const $link = $li.find("a.episode-link, a[href*='#s']").first();
      if ($link.length === 0) return;

      const href = $link.attr("href") || "";
      const epNum =
        $link.attr("data-episode") ||
        href.match(/-e(\d+)/i)?.[1] ||
        "1";
      const epSeason = $link.attr("data-season") || seasonNum;
      const ariaTitle = ($link.attr("aria-label") || "")
        .replace(/\s*-\s*Temporada\s*\d+$/i, "")
        .trim();
      const epTitle =
        $li.find(".epi_desc div").first().text().trim() ||
        ariaTitle ||
        `Episodio ${epNum}`;

      episodes.push({
        numberEpisode: epNum,
        title: epTitle,
        image: posterImage,
        caption: "",
        link: `/serie/${cleanSlug}#s${epSeason}-e${epNum}`,
        context: {
          season: parseInt(epSeason, 10),
          episode: parseInt(epNum, 10),
          slug: cleanSlug,
          provider: "pelismart",
          ...(isAnime ? { upstreamType: "anime" } : {}),
        },
      });
    });

    if (episodes.length > 0) {
      seasons.push({ season: seasonNum, episodes });
    }
  });

  return seasons;
}

function normalizeLinkPath(link: string): string {
  let pathname = link;
  if (link.startsWith("http")) {
    try {
      pathname = new URL(link).pathname;
    } catch {
      pathname = link.replace(/^https?:\/\/[^/]+/i, "");
    }
  }
  const stripped = pathname.replace(/[?#].*$/, "");
  return stripped.startsWith("/") ? stripped : `/${stripped}`;
}

export function parsePelismartDetail(
  html: string,
  link: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const title = extractTitle($);
  if (!title || SITE_BRAND_TITLE_RE.test(title)) {
    return undefined;
  }

  const { image, backgroundImage } = extractImages($);
  const year =
    $("ul.details__list a[href*='/year/']").first().text().replace(/[^0-9]/g, "").trim() ||
    $(".details__title small").first().text().replace(/[^0-9]/g, "").trim() ||
    "";
  const rating = $(".rating-badge").first().text().replace(/[^0-9.]/g, "").trim();
  const caption =
    $(".details__text-content").first().text().trim() ||
    $("meta[name='description']").attr("content")?.trim() ||
    "";

  const tags: string[] = [];
  $("ul.details__list a[href*='/generos/']").each((_, el) => {
    const genre = $(el).text().trim();
    if (genre && !tags.includes(genre)) {
      tags.push(genre);
    }
  });

  const cleanLink = normalizeLinkPath(link);
  const dataType = $("#item-context").attr("data-type")?.toLowerCase();
  const isAnime = dataType === "anime" || cleanLink.includes("/anime/");
  const isSerie =
    isAnime ||
    dataType === "serie" ||
    cleanLink.includes("/serie/") ||
    $(".episodios-todos").length > 0;

  const cleanSlug =
    $("#item-context").attr("data-slug")?.trim() ||
    cleanLink
      .replace(/^\/?(?:pelicula|serie|anime)\//i, "")
      .replace(/#.*$/, "")
      .replace(/\/+$/, "");

  const vidurl = isSerie ? undefined : extractMovieVidurl($);
  const episodes = isSerie ? extractSeasons($, cleanSlug, image, isAnime) : [];

  return {
    title,
    image,
    backgroundImage,
    year,
    rating,
    caption: caption || undefined,
    tags: tags.length > 0 ? tags.slice(0, MAX_TAGS) : undefined,
    type: isSerie ? "serie" : "movie",
    provider: "pelismart",
    movieUrl: undefined,
    episodes: episodes.length > 0 ? episodes : undefined,
    context: {
      provider: "pelismart",
      slug: cleanSlug,
      ...(vidurl ? { vidurl } : {}),
      ...(isAnime ? { upstreamType: "anime" } : {}),
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn: typeof fetch;

  constructor(fetchFn: typeof fetch = fetch) {
    this.fetchFn = fetchFn;
  }

  async operation(
    link: string,
  ): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const cleanLink = normalizeLinkPath(link);

    try {
      const res = await pelismartFetch(cleanLink, {}, this.fetchFn);
      const html = await res.text();
      const parsed = parsePelismartDetail(html, cleanLink);
      if (parsed) return parsed;
    } catch {
      // Fall through to anime fallback when link targets /serie/
    }

    if (!cleanLink.startsWith("/serie/")) {
      return undefined;
    }

    const animeFallbackLink = cleanLink.replace(/^\/serie\//, "/anime/");
    try {
      const fallbackRes = await pelismartFetch(animeFallbackLink, {}, this.fetchFn);
      const fallbackHtml = await fallbackRes.text();
      return parsePelismartDetail(fallbackHtml, animeFallbackLink);
    } catch (fallbackErr) {
      console.warn(`[Pelismart] GetDetail fallback failed for ${animeFallbackLink}:`, fallbackErr);
      return undefined;
    }
  }
}
