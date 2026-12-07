import * as cheerio from "cheerio";
import type {
  Episode,
  Season,
  StoredMovie,
  StrategyGetMovieDetails,
} from "@/types/movie";
import {
  CINEHDPLUS_BASE_URL,
  CINEHDPLUS_IMG_BASE_URL,
  cineHdPlusFetch,
} from "./client";

const MAX_TAGS = 4;

interface RawStagione {
  season_number: number;
  name?: string;
  poster_path?: string | null;
  disponibili?: number;
  totali?: number;
}

interface ParsedS1Episode {
  episodeNumber: number;
  title: string;
  image: string;
  caption: string;
}

interface JsonLdBundle {
  videoEmbedUrl?: string;
  title?: string;
  description?: string;
}

export function toCineHdPlusUpstreamPath(link: string): {
  upstreamPath: string;
  slug: string;
  isSeries: boolean;
} {
  let pathname = link.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      pathname = pathname.replace(/^https?:\/\/[^/]+/i, "");
    }
  }

  pathname = pathname.split("#")[0].split("?")[0].replace(/\/+$/, "");

  const serieMatch = pathname.match(/^\/?serie\/([^/]+)/i);
  if (serieMatch) {
    const slug = serieMatch[1];
    return { upstreamPath: `/serie/${slug}`, slug, isSeries: true };
  }

  const movieMatch = pathname.match(/^\/?(?:pelicula|film)\/([^/]+)/i);
  if (movieMatch) {
    const slug = movieMatch[1];
    return { upstreamPath: `/film/${slug}`, slug, isSeries: false };
  }

  const cleanSlug = pathname.replace(/^\/+/, "");
  return { upstreamPath: `/film/${cleanSlug}`, slug: cleanSlug, isSeries: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonLd($: cheerio.CheerioAPI): JsonLdBundle {
  const bundle: JsonLdBundle = {};

  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text().trim();
    if (!raw) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }

    const entries = Array.isArray(parsed) ? parsed : [parsed];
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const schemaType = typeof entry["@type"] === "string" ? entry["@type"] : "";

      if (schemaType === "VideoObject" && typeof entry.embedUrl === "string") {
        const candidateUrl = entry.embedUrl.trim();
        const hasImdb = /tt\d{6,10}/i.test(candidateUrl);
        if (!bundle.videoEmbedUrl || hasImdb) {
          bundle.videoEmbedUrl = candidateUrl;
        }
      }
      if (schemaType === "Movie" || schemaType === "TVSeries") {
        if (typeof entry.name === "string" && entry.name.trim()) {
          bundle.title = entry.name.trim();
        }
        if (typeof entry.description === "string" && entry.description.trim()) {
          bundle.description = entry.description.trim();
        }
      }
    }
  });

  return bundle;
}

export function extractCineHdPlusImdbId(html: string): {
  imdbId?: string;
  embedUrl?: string;
} {
  const $ = cheerio.load(html);
  const ld = parseJsonLd($);

  if (ld.videoEmbedUrl) {
    const idMatch = ld.videoEmbedUrl.match(/(tt\d{6,10})/i);
    if (idMatch) {
      return {
        imdbId: idMatch[1],
        embedUrl: ld.videoEmbedUrl,
      };
    }
  }

  const embedMatch = html.match(
    /https?:\/\/playlatinsrc\.co\/(?:movie|serial)\/(tt\d{6,10})[^"'\s<>\\]*/i,
  );
  if (embedMatch) {
    return {
      imdbId: embedMatch[1],
      embedUrl: embedMatch[0],
    };
  }

  return {};
}

function normalizeImageUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("/")) return `${CINEHDPLUS_BASE_URL}${trimmed}`;
  return trimmed;
}

function upgradeToOriginalImage(url?: string): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/t\/p\/w\d+\//, "/t/p/original/");
}

function extractCleanTitle($: cheerio.CheerioAPI, ldTitle?: string): string | undefined {
  let candidate = ldTitle?.trim();

  if (!candidate) {
    const $h1 = $("h1").first().clone();
    $h1.find(".chh-anno, .chh-h1sub").remove();
    candidate = $h1.text().trim();
  }

  if (!candidate) {
    const ogTitle = $('meta[property="og:title"]').attr("content")?.trim() ?? "";
    candidate = ogTitle
      .replace(/^Ver\s+/i, "")
      .replace(/\s+Online Gratis.*$/i, "")
      .trim();
  }

  candidate = candidate
    .replace(/\s*\((?:19|20)\d{2}\)\s*/g, " ")
    .replace(/\s*online gratis en español\s*$/i, "")
    .trim();

  if (!candidate || candidate.toLowerCase() === "cinehdplus") {
    return undefined;
  }

  return candidate;
}

function extractBalancedJsonArray(text: string, openBracketIndex: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = openBracketIndex; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return text.slice(openBracketIndex, i + 1);
      }
    }
  }

  return null;
}

function decodeRscChunkText(scriptText: string): string[] {
  const candidates: string[] = [scriptText];
  const pushMatches = scriptText.matchAll(
    /__next_f\.push\(\[\s*\d+\s*,\s*("(?:\\.|[^"\\])*")\s*\]\)/g,
  );
  for (const match of pushMatches) {
    try {
      const decoded = JSON.parse(match[1]);
      if (typeof decoded === "string") {
        candidates.push(decoded);
      }
    } catch {
      // Fall through to raw unescaped fallback below
    }
  }
  return candidates;
}

function parseStagioniFromHtml(html: string): RawStagione[] {
  const $ = cheerio.load(html);
  const scripts: string[] = [];
  $("script").each((_, el) => {
    const text = $(el).contents().text();
    if (text.includes("stagioni")) {
      scripts.push(text);
    }
  });

  for (const scriptText of scripts) {
    const decodedChunks = decodeRscChunkText(scriptText);
    for (const chunk of decodedChunks) {
      const keyIdx = chunk.indexOf('"stagioni":[');
      if (keyIdx === -1) continue;
      const arrayStart = chunk.indexOf("[", keyIdx);
      const jsonArray = extractBalancedJsonArray(chunk, arrayStart);
      if (!jsonArray) continue;

      try {
        const parsed: unknown = JSON.parse(jsonArray);
        if (!Array.isArray(parsed)) continue;

        const seasons: RawStagione[] = [];
        for (const item of parsed) {
          if (!isRecord(item) || typeof item.season_number !== "number") continue;
          if (item.season_number <= 0) continue;
          seasons.push({
            season_number: item.season_number,
            name: typeof item.name === "string" ? item.name : undefined,
            poster_path: typeof item.poster_path === "string" ? item.poster_path : null,
            disponibili: typeof item.disponibili === "number" ? item.disponibili : undefined,
            totali: typeof item.totali === "number" ? item.totali : undefined,
          });
        }
        if (seasons.length > 0) return seasons;
      } catch {
        continue;
      }
    }
  }

  return [];
}

function parseSeasonOneEpisodes($: cheerio.CheerioAPI): ParsedS1Episode[] {
  const list: ParsedS1Episode[] = [];

  $("ol.ce-lista li a").each((index, el) => {
    const $anchor = $(el);
    const rawHeading = $anchor.find(".ce-txt b").first().text().trim();
    const epNumMatch =
      rawHeading.match(/\d+x0*(\d+)/i) ??
      ($anchor.attr("href") ?? "").match(/episodio-(\d+)/i);
    const episodeNumber = epNumMatch ? Number.parseInt(epNumMatch[1], 10) : index + 1;

    const cleanedTitle = rawHeading
      .replace(/^\d+x\d+\s*[·\-:]\s*/i, "")
      .trim();
    const image = normalizeImageUrl($anchor.find(".ce-foto img").first().attr("src")) ?? "";
    const caption = $anchor.find(".ce-txt small").first().text().trim();

    list.push({
      episodeNumber,
      title: cleanedTitle || `Episodio ${episodeNumber}`,
      image,
      caption,
    });
  });

  return list;
}

function buildSeasons(params: {
  $: cheerio.CheerioAPI;
  html: string;
  slug: string;
  imdbId?: string;
  embedUrl?: string;
  fallbackImage: string;
}): Season[] {
  const { $, html, slug, imdbId, embedUrl, fallbackImage } = params;
  const stagioni = parseStagioniFromHtml(html);
  const seasonOneDom = parseSeasonOneEpisodes($);
  const s1ByNumber = new Map<number, ParsedS1Episode>();
  for (const ep of seasonOneDom) {
    s1ByNumber.set(ep.episodeNumber, ep);
  }

  if (stagioni.length === 0) {
    if (seasonOneDom.length === 0) return [];
    const episodes: Episode[] = seasonOneDom.map((ep) => ({
      link: `/serie/${slug}#s1-e${ep.episodeNumber}`,
      title: ep.title,
      image: ep.image || fallbackImage,
      numberEpisode: String(ep.episodeNumber),
      caption: ep.caption,
      context: {
        provider: "cinehdplus",
        slug,
        ...(imdbId ? { imdbId } : {}),
        ...(embedUrl ? { embedUrl } : {}),
        season: 1,
        episode: ep.episodeNumber,
      },
    }));
    return [{ season: "1", episodes }];
  }

  return stagioni
    .sort((a, b) => a.season_number - b.season_number)
    .map((s) => {
      const seasonNum = s.season_number;
      const episodeCount =
        s.disponibili ||
        s.totali ||
        (seasonNum === 1 ? seasonOneDom.length : 0);
      const seasonPoster = s.poster_path
        ? `${CINEHDPLUS_IMG_BASE_URL}/t/p/w500${s.poster_path}`
        : fallbackImage;

      const episodes: Episode[] = [];
      for (let epNum = 1; epNum <= episodeCount; epNum++) {
        const enriched = seasonNum === 1 ? s1ByNumber.get(epNum) : undefined;
        episodes.push({
          link: `/serie/${slug}#s${seasonNum}-e${epNum}`,
          title: enriched?.title ?? `Episodio ${epNum}`,
          image: enriched?.image || seasonPoster,
          numberEpisode: String(epNum),
          caption: enriched?.caption ?? "",
          context: {
            provider: "cinehdplus",
            slug,
            ...(imdbId ? { imdbId } : {}),
            ...(embedUrl ? { embedUrl } : {}),
            season: seasonNum,
            episode: epNum,
          },
        });
      }

      return {
        season: String(seasonNum),
        episodes,
      };
    })
    .filter((season) => season.episodes.length > 0);
}

export function parseCineHdPlusDetail(
  html: string,
  link: string,
): Omit<StoredMovie, "link" | "updatedAt"> | undefined {
  const $ = cheerio.load(html);
  const { upstreamPath, slug, isSeries } = toCineHdPlusUpstreamPath(link);
  const ld = parseJsonLd($);
  const { imdbId, embedUrl } = extractCineHdPlusImdbId(html);

  const title = extractCleanTitle($, ld.title);
  if (!title) return undefined;

  const posterSrc =
    normalizeImageUrl($('img[src*="img.cinehdplus.stream/t/p/w500/"]').first().attr("src")) ??
    normalizeImageUrl($(".chh-cover img").first().attr("src")) ??
    normalizeImageUrl($('meta[property="og:image"]').attr("content")) ??
    "";

  const backdropRaw =
    normalizeImageUrl($('img[src*="img.cinehdplus.stream/t/p/w1280/"]').first().attr("src")) ??
    normalizeImageUrl($('meta[property="og:image"]').attr("content")) ??
    posterSrc;
  const backgroundImage = upgradeToOriginalImage(backdropRaw) ?? "";

  const yearSource = `${$(".chh-anno").first().text()} ${$(".chh-badge").first().text()}`;
  const yearMatch = yearSource.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : undefined;

  const ratingSource = `${$(".chh-voto").first().text()} ${$(".b-imdb").first().text()}`;
  const ratingMatch = ratingSource.replace(",", ".").match(/\d+(?:\.\d+)?/);
  const rating = ratingMatch ? ratingMatch[0] : undefined;

  const caption =
    ld.description ??
    $('meta[name="description"]').attr("content")?.trim() ??
    "";

  const tags: string[] = [];
  const seenTags = new Set<string>();
  $(".chh-gen a.chh-gpill").each((_, el) => {
    if (tags.length >= MAX_TAGS) return;
    const tag = $(el).text().trim();
    const key = tag.toLowerCase();
    if (!tag || seenTags.has(key)) return;
    seenTags.add(key);
    tags.push(tag);
  });

  const mediaType =
    isSeries || embedUrl?.includes("/serial/") ? "serie" : "movie";

  const episodes =
    mediaType === "serie"
      ? buildSeasons({
          $,
          html,
          slug,
          imdbId,
          embedUrl,
          fallbackImage: posterSrc,
        })
      : undefined;

  return {
    title,
    image: posterSrc,
    backgroundImage,
    year,
    rating,
    caption,
    tags,
    type: mediaType,
    provider: "cinehdplus",
    movieUrl: undefined,
    ...(episodes && episodes.length > 0 ? { episodes } : {}),
    context: {
      provider: "cinehdplus",
      slug,
      upstreamPath,
      ...(imdbId ? { imdbId } : {}),
      ...(embedUrl ? { embedUrl } : {}),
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
    const { upstreamPath } = toCineHdPlusUpstreamPath(link);
    try {
      const html = await cineHdPlusFetch(upstreamPath, { fetchFn: this.fetchFn });
      return parseCineHdPlusDetail(html, link);
    } catch (err) {
      console.warn(`[CineHDPlus GetDetail] Failed for ${upstreamPath}:`, err);
      return undefined;
    }
  }
}
