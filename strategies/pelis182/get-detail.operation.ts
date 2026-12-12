import * as cheerio from "cheerio";
import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import { PELIS182_BASE_URL, pelis182Fetch } from "./client";
import type { Pelis182EpisodeTarget, Pelis182PlayerTargets } from "./types";

const MAX_TAGS = 4;

interface JsonLdMeta {
  title?: string;
  description?: string;
  posterImage?: string;
  backdropImage?: string;
  isSeries: boolean;
}

export function toPelis182UpstreamPath(link: string): {
  upstreamPath: string;
  slug: string;
  hintIsSeries: boolean;
} {
  let pathname = link.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      pathname = pathname.replace(/^https?:\/\/[^/]+/i, "");
    }
  }

  pathname = pathname.split("#")[0].split("?")[0].replace(/^\/+|\/+$/g, "");

  let hintIsSeries = false;
  let slug = pathname;
  if (/^serie\//i.test(pathname)) {
    hintIsSeries = true;
    slug = pathname.replace(/^serie\//i, "");
  } else if (/^pelicula\//i.test(pathname)) {
    slug = pathname.replace(/^pelicula\//i, "");
  }

  slug = slug.replace(/^\/+|\/+$/g, "");
  return {
    upstreamPath: `/${slug}/`,
    slug,
    hintIsSeries,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectJsonLdImageUrls(rawImage: unknown): string[] {
  const urls: string[] = [];
  const pushIfString = (val: unknown) => {
    if (typeof val === "string" && val.trim()) {
      urls.push(val.trim());
    } else if (isRecord(val) && typeof val.url === "string" && val.url.trim()) {
      urls.push(val.url.trim());
    }
  };
  if (Array.isArray(rawImage)) {
    for (const item of rawImage) pushIfString(item);
  } else {
    pushIfString(rawImage);
  }
  return urls;
}

function parseJsonLd($: cheerio.CheerioAPI): JsonLdMeta {
  const meta: JsonLdMeta = { isSeries: false };

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const nodes: unknown[] = [];
    if (isRecord(parsed) && Array.isArray(parsed["@graph"])) {
      nodes.push(...parsed["@graph"]);
    } else if (Array.isArray(parsed)) {
      nodes.push(...parsed);
    } else {
      nodes.push(parsed);
    }

    for (const node of nodes) {
      if (!isRecord(node)) continue;
      const typeVal = typeof node["@type"] === "string" ? node["@type"] : "";
      if (typeVal !== "Movie" && typeVal !== "TVSeason" && typeVal !== "TVSeries") {
        continue;
      }

      if (typeVal === "TVSeason" || typeVal === "TVSeries") {
        meta.isSeries = true;
      }
      if (!meta.title && typeof node.name === "string" && node.name.trim()) {
        meta.title = node.name.trim();
      }
      if (
        !meta.description &&
        typeof node.description === "string" &&
        node.description.trim()
      ) {
        meta.description = node.description.trim();
      }
      if (!meta.posterImage || !meta.backdropImage) {
        const imageUrls = collectJsonLdImageUrls(node.image);
        for (const imgUrl of imageUrls) {
          if (!meta.backdropImage && /\/t\/p\/(?:w1280|original)\//i.test(imgUrl)) {
            meta.backdropImage = imgUrl;
          } else if (!meta.posterImage && /\/t\/p\/w(?:185|342|500|780)\//i.test(imgUrl)) {
            meta.posterImage = upgradeToPosterImage(imgUrl);
          }
        }
      }
    }
  });

  return meta;
}

function extractIframeSrc(rawIframeHtml: string): string | null {
  const match = rawIframeHtml.match(/src=["'](https?:\/\/[^"']+)["']/i);
  if (!match) return null;
  return match[1].trim();
}

function defaultSeasonFromSlug(slug: string): number {
  const match = slug.match(/-temporada-(\d+)/i);
  if (!match) return 1;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function parsePlayerTargetsFromDom(
  $: cheerio.CheerioAPI,
  slug: string,
): Pelis182PlayerTargets {
  const episodes: Pelis182EpisodeTarget[] = [];
  const fallbackSeason = defaultSeasonFromSlug(slug);

  $(".episode-row button.server-button[data-iframe]").each((index, el) => {
    const $btn = $(el);
    if (($btn.attr("data-pending") ?? "").trim().toLowerCase() === "true") {
      return;
    }

    const playerUrl = extractIframeSrc($btn.attr("data-iframe") ?? "");
    if (!playerUrl) return;

    const label =
      ($btn.attr("data-episode-label") ?? "").trim() ||
      $btn.find(".p182-episode-label").first().text().trim() ||
      $btn.text().trim();

    const coordMatch = label.match(/T(\d+)\s*[xX]\s*(\d+)/i);
    const season = coordMatch ? Number.parseInt(coordMatch[1], 10) : fallbackSeason;
    const episode = coordMatch ? Number.parseInt(coordMatch[2], 10) : index + 1;

    episodes.push({
      season,
      episode,
      label: label || `T${season}X${episode}`,
      playerUrl,
    });
  });

  const moviePlayerUrls: string[] = [];
  const addPlayerUrl = (url?: string | null) => {
    const trimmed = url?.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) return;
    if (!moviePlayerUrls.includes(trimmed)) {
      moviePlayerUrls.push(trimmed);
    }
  };

  if (episodes.length === 0) {
    $(".theater__screen iframe[src], iframe[src*='paulinito.com']").each((_, el) => {
      addPlayerUrl($(el).attr("src"));
    });
    $(".server-row:not(.episode-row) button.server-button[data-iframe]").each((_, el) => {
      addPlayerUrl(extractIframeSrc($(el).attr("data-iframe") ?? ""));
    });
  }

  return { episodes, moviePlayerUrls };
}

export function parsePelis182PlayerTargets(
  html: string,
  slug: string,
): Pelis182PlayerTargets {
  const $ = cheerio.load(html);
  return parsePlayerTargetsFromDom($, slug);
}

function normalizeImageUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("data:")) return undefined;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${PELIS182_BASE_URL}${trimmed}`;
  return trimmed;
}

function upgradeToOriginalImage(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/t\/p\/w\d+\//, "/t/p/original/");
}

function upgradeToPosterImage(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/t\/p\/w\d+\//, "/t/p/w500/");
}

function extractMainDomPoster(
  $: cheerio.CheerioAPI,
  rawTitle: string,
): string | undefined {
  const normalizedTitle = rawTitle.trim().toLowerCase();
  let matchedByTitle: string | undefined;
  let fallbackW500: string | undefined;

  $("img").each((_, el) => {
    const $img = $(el);
    if ($img.closest("article.p182-card, .related").length > 0) return;

    const src = normalizeImageUrl($img.attr("src") ?? $img.attr("data-src"));
    if (!src || !src.includes("image.tmdb.org/t/p/")) return;
    if (/\/t\/p\/w1280\//i.test(src)) return;

    const alt = ($img.attr("alt") ?? "").trim().toLowerCase();
    if (!matchedByTitle && normalizedTitle && alt.includes(normalizedTitle)) {
      matchedByTitle = upgradeToPosterImage(src);
      return;
    }

    if (!fallbackW500 && /\/t\/p\/w500\//i.test(src)) {
      fallbackW500 = src;
    }
  });

  return matchedByTitle ?? fallbackW500;
}

function buildSeasonsFromTargets(
  targets: Pelis182EpisodeTarget[],
  slug: string,
  posterImage: string,
): Season[] {
  const bySeason = new Map<number, Episode[]>();

  for (const target of targets) {
    const list = bySeason.get(target.season) ?? [];
    list.push({
      link: `/serie/${slug}#s${target.season}-e${target.episode}`,
      title: `Episodio ${target.episode}`,
      numberEpisode: String(target.episode),
      image: posterImage,
      caption: target.label,
      context: {
        provider: "pelis182",
        slug,
        playerUrl: target.playerUrl,
        season: target.season,
        episode: target.episode,
      },
    });
    bySeason.set(target.season, list);
  }

  return [...bySeason.entries()]
    .sort(([a], [b]) => a - b)
    .map(([seasonNum, episodes]) => ({
      season: String(seasonNum),
      episodes,
    }));
}

export function parsePelis182Detail(
  html: string,
  link: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const { slug, hintIsSeries } = toPelis182UpstreamPath(link);
  const ld = parseJsonLd($);

  const rawTitle =
    $("h1.watch-title").first().text().trim() ||
    $("h1").first().text().trim() ||
    ld.title ||
    ($('meta[property="og:title"]').attr("content") ?? "")
      .replace(/\s*[-–|]\s*Pelis182.*$/i, "")
      .trim();

  if (!rawTitle || rawTitle.toLowerCase() === "pelis182") {
    return undefined;
  }

  const posterSrc =
    normalizeImageUrl(ld.posterImage) ??
    extractMainDomPoster($, rawTitle) ??
    normalizeImageUrl($('meta[property="og:image"]').attr("content")) ??
    "";

  const backdropRaw =
    normalizeImageUrl(ld.backdropImage) ??
    normalizeImageUrl($('img[src*="image.tmdb.org/t/p/w1280/"]').first().attr("src")) ??
    normalizeImageUrl($('meta[property="og:image"]').attr("content")) ??
    posterSrc;
  const backgroundImage = upgradeToOriginalImage(backdropRaw) ?? "";

  let year: string | undefined;
  let duration: string | undefined;
  $(".watch-meta span").each((_, el) => {
    const text = $(el).text().trim();
    if (!year && /^(19|20)\d{2}$/.test(text)) {
      year = text;
    } else if (!duration && /\b\d+\s*min\b/i.test(text)) {
      duration = text;
    }
  });

  const ratingMatch = $(".watch-rating").first().text().replace(",", ".").match(/\d+(?:\.\d+)?/);
  const rating = ratingMatch ? ratingMatch[0] : undefined;

  const caption =
    $(".p182ms-text").first().text().trim() ||
    ld.description ||
    $('meta[name="description"]').attr("content")?.trim() ||
    "";

  const tags: string[] = [];
  const seenTags = new Set<string>();
  $("nav.watch-genres a, nav.watch-genres span").each((_, el) => {
    if (tags.length >= MAX_TAGS) return;
    const tag = $(el).text().trim();
    const key = tag.toLowerCase();
    if (!tag || seenTags.has(key)) return;
    seenTags.add(key);
    tags.push(tag);
  });

  const targets = parsePlayerTargetsFromDom($, slug);
  const mediaType =
    targets.episodes.length > 0 || hintIsSeries || ld.isSeries ? "serie" : "movie";

  const episodes =
    targets.episodes.length > 0
      ? buildSeasonsFromTargets(targets.episodes, slug, posterSrc)
      : undefined;

  const primaryPlayerUrl = targets.moviePlayerUrls[0];

  return {
    title: rawTitle,
    image: posterSrc,
    backgroundImage,
    year,
    duration,
    rating,
    caption,
    tags,
    type: mediaType,
    provider: "pelis182",
    movieUrl: undefined,
    ...(episodes && episodes.length > 0 ? { episodes } : {}),
    context: {
      provider: "pelis182",
      slug,
      ...(primaryPlayerUrl ? { playerUrl: primaryPlayerUrl } : {}),
      ...(targets.moviePlayerUrls.length > 0
        ? { playerUrls: targets.moviePlayerUrls }
        : {}),
      mediaType,
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(fetchFn?: typeof fetch) {
    this.fetchFn = fetchFn;
  }

  async operation(
    link: string,
  ): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const { upstreamPath } = toPelis182UpstreamPath(link);
    try {
      const html = await pelis182Fetch(upstreamPath, { fetchFn: this.fetchFn });
      return parsePelis182Detail(html, link);
    } catch (err) {
      console.warn(`[Pelis182 GetDetail] Failed for ${upstreamPath}:`, err);
      return undefined;
    }
  }
}
