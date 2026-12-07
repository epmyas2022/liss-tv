import {
  DroploadExtractor,
  SupervideoExtractor,
  verifyHlsManifestHealth,
  type HosterExtractor,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { CINEHDPLUS_BASE_URL, CINEHDPLUS_USER_AGENT } from "./client";
import type {
  PlayLatinEmbedResponse,
  PlayLatinSource,
  ResolvedHlsStream,
} from "./types";

const PLAYLATINSRC_ORIGIN = "https://playlatinsrc.co";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_STREAMS_PER_TIER = 2;

const DEFAULT_PLAYLATIN_EXTRACTORS: readonly HosterExtractor[] = [
  new DroploadExtractor(),
  new SupervideoExtractor(),
];

export interface ResolvePlayLatinOptions {
  imdbId: string;
  season?: number;
  episode?: number;
  preferredLanguage?: string;
  extractors?: readonly HosterExtractor[];
  healthChecker?: StreamHealthChecker;
  fetchFn?: typeof fetch;
}

export interface PlayLatinResolveResult {
  streams: ResolvedHlsStream[];
  resolvedLanguage?: string;
  altUrl?: string;
}

export function normalizeLanguageKey(lang?: string): string {
  const clean = (lang ?? "").trim().toLowerCase();
  if (!clean || clean === "lat" || clean.includes("latino")) {
    return "latino";
  }
  if (
    clean === "esp" ||
    clean === "es" ||
    clean.includes("castellano") ||
    clean.includes("español") ||
    clean.includes("espanol")
  ) {
    return "castellano";
  }
  if (
    clean === "sub" ||
    clean === "vose" ||
    clean.includes("subtitul") ||
    clean.includes("english") ||
    clean === "en"
  ) {
    return "subtitulado";
  }
  return clean;
}

function buildLanguageTierOrder(preferredLanguage?: string): string[] {
  const baseOrder = ["latino", "castellano", "subtitulado"];
  if (!preferredLanguage) return baseOrder;

  const preferred = normalizeLanguageKey(preferredLanguage);
  return [preferred, ...baseOrder.filter((tier) => tier !== preferred)];
}

function unescapeJsUrl(raw: string): string {
  return raw.replace(/\\\//g, "/").trim();
}

function extractAltUrl(
  html: string,
  season?: number,
  episode?: number,
): string | undefined {
  if (season !== undefined && episode !== undefined) {
    const tvBaseMatch = html.match(/ALT_TV_BASE\s*=\s*["']([^"']+)["']/);
    if (tvBaseMatch) {
      const base = unescapeJsUrl(tvBaseMatch[1]).replace(/\/+$/, "");
      return `${base}/${season}/${episode}`;
    }
  }

  const movieAltMatch = html.match(/ALT_URL\s*=\s*["']([^"']+)["']/);
  if (movieAltMatch) {
    return unescapeJsUrl(movieAltMatch[1]);
  }

  return undefined;
}

function extractToken(html: string): string | undefined {
  const match = html.match(/token\s*:\s*["']([^"']+)["']/);
  return match?.[1]?.trim();
}

function extractFirstCookie(setCookieHeader: string | null): string | undefined {
  if (!setCookieHeader) return undefined;
  const firstPair = setCookieHeader.split(";")[0]?.trim();
  return firstPair || undefined;
}

function safeOriginReferer(url: string): string {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return `${PLAYLATINSRC_ORIGIN}/`;
  }
}

function isPlayLatinEmbedResponse(value: unknown): value is PlayLatinEmbedResponse {
  return typeof value === "object" && value !== null && typeof (value as { ok?: unknown }).ok === "boolean";
}

function selectSourcesFromResponse(
  payload: PlayLatinEmbedResponse,
  season?: number,
  episode?: number,
): PlayLatinSource[] {
  if (!payload.ok) return [];

  if (season !== undefined && episode !== undefined) {
    const seasons = payload.tv?.seasons ?? [];
    const matchedSeason = seasons.find((s) => s.season_number === season);
    const matchedEpisode = matchedSeason?.episodes?.find(
      (e) => e.episode_number === episode,
    );
    return (matchedEpisode?.sources ?? []).filter(
      (s): s is PlayLatinSource => typeof s?.url === "string" && s.url.length > 0,
    );
  }

  return (payload.sources ?? []).filter(
    (s): s is PlayLatinSource => typeof s?.url === "string" && s.url.length > 0,
  );
}

function groupSourcesByLanguage(sources: PlayLatinSource[]): Map<string, PlayLatinSource[]> {
  const grouped = new Map<string, PlayLatinSource[]>();
  for (const source of sources) {
    const tier = normalizeLanguageKey(source.version);
    const bucket = grouped.get(tier) ?? [];
    bucket.push(source);
    grouped.set(tier, bucket);
  }
  return grouped;
}

function findMatchingExtractor(
  source: PlayLatinSource,
  extractors: readonly HosterExtractor[],
): HosterExtractor | undefined {
  return extractors.find((ext) => ext.canHandle(source.name ?? "", source.url));
}

export async function resolvePlayLatinStreams(
  options: ResolvePlayLatinOptions,
): Promise<PlayLatinResolveResult> {
  const {
    imdbId,
    season,
    episode,
    preferredLanguage,
    extractors = DEFAULT_PLAYLATIN_EXTRACTORS,
    healthChecker = verifyHlsManifestHealth,
    fetchFn = fetch,
  } = options;

  const isTv = season !== undefined && episode !== undefined;
  const embedPageUrl = isTv
    ? `${PLAYLATINSRC_ORIGIN}/serial/${encodeURIComponent(imdbId)}`
    : `${PLAYLATINSRC_ORIGIN}/movie/${encodeURIComponent(imdbId)}?lang=latino`;

  let pageHtml = "";
  let cookieHeader: string | undefined;

  try {
    const pageRes = await fetchFn(embedPageUrl, {
      headers: {
        "User-Agent": CINEHDPLUS_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*",
        "Accept-Language": "es-419,es;q=0.9",
        Referer: `${CINEHDPLUS_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!pageRes.ok) {
      return { streams: [] };
    }

    pageHtml = await pageRes.text();
    cookieHeader = extractFirstCookie(pageRes.headers.get("set-cookie"));
  } catch (err) {
    console.warn(`[PlayLatinSRC] Failed fetching embed page ${embedPageUrl}:`, err);
    return { streams: [] };
  }

  const altUrl = extractAltUrl(pageHtml, season, episode);
  const token = extractToken(pageHtml);
  if (!token) {
    return { streams: [], altUrl };
  }

  let payload: PlayLatinEmbedResponse | null = null;
  try {
    const postHeaders: Record<string, string> = {
      "User-Agent": CINEHDPLUS_USER_AGENT,
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: PLAYLATINSRC_ORIGIN,
      Referer: embedPageUrl,
    };
    if (cookieHeader) {
      postHeaders.Cookie = cookieHeader;
    }

    const apiRes = await fetchFn(`${PLAYLATINSRC_ORIGIN}/api/embed-links`, {
      method: "POST",
      headers: postHeaders,
      body: JSON.stringify({
        type: isTv ? "tv" : "movie",
        id: imdbId,
        token,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (!apiRes.ok) {
      return { streams: [], altUrl };
    }

    const parsed: unknown = await apiRes.json();
    if (isPlayLatinEmbedResponse(parsed)) {
      payload = parsed;
    }
  } catch (err) {
    console.warn(`[PlayLatinSRC] /api/embed-links failed for ${imdbId}:`, err);
    return { streams: [], altUrl };
  }

  if (!payload) {
    return { streams: [], altUrl };
  }

  const allSources = selectSourcesFromResponse(payload, season, episode);
  if (allSources.length === 0) {
    return { streams: [], altUrl };
  }

  const grouped = groupSourcesByLanguage(allSources);
  const orderedTiers = buildLanguageTierOrder(preferredLanguage);
  for (const key of grouped.keys()) {
    if (!orderedTiers.includes(key)) {
      orderedTiers.push(key);
    }
  }

  for (const tier of orderedTiers) {
    const tierSources = grouped.get(tier);
    if (!tierSources || tierSources.length === 0) continue;

    const candidates = tierSources
      .map((source) => ({
        source,
        extractor: findMatchingExtractor(source, extractors),
      }))
      .filter(
        (entry): entry is { source: PlayLatinSource; extractor: HosterExtractor } =>
          entry.extractor !== undefined,
      )
      .sort((a, b) => {
        if (a.extractor.priority !== b.extractor.priority) {
          return a.extractor.priority - b.extractor.priority;
        }
        return (a.source.rank ?? Number.MAX_SAFE_INTEGER) - (b.source.rank ?? Number.MAX_SAFE_INTEGER);
      });

    const healthyStreams: ResolvedHlsStream[] = [];
    for (const { source, extractor } of candidates) {
      if (healthyStreams.length >= MAX_STREAMS_PER_TIER) break;

      const m3u8Url = await extractor.extract(source.url, {
        referer: `${PLAYLATINSRC_ORIGIN}/`,
        fetchFn,
      });
      if (!m3u8Url) continue;

      const hosterReferer = safeOriginReferer(source.url);
      const isHealthy = await healthChecker(m3u8Url, hosterReferer, fetchFn);
      if (!isHealthy) continue;

      healthyStreams.push({ m3u8Url, hosterReferer });
    }

    if (healthyStreams.length > 0) {
      return {
        streams: healthyStreams,
        resolvedLanguage: tier,
        altUrl,
      };
    }
  }

  return { streams: [], altUrl };
}
