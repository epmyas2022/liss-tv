import * as cheerio from "cheerio";
import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { PelisforteError, pelisforteFetch } from "./client";
import { upgradePelisforteImageUrl } from "./get-all.operation";
import {
  PELISFORTE_BASE_URL,
  PELISFORTE_PROVIDER_ID,
  type PelisforteSeasonAjaxTarget,
} from "./types";

const AJAX_ENDPOINT = "/wp-admin/admin-ajax.php";
const AJAX_SEASON_ACTION = "action_select_season";

export interface PelisforteGetDetailDeps {
  fetchFn?: typeof fetch;
}

export function toPelisforteUpstreamUrl(link: string): string {
  const withoutHash = link.split("#")[0]?.trim() ?? "";
  if (withoutHash.startsWith("http://") || withoutHash.startsWith("https://")) {
    return withoutHash;
  }

  const clean = withoutHash
    .replace(/^\/+/, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");

  const movieMatch = clean.match(/^pelicula\/(?:pf--)?(.+)$/i);
  if (movieMatch) {
    return `${PELISFORTE_BASE_URL}/pelicula/${movieMatch[1]}`;
  }

  const serieMatch = clean.match(/^serie\/(?:pf--)?(.+)$/i);
  if (serieMatch) {
    return `${PELISFORTE_BASE_URL}/serie/${serieMatch[1]}`;
  }

  const epMatch = clean.match(/^episodio\/(?:pf--)?(.+)$/i);
  if (epMatch) {
    return `${PELISFORTE_BASE_URL}/episodio/${epMatch[1]}`;
  }

  return `${PELISFORTE_BASE_URL}/${clean}`;
}

function extractCleanSerieSlug(upstreamUrl: string): string {
  try {
    const pathname = new URL(upstreamUrl).pathname.replace(/\/+$/, "");
    return pathname.replace(/^\/(?:serie|pelicula)\//i, "").replace(/^pf--/i, "");
  } catch {
    return upstreamUrl.replace(/^\/?(?:serie|pelicula)\//i, "").replace(/^pf--/i, "");
  }
}

function parseEpisodesFromFragment(
  $: cheerio.CheerioAPI,
  serieSlug: string,
  fallbackImage: string,
): Array<{ season: number; episode: Episode }> {
  const collected: Array<{ season: number; episode: Episode }> = [];

  $("article.episodes, #episode_by_temp article, li article").each((_, el) => {
    const $el = $(el);
    const href = $el.find("a[href*='/episodio/']").first().attr("href") ?? "";
    if (!href) return;

    const numText = $el.find(".num-epi").first().text().trim();
    const coordMatch =
      numText.match(/(\d+)\s*[xX]\s*(\d+)/) ||
      href.match(/(\d+)[xX](\d+)\/?$/);

    const seasonNum = coordMatch ? Number.parseInt(coordMatch[1], 10) : 1;
    const epNum = coordMatch ? Number.parseInt(coordMatch[2], 10) : collected.length + 1;

    let epSlug = "";
    try {
      const pathname = href.startsWith("http") ? new URL(href).pathname : href;
      epSlug = pathname.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    } catch {
      epSlug = href.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    }

    const title =
      $el.find(".entry-title, h2, h3").first().text().trim() ||
      `Episodio ${epNum}`;
    const $img = $el.find("img").first();
    const image =
      upgradePelisforteImageUrl($img.attr("data-src") || $img.attr("src"), $img.attr("srcset")) ||
      fallbackImage;

    collected.push({
      season: seasonNum,
      episode: {
        numberEpisode: String(epNum),
        title,
        image,
        caption: "",
        link: `/serie/pf--${serieSlug}#s${seasonNum}-e${epNum}`,
        context: {
          provider: PELISFORTE_PROVIDER_ID,
          season: seasonNum,
          episode: epNum,
          slug: serieSlug,
          episodeSlug: epSlug,
        },
      },
    });
  });

  return collected;
}

export function extractPelisforteContentNonce(html: string): string | undefined {
  return html.match(/"content_nonce"\s*:\s*"([^"]+)"/)?.[1];
}

export function extractPelisforteSeasonTargets(html: string): PelisforteSeasonAjaxTarget[] {
  const $ = cheerio.load(html);
  const targets: PelisforteSeasonAjaxTarget[] = [];
  const seen = new Set<number>();

  $("li.sel-temp a[data-post][data-season]").each((_, el) => {
    const postId = $(el).attr("data-post")?.trim() ?? "";
    const seasonRaw = $(el).attr("data-season")?.trim() ?? "";
    const season = Number.parseInt(seasonRaw, 10);
    if (postId && Number.isInteger(season) && season > 0 && !seen.has(season)) {
      seen.add(season);
      targets.push({ season, postId });
    }
  });

  return targets.sort((a, b) => a.season - b.season);
}

export function parsePelisforteDetail(
  html: string,
  upstreamUrl: string,
  extraSeasonFragments: readonly string[] = [],
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const title = $("h1.entry-title, h1").first().text().trim();
  if (!title) return undefined;

  const isSerie =
    upstreamUrl.includes("/serie/") ||
    $("a[href*='/episodio/']").length > 0 ||
    $("li.sel-temp").length > 0;

  const ogImage = $('meta[property="og:image"]').attr("content")?.trim() ?? "";
  const $poster = $(".post-thumbnail img").first();
  const posterFromDom = upgradePelisforteImageUrl(
    $poster.attr("data-src") || $poster.attr("src"),
    $poster.attr("srcset"),
  );
  const image = posterFromDom || ogImage;
  const backdrop =
    upgradePelisforteImageUrl($(".bghd img, .backdrop img, img.TPostBg").first().attr("src")) ||
    ogImage ||
    image;

  const synopsis =
    $(".description p, .entry-content p").first().text().trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";

  const year =
    $(".year, span.year").first().text().trim() ||
    upstreamUrl.match(/-((?:19|20)\d{2})(?:-|$)/)?.[1] ||
    undefined;

  const duration = $(".duration, span.duration").first().text().trim() || undefined;
  const voteText = $(".vote, .rating").first().text().replace(/tmdb/i, "").trim();
  const rating = voteText.match(/\d+(?:\.\d+)?/)?.[0] || undefined;

  const tags = $(".genres a, a[href*='/generos/']")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  let episodes: Season[] | undefined;
  if (isSerie) {
    const serieSlug = extractCleanSerieSlug(upstreamUrl);
    const seasonsMap = new Map<number, Episode[]>();

    const mergeEpisodes = (entries: Array<{ season: number; episode: Episode }>) => {
      for (const { season, episode } of entries) {
        const list = seasonsMap.get(season) ?? [];
        if (!list.some((existing) => existing.numberEpisode === episode.numberEpisode)) {
          list.push(episode);
        }
        seasonsMap.set(season, list);
      }
    };

    mergeEpisodes(parseEpisodesFromFragment($, serieSlug, image));
    for (const fragment of extraSeasonFragments) {
      if (!fragment.trim()) continue;
      mergeEpisodes(parseEpisodesFromFragment(cheerio.load(fragment), serieSlug, image));
    }

    if (seasonsMap.size > 0) {
      episodes = Array.from(seasonsMap.entries())
        .sort(([a], [b]) => a - b)
        .map(([season, eps]) => ({
          season: String(season),
          episodes: eps.sort(
            (a, b) => Number.parseInt(a.numberEpisode, 10) - Number.parseInt(b.numberEpisode, 10),
          ),
        }));
    }
  }

  return {
    title,
    image,
    backgroundImage: backdrop,
    caption: synopsis,
    year,
    duration,
    rating,
    tags: tags.length > 0 ? [...new Set(tags)] : undefined,
    type: isSerie ? "serie" : "movie",
    provider: PELISFORTE_PROVIDER_ID,
    ...(episodes ? { episodes } : {}),
    context: {
      provider: PELISFORTE_PROVIDER_ID,
      upstreamUrl,
      slug: extractCleanSerieSlug(upstreamUrl),
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: PelisforteGetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const upstreamUrl = toPelisforteUpstreamUrl(link);
    let html: string;
    try {
      html = await pelisforteFetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (err) {
      if (err instanceof PelisforteError && err.statusCode === 404) {
        return undefined;
      }
      throw err;
    }

    const extraFragments: string[] = [];
    const nonce = extractPelisforteContentNonce(html);
    const seasonTargets = extractPelisforteSeasonTargets(html);

    if (nonce && seasonTargets.length > 1) {
      // Determine which season is already rendered in the initial HTML
      const initialSeasonMatch = html.match(/class="num-epi">(\d+)x\d+/i);
      const renderedSeason = initialSeasonMatch
        ? Number.parseInt(initialSeasonMatch[1], 10)
        : -1;

      const missingTargets = seasonTargets.filter((t) => t.season !== renderedSeason);
      const settled = await Promise.allSettled(
        missingTargets.map((target) =>
          pelisforteFetch(AJAX_ENDPOINT, {
            fetchFn: this.fetchFn,
            method: "POST",
            referer: upstreamUrl,
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
              Origin: PELISFORTE_BASE_URL,
            },
            body: new URLSearchParams({
              action: AJAX_SEASON_ACTION,
              nonce,
              season: String(target.season),
              post: target.postId,
            }),
          }),
        ),
      );

      for (const entry of settled) {
        if (entry.status === "fulfilled" && entry.value) {
          extraFragments.push(entry.value);
        }
      }
    }

    return parsePelisforteDetail(html, upstreamUrl, extraFragments);
  }
}
