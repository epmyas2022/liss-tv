import * as cheerio from "cheerio";
import type { Episode, Season, StoredMovie, StrategyGetMovieDetails } from "@/types/movie";
import { LatanimeError, latanimeFetch } from "./client";
import { normalizeLatanimeImageUrl } from "./get-all.operation";
import { LATANIME_BASE_URL, LATANIME_PROVIDER_ID } from "./types";

const NOT_FOUND_HEADING_PATTERN = /^error\s*404\b/i;
const SINOPSIS_HEADING_PATTERN = /^sinopsis$/i;
const EPISODES_HEADING_PATTERN = /^lista de cap[ií]tulos\b/i;

export interface LatanimeGetDetailDeps {
  fetchFn?: typeof fetch;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isSectionOrErrorHeading(candidate: string): boolean {
  return (
    !candidate ||
    NOT_FOUND_HEADING_PATTERN.test(candidate) ||
    SINOPSIS_HEADING_PATTERN.test(candidate) ||
    EPISODES_HEADING_PATTERN.test(candidate)
  );
}

function extractLatanimeDetailTitle($: cheerio.CheerioAPI): string | undefined {
  const firstHeadingText = normalizeText($("h1, h2").first().text());
  if (NOT_FOUND_HEADING_PATTERN.test(firstHeadingText)) {
    return undefined;
  }

  const primaryTitle = normalizeText($("h1").first().text());
  if (!isSectionOrErrorHeading(primaryTitle)) {
    return primaryTitle;
  }

  return $("h2")
    .toArray()
    .map((el) => normalizeText($(el).text()))
    .find((text) => !isSectionOrErrorHeading(text));
}

export function extractLatanimeSlug(link: string): string | null {
  const withoutHash = link.split("#")[0]?.trim() ?? "";
  const pathname = withoutHash.startsWith("http")
    ? (() => {
        try {
          return new URL(withoutHash).pathname;
        } catch {
          return "";
        }
      })()
    : withoutHash;

  const clean = pathname
    .replace(/^\/+/, "")
    .replace(/\/player\/?$/i, "")
    .replace(/\/+$/, "");
  const match = clean.match(/^(?:serie|anime)\/(?:la--)?([a-z0-9][a-z0-9-]*)$/i);
  return match?.[1] ?? null;
}

export function toLatanimeUpstreamUrl(link: string): string {
  const slug = extractLatanimeSlug(link);
  return slug ? `${LATANIME_BASE_URL}/anime/${slug}` : link;
}

export function parseLatanimeEpisodes(
  html: string,
  slug: string,
  fallbackImage: string,
): Season[] {
  const $ = cheerio.load(html);
  const episodes: Episode[] = [];
  const seenNumbers = new Set<number>();

  $("a[href*='/ver/']").each((_, el) => {
    const href = ($(el).attr("href") ?? "").trim();
    const slugMatch = href.match(/\/ver\/([a-z0-9-]+?)(?:\/)?$/i);
    if (!slugMatch) return;

    const episodeSlug = slugMatch[1];
    const numberMatch = episodeSlug.match(/-episodio-(\d+)$/i);
    const number = numberMatch ? Number.parseInt(numberMatch[1], 10) : episodes.length + 1;
    if (seenNumbers.has(number)) return;
    seenNumbers.add(number);

    const thumb = normalizeLatanimeImageUrl($(el).find("img").first().attr("src"));
    const title =
      $(el).find("span").first().text().replace(/\s+/g, " ").trim() || `Episodio ${number}`;

    episodes.push({
      numberEpisode: String(number),
      title,
      image: thumb || fallbackImage,
      caption: "",
      link: `/serie/la--${slug}#s1-e${number}`,
      context: {
        provider: LATANIME_PROVIDER_ID,
        slug,
        season: 1,
        episode: number,
        episodeSlug,
      },
    });
  });

  if (episodes.length === 0) return [];

  episodes.sort((a, b) => Number.parseInt(a.numberEpisode, 10) - Number.parseInt(b.numberEpisode, 10));
  return [{ season: "1", episodes }];
}

export function parseLatanimeDetail(
  html: string,
  slug: string,
  upstreamUrl: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);

  const title = extractLatanimeDetailTitle($);
  if (!title) return undefined;

  const poster = normalizeLatanimeImageUrl($("img[src*='/thumbs/imagen/']").first().attr("src"));
  const backdrop =
    normalizeLatanimeImageUrl($("img[src*='/thumbs/portada/']").first().attr("src")) || poster;
  const image = poster || backdrop;

  const caption = normalizeText(
    $("h2")
      .filter((_, el) => SINOPSIS_HEADING_PATTERN.test(normalizeText($(el).text())))
      .first()
      .nextAll("p")
      .first()
      .text(),
  );

  const bodyText = $("body").text().replace(/\s+/g, " ");
  const year = bodyText.match(/Estreno:[^0-9]*\d{0,2}[^0-9]*?((?:19|20)\d{2})/i)?.[1];
  const tags = $("a[href*='/genero/']")
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);

  const seasons = parseLatanimeEpisodes(html, slug, image);

  return {
    title,
    image,
    backgroundImage: backdrop,
    caption,
    year,
    tags: tags.length > 0 ? [...new Set(tags)] : undefined,
    type: "serie",
    provider: LATANIME_PROVIDER_ID,
    ...(seasons.length > 0 ? { episodes: seasons } : {}),
    context: {
      provider: LATANIME_PROVIDER_ID,
      slug,
      upstreamUrl,
    },
  };
}

export class GetDetail implements StrategyGetMovieDetails {
  private readonly fetchFn?: typeof fetch;

  constructor(deps?: LatanimeGetDetailDeps) {
    this.fetchFn = deps?.fetchFn;
  }

  async operation(link: string): Promise<Omit<StoredMovie, "link" | "updatedAt"> | undefined> {
    const slug = extractLatanimeSlug(link);
    if (!slug) return undefined;

    const upstreamUrl = toLatanimeUpstreamUrl(link);
    let html: string;
    try {
      html = await latanimeFetch(upstreamUrl, { fetchFn: this.fetchFn });
    } catch (err) {
      if (err instanceof LatanimeError && err.statusCode === 404) return undefined;
      throw err;
    }

    return parseLatanimeDetail(html, slug, upstreamUrl);
  }
}
