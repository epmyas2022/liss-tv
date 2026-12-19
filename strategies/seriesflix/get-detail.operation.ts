import * as cheerio from "cheerio";
import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { SeriesflixError, seriesflixFetch } from "./client";
import { normalizeSeriesflixImageUrl } from "./get-all.operation";
import { SERIESFLIX_BASE_URL, SERIESFLIX_PROVIDER_ID } from "./types";

const MAX_CONCURRENT_SEASONS = 6;

export interface SeriesflixGetDetailDeps {
  fetchFn?: typeof fetch;
}

export interface SeriesflixSeasonLink {
  season: number;
  url: string;
}

export function toSeriesflixUpstreamUrl(link: string): string {
  const withoutHash = link.split("#")[0]?.trim() ?? "";
  if (withoutHash.startsWith("http://") || withoutHash.startsWith("https://")) {
    return withoutHash;
  }

  const clean = withoutHash
    .replace(/^\/+/, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");

  const serieMatch = clean.match(/^serie\/(?:sf--)?(.+)$/i);
  if (serieMatch) {
    return `${SERIESFLIX_BASE_URL}/serie/${serieMatch[1]}/`;
  }

  const epMatch = clean.match(/^episodio\/(?:sf--)?(.+)$/i);
  if (epMatch) {
    return `${SERIESFLIX_BASE_URL}/episodio/${epMatch[1]}/`;
  }

  return `${SERIESFLIX_BASE_URL}/${clean}/`;
}

function extractCleanSerieSlug(upstreamUrl: string): string {
  try {
    const pathname = new URL(upstreamUrl).pathname.replace(/\/+$/, "");
    return pathname.replace(/^\/serie\//i, "").replace(/^sf--/i, "");
  } catch {
    return upstreamUrl.replace(/^\/?serie\//i, "").replace(/^sf--/i, "").replace(/\/+$/, "");
  }
}

export function extractSeriesflixSeasonLinks(html: string): SeriesflixSeasonLink[] {
  const $ = cheerio.load(html);
  const links: SeriesflixSeasonLink[] = [];
  const seenSeasons = new Set<number>();

  $("a[href*='/temporada/']").each((_, el) => {
    const href = ($(el).attr("href") ?? "").trim();
    if (!href) return;

    const text = $(el).text().trim();
    const seasonMatch = text.match(/(\d+)/) || href.match(/-(\d+)\/?$/);
    const season = seasonMatch ? Number.parseInt(seasonMatch[1], 10) : links.length + 1;
    if (!Number.isInteger(season) || season <= 0 || seenSeasons.has(season)) return;

    seenSeasons.add(season);
    const url = href.startsWith("http")
      ? href
      : `${SERIESFLIX_BASE_URL}${href.startsWith("/") ? "" : "/"}${href}`;
    links.push({ season, url });
  });

  return links.sort((a, b) => a.season - b.season);
}

export function parseSeriesflixSeasonEpisodes(
  seasonHtml: string,
  seasonNumber: number,
  serieSlug: string,
  fallbackImage: string,
): Episode[] {
  const $ = cheerio.load(seasonHtml);
  const episodes: Episode[] = [];
  const seenNumbers = new Set<string>();

  $("table tbody tr, .TPTblCn tbody tr").each((idx, el) => {
    const $row = $(el);
    const href = $row.find("a[href*='/episodio/']").first().attr("href") ?? "";
    if (!href) return;

    const numText = $row.find(".Num").first().text().trim();
    const coordMatch = href.match(/(\d+)[xX](\d+)\/?$/);
    const epNum =
      numText.match(/\d+/)?.[0] ||
      coordMatch?.[2] ||
      String(idx + 1);

    if (seenNumbers.has(epNum)) return;
    seenNumbers.add(epNum);

    let epSlug = "";
    try {
      const pathname = href.startsWith("http") ? new URL(href).pathname : href;
      epSlug = pathname.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    } catch {
      epSlug = href.replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    }

    const title =
      $row.find(".MvTbTtl a").first().text().trim() ||
      `Episodio ${epNum}`;
    const $img = $row.find("img").first();
    const image =
      normalizeSeriesflixImageUrl($img.attr("data-src") || $img.attr("src")) ||
      fallbackImage;

    episodes.push({
      numberEpisode: epNum,
      title,
      image,
      caption: "",
      link: `/serie/sf--${serieSlug}#s${seasonNumber}-e${epNum}`,
      context: {
        provider: SERIESFLIX_PROVIDER_ID,
        season: seasonNumber,
        episode: Number.parseInt(epNum, 10),
        slug: serieSlug,
        episodeSlug: epSlug,
      },
    });
  });

  return episodes.sort(
    (a, b) => Number.parseInt(a.numberEpisode, 10) - Number.parseInt(b.numberEpisode, 10),
  );
}

export function parseSeriesflixDetail(
  html: string,
  upstreamUrl: string,
  seasons: Season[],
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const rawTitle = $("h1.Title, h1").first().text().trim();
  const title = rawTitle.replace(/^Serie\s+/i, "").trim();
  if (!title) return undefined;

  const $poster = $(".TPost .Image img, .Image figure img").first();
  const $backdrop = $(".TPostBg img, img.TPostBg").first();
  const poster = normalizeSeriesflixImageUrl($poster.attr("data-src") || $poster.attr("src"));
  const backdrop =
    normalizeSeriesflixImageUrl($backdrop.attr("data-src") || $backdrop.attr("src")) || poster;
  const image = poster || backdrop;

  const caption = $(".Description p").first().text().trim();
  const year =
    $(".Info .Date, span.Date").first().text().trim().match(/\b(?:19|20)\d{2}\b/)?.[0] ||
    undefined;
  const ratingText = $(".Vote, .Average").first().text().trim();
  const rating = ratingText.match(/\d+(?:\.\d+)?/)?.[0] || undefined;

  const tags = $(".Genre a, a[href*='/genero/']")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  return {
    title,
    image,
    backgroundImage: backdrop,
    caption,
    year,
    rating,
    tags: tags.length > 0 ? [...new Set(tags)] : undefined,
    type: "serie",
    provider: SERIESFLIX_PROVIDER_ID,
    ...(seasons.length > 0 ? { episodes: seasons } : {}),
    context: {
      provider: SERIESFLIX_PROVIDER_ID,
      upstreamUrl,
      slug: extractCleanSerieSlug(upstreamUrl),
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: SeriesflixGetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const upstreamUrl = toSeriesflixUpstreamUrl(link);
    let html: string;
    try {
      html = await seriesflixFetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (err) {
      if (err instanceof SeriesflixError && err.statusCode === 404) {
        return undefined;
      }
      throw err;
    }

    const serieSlug = extractCleanSerieSlug(upstreamUrl);
    const $ = cheerio.load(html);
    const fallbackImage = normalizeSeriesflixImageUrl(
      $(".TPost .Image img, .Image figure img").first().attr("data-src") ||
        $(".TPost .Image img, .Image figure img").first().attr("src"),
    );

    const seasonLinks = extractSeriesflixSeasonLinks(html);
    const seasons: Season[] = [];

    for (let i = 0; i < seasonLinks.length; i += MAX_CONCURRENT_SEASONS) {
      const batch = seasonLinks.slice(i, i + MAX_CONCURRENT_SEASONS);
      const settled = await Promise.allSettled(
        batch.map(async (target) => {
          const seasonHtml = await seriesflixFetch(target.url, {
            fetchFn: this.fetchFn,
            referer: upstreamUrl,
          });
          const episodes = parseSeriesflixSeasonEpisodes(
            seasonHtml,
            target.season,
            serieSlug,
            fallbackImage,
          );
          return { season: String(target.season), episodes };
        }),
      );

      for (const entry of settled) {
        if (entry.status === "fulfilled" && entry.value.episodes.length > 0) {
          seasons.push(entry.value);
        }
      }
    }

    seasons.sort((a, b) => Number.parseInt(a.season, 10) - Number.parseInt(b.season, 10));
    return parseSeriesflixDetail(html, upstreamUrl, seasons);
  }
}
