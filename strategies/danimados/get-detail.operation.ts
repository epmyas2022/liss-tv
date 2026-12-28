import * as cheerio from "cheerio";
import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import { danimadosFetch } from "./client";
import {
  DANIMADOS_BASE_URL,
  DANIMADOS_LINK_PREFIX,
  DANIMADOS_MAX_TAGS,
  DANIMADOS_PROVIDER_ID,
} from "./types";

export interface DanimadosGetDetailDeps {
  fetchFn?: typeof fetch;
}

export function extractDanimadosSlug(link: string): string {
  return link
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/^\/+/, "")
    .split(/[?#]/)[0]
    .replace(/^(?:series?|episodios?)\//i, "")
    .replace(new RegExp(`^${DANIMADOS_LINK_PREFIX}`, "i"), "")
    .replace(/\/+$/, "");
}

export function toDanimadosUpstreamPath(link: string): string {
  return `/series/${encodeURIComponent(extractDanimadosSlug(link))}/`;
}

function normalizeImageUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const upgraded = trimmed.replace(/\/t\/p\/w(?:92|154|185)\//i, "/t/p/w500/");
  if (upgraded.startsWith("http://") || upgraded.startsWith("https://")) return upgraded;
  if (upgraded.startsWith("//")) return `https:${upgraded}`;
  return `${DANIMADOS_BASE_URL}${upgraded.startsWith("/") ? upgraded : `/${upgraded}`}`;
}

export function parseDanimadosDetailHtml(
  html: string,
  originalLink: string,
): Omit<StoredMovie, "link" | "updatedAt"> {
  const $ = cheerio.load(html);
  const slug = extractDanimadosSlug(originalLink);

  const title = $("h1").first().text().trim() || slug;
  const caption =
    $(".wp-content p").first().text().trim() ||
    $('meta[property="og:description"]').attr("content")?.trim() ||
    "";
  const image = normalizeImageUrl(
    $('meta[property="og:image"]').attr("content") ||
      $(".poster img").first().attr("src"),
  );
  const yearMatch =
    $(".date").first().text().match(/\b(19|20)\d{2}\b/) ||
    $("body").text().match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : "";

  const tags: string[] = [];
  $(".sgeneros a, a[href*='/genero/']").each((_, el) => {
    const label = $(el).text().trim();
    if (label && !tags.includes(label) && tags.length < DANIMADOS_MAX_TAGS) {
      tags.push(label);
    }
  });

  const bySeason = new Map<number, Episode[]>();
  const seen = new Set<string>();

  $('a[href*="/episodios/"]').each((_, el) => {
    const anchor = $(el);
    const href = anchor.attr("href")?.trim();
    if (!href) return;

    const epSlug = href
      .replace(/^https?:\/\/[^/]+/i, "")
      .replace(/^\/?episodios\//i, "")
      .replace(/\/+$/, "");
    const coords = epSlug.match(/(\d+)x(\d+)/i);
    if (!coords) return;

    const seasonNum = Number.parseInt(coords[1], 10);
    const epNum = Number.parseInt(coords[2], 10);
    const key = `${seasonNum}x${epNum}`;
    if (seen.has(key)) return;
    seen.add(key);

    const row = anchor.closest("li");
    const epTitle =
      row.find(".episodiotitle a").first().text().trim() ||
      anchor.text().trim() ||
      `Episodio ${epNum}`;
    const epImage = normalizeImageUrl(row.find("img").first().attr("src")) || image;

    const list = bySeason.get(seasonNum) ?? [];
    list.push({
      title: epTitle,
      link: `serie/${DANIMADOS_LINK_PREFIX}${slug}#s${seasonNum}-e${epNum}`,
      image: epImage,
      numberEpisode: `${seasonNum}x${String(epNum).padStart(2, "0")}`,
      caption: "",
      context: {
        provider: DANIMADOS_PROVIDER_ID,
        slug,
        episodeUrl: href.startsWith("http") ? href : `${DANIMADOS_BASE_URL}${href}`,
        season: seasonNum,
        episode: epNum,
      },
    });
    bySeason.set(seasonNum, list);
  });

  const episodes: Season[] = Array.from(bySeason.entries())
    .sort(([a], [b]) => a - b)
    .map(([seasonNum, list]) => ({
      season: `Temporada ${seasonNum}`,
      episodes: list.sort(
        (a, b) => Number(a.context?.episode ?? 0) - Number(b.context?.episode ?? 0),
      ),
    }));

  return {
    title,
    caption,
    image,
    backgroundImage: image,
    year,
    tags,
    episodes,
    type: "serie",
    provider: DANIMADOS_PROVIDER_ID,
    context: {
      provider: DANIMADOS_PROVIDER_ID,
      slug,
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn: typeof fetch;

  constructor(deps: DanimadosGetDetailDeps = {}) {
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const html = await danimadosFetch(toDanimadosUpstreamPath(link), {
      fetchFn: this.fetchFn,
    });
    return parseDanimadosDetailHtml(html, link);
  }
}
