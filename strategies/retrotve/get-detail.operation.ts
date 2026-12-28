import * as cheerio from "cheerio";
import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { normalizeProtocolRelativeUrl, retrotveFetch } from "./client";
import {
  RETROTVE_BASE_URL,
  RETROTVE_PROVIDER_ID,
  RETROTVE_SLUG_PREFIX,
} from "./types";

const MAX_TAGS = 4;

export function extractRetrotveSlug(link: string): { slug: string; isSeries: boolean } {
  const clean = link
    .trim()
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/^\/+|\/+$/g, "");

  const isSeries = /^serie(?:stv)?\//i.test(clean);
  const slug = clean
    .replace(/^(?:pelicula|serie|seriestv)\//i, "")
    .replace(new RegExp(`^${RETROTVE_SLUG_PREFIX}`, "i"), "")
    .replace(/\/+$/, "");

  return { slug, isSeries };
}

export function toRetrotveUpstreamUrl(link: string): string {
  if (/^https?:\/\/retrotve\.com\//i.test(link.trim())) {
    return link.trim();
  }
  const { slug, isSeries } = extractRetrotveSlug(link);
  return `${RETROTVE_BASE_URL}/${isSeries ? "serie" : "pelicula"}/${slug}/`;
}

function parseEpisodeSlug(href: string): string {
  const match = href.match(/\/seriestv\/([^/?#]+)\/?/i);
  return match ? match[1] : "";
}

export function parseRetrotveDetail(
  html: string,
  link: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const title = $("h1.Title, h1").first().text().replace(/\s+/g, " ").trim();
  if (!title) return undefined;

  const { slug, isSeries } = extractRetrotveSlug(link);
  const $img = $(".Image img, .TPost img").first();
  const image = normalizeProtocolRelativeUrl($img.attr("data-src") || $img.attr("src") || "");
  const caption = $(".Description p, .Description")
    .first()
    .text()
    .replace(/\s+/g, " ")
    .trim();

  const yearMatch = $(".Date, .Year").first().text().match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : "";

  const tags: string[] = [];
  const seenTags = new Set<string>();
  $(".Genre a, a[href*='/category/']").each((_, el) => {
    const tag = $(el).text().trim();
    const key = tag.toLowerCase();
    if (!tag || seenTags.has(key) || tags.length >= MAX_TAGS) return;
    seenTags.add(key);
    tags.push(tag);
  });

  const episodes: Season[] = [];
  if (isSeries) {
    $(".Wdgt.AABox").each((sIdx, boxEl) => {
      const $box = $(boxEl);
      const seasonTitle = $box.find(".Title").first().text().trim() || `Temporada ${sIdx + 1}`;
      const numMatch = seasonTitle.match(/(\d+)/);
      const seasonNumber = numMatch ? Number.parseInt(numMatch[1], 10) : sIdx + 1;

      const epList: Episode[] = [];
      $box.find("tr").each((rIdx, rowEl) => {
        const $row = $(rowEl);
        const $titleAnchor = $row.find(".MvTbTtl a").first();
        const $epAnchor = $titleAnchor.length > 0 ? $titleAnchor : $row.find("a[href*='/seriestv/']").first();
        const href = ($epAnchor.attr("href") ?? "").trim();
        if (!href) return;

        const episodeSlug = parseEpisodeSlug(href);
        const numText = $row.find(".Num").first().text().trim();
        const parsedEp = Number.parseInt(numText, 10);
        const epNumber = Number.isFinite(parsedEp) && parsedEp > 0 ? parsedEp : rIdx + 1;
        const epTitle = $titleAnchor.text().replace(/\s+/g, " ").trim() || `Episodio ${epNumber}`;
        const $epImg = $row.find(".MvTbImg img").first();
        const epImage =
          normalizeProtocolRelativeUrl($epImg.attr("data-src") || $epImg.attr("src") || "") || image;

        epList.push({
          link: `/serie/${RETROTVE_SLUG_PREFIX}${slug}#s${seasonNumber}-e${epNumber}`,
          title: epTitle,
          image: epImage,
          numberEpisode: String(epNumber),
          caption: epTitle,
          context: {
            provider: RETROTVE_PROVIDER_ID,
            slug,
            episodeSlug,
            season: seasonNumber,
            episode: epNumber,
          },
        });
      });

      if (epList.length > 0) {
        episodes.push({ season: seasonTitle, episodes: epList });
      }
    });
  }

  return {
    title,
    caption,
    image,
    backgroundImage: image,
    year,
    rating: "",
    tags,
    type: isSeries ? "serie" : "movie",
    provider: RETROTVE_PROVIDER_ID,
    movieUrl: undefined,
    ...(episodes.length > 0 ? { episodes } : {}),
    context: {
      provider: RETROTVE_PROVIDER_ID,
      slug,
      upstreamUrl: toRetrotveUpstreamUrl(link),
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(fetchFn?: typeof fetch) {
    this.fetchFn = fetchFn;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const upstreamUrl = toRetrotveUpstreamUrl(link);
    try {
      const html = await retrotveFetch(upstreamUrl, { fetchFn: this.fetchFn });
      return parseRetrotveDetail(html, link);
    } catch (err) {
      console.warn(`[RetroTVE] GetDetail failed for ${upstreamUrl}:`, err);
      return undefined;
    }
  }
}
