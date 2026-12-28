import * as cheerio from "cheerio";
import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import { peliplayhdFetch } from "./client";
import {
  PELIPLAYHD_BASE_URL,
  PELIPLAYHD_LINK_PREFIX,
  PELIPLAYHD_MAX_TAGS,
  PELIPLAYHD_PROVIDER_ID,
} from "./types";

export interface PeliplayhdGetDetailDeps {
  fetchFn?: typeof fetch;
}

export function extractPeliplayhdRoute(link: string): {
  isSeries: boolean;
  slug: string;
} {
  const clean = link
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/+/, "")
    .split(/[?#]/)[0] ?? "";
  const isSeries = /^series?\//i.test(clean);
  const slug = clean
    .replace(/^(?:peliculas?|series?|capitulos?)\//i, "")
    .replace(new RegExp(`^${PELIPLAYHD_LINK_PREFIX}`, "i"), "")
    .replace(/\/+$/, "");
  return { isSeries, slug };
}

export function toPeliplayhdUpstreamPath(link: string): string {
  const { isSeries, slug } = extractPeliplayhdRoute(link);
  return `/${isSeries ? "series" : "peliculas"}/${encodeURIComponent(slug)}/`;
}

function normalizeImageUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  return `${PELIPLAYHD_BASE_URL}${trimmed.startsWith("/") ? trimmed : `/${trimmed}`}`;
}

function extractEpisodeCoordsFromHref(
  href: string,
  fallbackSeason: number,
  fallbackEpisode: number,
): { season: number; episode: number; episodeSlug: string } {
  const slug = href.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/?capitulos\//i, "").replace(/\/+$/, "");
  const match = slug.match(/temporada-(\d+)-capitulo-(\d+)/i) || slug.match(/(\d+)x(\d+)/i);
  if (match) {
    return {
      season: Number.parseInt(match[1], 10),
      episode: Number.parseInt(match[2], 10),
      episodeSlug: slug,
    };
  }
  return { season: fallbackSeason, episode: fallbackEpisode, episodeSlug: slug };
}

export function parsePeliplayhdEpisodesFragment(
  html: string,
  seriesSlug: string,
  defaultSeason = 1,
  defaultImage = "",
): Episode[] {
  const $ = cheerio.load(html);
  const episodes: Episode[] = [];
  const seen = new Set<string>();

  $('a[href*="/capitulos/"]').each((idx, el) => {
    const anchor = $(el);
    const href = anchor.attr("href")?.trim();
    if (!href) return;

    const coords = extractEpisodeCoordsFromHref(href, defaultSeason, idx + 1);
    const key = `${coords.season}x${coords.episode}`;
    if (seen.has(key)) return;
    seen.add(key);

    const container = anchor.closest("li, article");
    const rawTitle =
      container.find(".entry-title").first().text().trim() ||
      anchor.text().replace(/\s+/g, " ").trim() ||
      `Episodio ${coords.episode}`;
    const img = normalizeImageUrl(container.find("img").first().attr("src")) || defaultImage;

    episodes.push({
      title: rawTitle,
      link: `serie/${PELIPLAYHD_LINK_PREFIX}${seriesSlug}#s${coords.season}-e${coords.episode}`,
      image: img,
      numberEpisode: `${coords.season}x${String(coords.episode).padStart(2, "0")}`,
      caption: "",
      context: {
        provider: PELIPLAYHD_PROVIDER_ID,
        slug: seriesSlug,
        episodeSlug: coords.episodeSlug,
        episodeUrl: href.startsWith("http") ? href : `${PELIPLAYHD_BASE_URL}${href}`,
        season: coords.season,
        episode: coords.episode,
      },
    });
  });

  episodes.sort((a, b) => {
    const ea = Number(a.context?.episode ?? 0);
    const eb = Number(b.context?.episode ?? 0);
    return ea - eb;
  });

  return episodes;
}

export function extractSeasonButtons(html: string): { postId: string; season: number }[] {
  const $ = cheerio.load(html);
  const results: { postId: string; season: number }[] = [];
  const seen = new Set<number>();

  $("a[data-post][data-season]").each((_, el) => {
    const postId = $(el).attr("data-post")?.trim() ?? "";
    const seasonRaw = $(el).attr("data-season")?.trim() ?? "";
    const season = Number.parseInt(seasonRaw, 10);
    if (!postId || !Number.isFinite(season) || season <= 0 || seen.has(season)) return;
    seen.add(season);
    results.push({ postId, season });
  });

  results.sort((a, b) => a.season - b.season);
  return results;
}

export function parsePeliplayhdDetailHtml(
  html: string,
  originalLink: string,
): Omit<StoredMovie, "link" | "updatedAt"> {
  const $ = cheerio.load(html);
  const { isSeries, slug } = extractPeliplayhdRoute(originalLink);

  const title = $("h1").first().text().trim() || slug;
  const caption =
    $(".description").first().text().replace(/\s+/g, " ").trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";
  const image = normalizeImageUrl(
    $('meta[property="og:image"]').attr("content") ||
      $(".post-thumbnail img").first().attr("src"),
  );
  const yearMatch =
    $(".year").first().text().match(/\b(19|20)\d{2}\b/) ||
    $("body").text().match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : "";

  const tags: string[] = [];
  $(".genres a, a[href*='/category/']").each((_, el) => {
    const label = $(el).text().trim();
    if (label && !tags.includes(label) && tags.length < PELIPLAYHD_MAX_TAGS) {
      tags.push(label);
    }
  });

  let episodes: Season[] = [];
  if (isSeries) {
    const parsed = parsePeliplayhdEpisodesFragment(html, slug, 1, image);
    const bySeason = new Map<number, Episode[]>();
    for (const ep of parsed) {
      const s = Number(ep.context?.season ?? 1);
      const bucket = bySeason.get(s) ?? [];
      bucket.push(ep);
      bySeason.set(s, bucket);
    }
    episodes = Array.from(bySeason.entries())
      .sort(([a], [b]) => a - b)
      .map(([seasonNum, list]) => ({
        season: `Temporada ${seasonNum}`,
        episodes: list,
      }));
  }

  return {
    title,
    caption,
    image,
    backgroundImage: image,
    year,
    tags,
    episodes,
    type: isSeries ? "serie" : "movie",
    provider: PELIPLAYHD_PROVIDER_ID,
    context: {
      provider: PELIPLAYHD_PROVIDER_ID,
      slug,
      upstreamType: isSeries ? "series" : "peliculas",
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn: typeof fetch;

  constructor(deps: PeliplayhdGetDetailDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const { isSeries, slug } = extractPeliplayhdRoute(link);
    const html = await peliplayhdFetch(toPeliplayhdUpstreamPath(link), {
      fetchFn: this.fetchFn,
    });
    const detail = parsePeliplayhdDetailHtml(html, link);

    if (isSeries) {
      const seasonButtons = extractSeasonButtons(html);
      if (seasonButtons.length > 0) {
        const fetchedSeasons = await Promise.all(
          seasonButtons.map(async ({ postId, season }): Promise<Season | null> => {
            try {
              const fragment = await peliplayhdFetch("/wp-admin/admin-ajax.php", {
                method: "POST",
                body: `action=action_select_season&season=${season}&post=${encodeURIComponent(postId)}`,
                headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
                referer: `${PELIPLAYHD_BASE_URL}/series/${encodeURIComponent(slug)}/`,
                fetchFn: this.fetchFn,
              });
              const list = parsePeliplayhdEpisodesFragment(
                fragment,
                slug,
                season,
                detail.image ?? "",
              );
              return list.length > 0
                ? { season: `Temporada ${season}`, episodes: list }
                : null;
            } catch {
              return null;
            }
          }),
        );
        const valid = fetchedSeasons.filter((s): s is Season => s !== null);
        if (valid.length > 0) {
          detail.episodes = valid;
        }
      }
    }

    return detail;
  }
}
