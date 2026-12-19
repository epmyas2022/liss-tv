import * as cheerio from "cheerio";
import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { LacartoonsError, lacartoonsFetch } from "./client";
import { normalizeLacartoonsImageUrl } from "./get-all.operation";
import { LACARTOONS_BASE_URL, LACARTOONS_PROVIDER_ID } from "./types";

export interface LacartoonsGetDetailDeps {
  fetchFn?: typeof fetch;
}

export function extractLacartoonsSerieId(link: string): string | null {
  const withoutHash = link.split("#")[0]?.trim() ?? "";
  if (withoutHash.startsWith("http://") || withoutHash.startsWith("https://")) {
    try {
      const pathname = new URL(withoutHash).pathname.replace(/\/+$/, "");
      const m = pathname.match(/^\/serie\/(?:lc--)?(\d+)$/i);
      return m?.[1] ?? null;
    } catch {
      return null;
    }
  }

  const clean = withoutHash
    .replace(/^\/+/, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");
  const m = clean.match(/^serie\/(?:lc--)?(\d+)$/i);
  return m?.[1] ?? null;
}

export function toLacartoonsUpstreamUrl(link: string): string {
  const serieId = extractLacartoonsSerieId(link);
  if (serieId) {
    return `${LACARTOONS_BASE_URL}/serie/${serieId}`;
  }
  const withoutHash = link.split("#")[0]?.trim() ?? "";
  if (withoutHash.startsWith("http://") || withoutHash.startsWith("https://")) {
    return withoutHash;
  }
  return `${LACARTOONS_BASE_URL}${withoutHash.startsWith("/") ? "" : "/"}${withoutHash}`;
}

function parseEpisodeLabel(rawText: string, fallbackIndex: number): { num: number; title: string } {
  const normalized = rawText.replace(/\s+/g, " ").trim();
  const match = normalized.match(/^(?:cap[ií]tulo|episodio)\s*(\d+)\s*[-–:.]?\s*(.*)$/i);
  if (match) {
    const num = Number.parseInt(match[1], 10);
    const title = match[2].trim() || `Episodio ${num}`;
    return { num: num > 0 ? num : fallbackIndex, title };
  }
  return {
    num: fallbackIndex,
    title: normalized || `Episodio ${fallbackIndex}`,
  };
}

export function parseLacartoonsDetail(
  html: string,
  serieId: string,
  upstreamUrl: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);

  const $titleEl = $("h2.subtitulo-serie-seccion").first().clone();
  const networkTag = $titleEl.find(".marcador").text().replace(/\s+/g, " ").trim();
  $titleEl.find(".marcador").remove();
  const title = $titleEl.text().replace(/\s+/g, " ").trim();
  if (!title) return undefined;

  const poster = normalizeLacartoonsImageUrl($(".imagen-serie img").first().attr("src"));
  const backdrop =
    normalizeLacartoonsImageUrl($("img.fondo-serie-seccion").first().attr("src")) || poster;
  const image = poster || backdrop;

  const infoText = $(".informacion-serie-seccion").text().replace(/\s+/g, " ").trim();
  const year = infoText.match(/Año:\s*((?:19|20)\d{2})/i)?.[1] || undefined;
  const rating = infoText.match(/Valoraci[oó]n:\s*(\d+(?:\.\d+)?)/i)?.[1] || undefined;
  const caption =
    infoText.match(/Reseña:\s*(.+)$/i)?.[1]?.trim() ||
    $(".informacion-serie-seccion p").last().text().replace(/^Reseña:\s*/i, "").trim();

  const seasonMap = new Map<number, Episode[]>();
  const seenEpisodeHrefs = new Set<string>();

  $("a[href*='/serie/capitulo/']").each((_, el) => {
    const href = ($(el).attr("href") ?? "").trim();
    if (!href || seenEpisodeHrefs.has(href)) return;
    seenEpisodeHrefs.add(href);

    const epMatch = href.match(/\/serie\/capitulo\/(\d+)(?:\?[^#]*\bt=(\d+))?/i);
    if (!epMatch) return;

    const episodeId = epMatch[1];
    const seasonNum = epMatch[2] ? Number.parseInt(epMatch[2], 10) : 1;
    const validSeason = Number.isInteger(seasonNum) && seasonNum > 0 ? seasonNum : 1;

    const bucket = seasonMap.get(validSeason) ?? [];
    const parsed = parseEpisodeLabel($(el).text(), bucket.length + 1);
    const episodePath = href.startsWith("/") ? href : `/${href}`;

    bucket.push({
      numberEpisode: String(parsed.num),
      title: parsed.title,
      image,
      caption: "",
      link: `/serie/lc--${serieId}#s${validSeason}-e${parsed.num}`,
      context: {
        provider: LACARTOONS_PROVIDER_ID,
        serieId,
        season: validSeason,
        episode: parsed.num,
        episodeId,
        episodePath,
      },
    });
    seasonMap.set(validSeason, bucket);
  });

  const seasons: Season[] = Array.from(seasonMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([seasonNum, episodes]) => ({
      season: String(seasonNum),
      episodes: episodes.sort(
        (a, b) => Number.parseInt(a.numberEpisode, 10) - Number.parseInt(b.numberEpisode, 10),
      ),
    }));

  const tags = networkTag ? [networkTag] : undefined;

  return {
    title,
    image,
    backgroundImage: backdrop,
    caption,
    year,
    rating,
    tags,
    type: "serie",
    provider: LACARTOONS_PROVIDER_ID,
    ...(seasons.length > 0 ? { episodes: seasons } : {}),
    context: {
      provider: LACARTOONS_PROVIDER_ID,
      serieId,
      upstreamUrl,
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: LacartoonsGetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const serieId = extractLacartoonsSerieId(link);
    if (!serieId) return undefined;

    const upstreamUrl = toLacartoonsUpstreamUrl(link);
    let html: string;
    try {
      html = await lacartoonsFetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (err) {
      if (err instanceof LacartoonsError && err.statusCode === 404) {
        return undefined;
      }
      throw err;
    }

    return parseLacartoonsDetail(html, serieId, upstreamUrl);
  }
}
