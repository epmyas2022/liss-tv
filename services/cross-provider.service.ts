import { DriverRegistry } from "@/drivers/registry";
import { resolveCustomSourceStream } from "@/services/custom-source.service";
import { toProxiedStremioUrl } from "@/services/stremio-addon.service";
import { validatePublicAddonUrl } from "@/services/stremio-addon.store";
import type {
  Episode,
  GetUrlOptions,
  MediaItem,
  MediaType,
  MovieDriver,
  Season,
  Url,
} from "@/types/movie";
import type { V1ProviderInfo } from "@/utils/api-v1";
import { withTimeout } from "@/utils/utils";

const DEFAULT_PER_PROVIDER_TIMEOUT_MS = 5_000;
const MIN_TITLE_MATCH_SCORE = 0.6;

interface ProviderCapabilityConfig {
  enabled: boolean;
  disabledReason: string | null;
  supportsMovies: boolean;
  supportsSeries: boolean;
}

const PROVIDER_CAPABILITIES: Record<string, ProviderCapabilityConfig> = {
  "solo-latino": {
    enabled: false,
    disabledReason: "Deshabilitado",
    supportsMovies: true,
    supportsSeries: true,
  },
  cinecalidad: {
    enabled: false,
    disabledReason: "Deshabilitado",
    supportsMovies: true,
    supportsSeries: true,
  },
  serieslan: {
    enabled: true,
    disabledReason: null,
    supportsMovies: false,
    supportsSeries: true,
  },
  seriesflix: {
    enabled: true,
    disabledReason: null,
    supportsMovies: false,
    supportsSeries: true,
  },
  lacartoons: {
    enabled: true,
    disabledReason: null,
    supportsMovies: false,
    supportsSeries: true,
  },
  latanime: {
    enabled: true,
    disabledReason: null,
    supportsMovies: false,
    supportsSeries: true,
  },
  danimados: {
    enabled: true,
    disabledReason: null,
    supportsMovies: false,
    supportsSeries: true,
  },
};

const DEFAULT_CAPABILITY: ProviderCapabilityConfig = {
  enabled: true,
  disabledReason: null,
  supportsMovies: true,
  supportsSeries: true,
};

export function buildProviderInfoList(
  availableProviders: { id: string; name: string }[],
): V1ProviderInfo[] {
  return availableProviders.map((provider) => {
    const caps = PROVIDER_CAPABILITIES[provider.id] ?? DEFAULT_CAPABILITY;
    return {
      id: provider.id,
      name: provider.name,
      enabled: caps.enabled,
      disabledReason: caps.disabledReason,
      supportsMovies: caps.supportsMovies,
      supportsSeries: caps.supportsSeries,
    };
  });
}

export type AlternateContentTypeInput = "movie" | "pelicula" | "serie" | "anime";

export type MatchConfidence = "high" | "medium" | "rejected";
export type MatchReason =
  | "imdb_id"
  | "tmdb_id"
  | "title_year"
  | "title_unverified"
  | "fuzzy"
  | "id_mismatch"
  | "type_mismatch"
  | "year_mismatch"
  | "low_score";

export interface MatchClassification {
  confidence: MatchConfidence;
  reason: MatchReason;
  score: number;
}

export function getMatchPriority(match: {
  confidence?: MatchConfidence;
  matchReason?: MatchReason;
  reason?: MatchReason;
}): number {
  const reason = match.matchReason ?? match.reason;
  if (reason === "imdb_id" || reason === "tmdb_id") return 3;
  if (reason === "title_year" || match.confidence === "high") return 2;
  if (reason === "title_unverified") return 1;
  return 0;
}

export interface AlternateProviderMatch {
  provider: string;
  providerName: string;
  title: string;
  link: string;
  image: string | null;
  year: string | null;
  type: MediaType | null;
  context: Record<string, unknown> | null;
  score: number;
  confidence?: MatchConfidence;
  matchReason?: MatchReason;
}

export interface FindAlternateProvidersInput {
  title: string;
  searchQuery?: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  year?: string | number;
  imdbId?: string;
  tmdbId?: string | number;
  type?: AlternateContentTypeInput;
  excludeProvider?: string;
  season?: number | string;
  episode?: number | string;
  perProviderTimeoutMs?: number;
}

export interface FindAlternateProvidersResult {
  query: string;
  alternatives: AlternateProviderMatch[];
}

export interface ResolveAlternateStreamInput {
  provider: string;
  link: string;
  season?: number | string;
  episode?: number | string;
  detailContext?: Record<string, unknown>;
  params?: Record<string, unknown>;
  language?: string;
  serverId?: string;
}

export interface CrossProviderDeps {
  getAvailableProviders?: () => { id: string; name: string }[];
  resolveDriver?: (providerId: string) => MovieDriver;
  resolveCustomSource?: (sourceId: string) => Promise<Url>;
}

export class AlternateEpisodeNotFoundError extends Error {
  readonly provider: string;
  readonly season: number;
  readonly episode: number;

  constructor(provider: string, season: number, episode: number) {
    super(`Episodio ${season}x${String(episode).padStart(2, "0")} no disponible en ${provider}`);
    this.name = "AlternateEpisodeNotFoundError";
    this.provider = provider;
    this.season = season;
    this.episode = episode;
  }
}

export function cleanSearchTitle(rawTitle: string): string {
  const withoutEpisodeSuffix = rawTitle.includes(" - ")
    ? rawTitle.split(" - ")[0]
    : rawTitle;
  return withoutEpisodeSuffix
    .replace(/\(\s*\d{4}\s*\)/g, " ")
    .replace(/\b(?:temporada|season)\s*\d+\b/gi, " ")
    .replace(/\bs\d{1,2}\s*[-_ ]?\s*e\d{1,3}\b/gi, " ")
    .replace(/\b\d{1,2}x\d{1,3}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeForComparison(value: string): string {
  return cleanSearchTitle(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const TITLE_STOPWORDS = new Set([
  "el",
  "la",
  "los",
  "las",
  "de",
  "del",
  "en",
  "al",
  "un",
  "una",
  "the",
  "of",
  "in",
  "to",
  "on",
  "at",
]);

function tokenizeNormalized(normalized: string): string[] {
  return normalized.split(" ").filter((token) => token.length > 1 || /^\d+$/.test(token));
}

function tokenizeContentWords(normalized: string): string[] {
  const all = tokenizeNormalized(normalized);
  const content = all.filter((token) => !TITLE_STOPWORDS.has(token));
  return content.length > 0 ? content : all;
}

function hasWordBoundaryContainment(haystack: string, needle: string): boolean {
  if (needle.length < 4) return false;
  const paddedHaystack = ` ${haystack} `;
  return paddedHaystack.includes(` ${needle} `);
}

const MEDIUM_MATCH_MIN_SCORE = 0.72;
const UNVERIFIED_EXACT_TITLE_SCORE = 0.9;
const CONTAINMENT_MIN_TOKEN_RATIO = 0.7;
const COLON_SUBTITLE_MIN_PRECISION = 0.65;

const ROMAN_SEQUEL_MAP: Readonly<Record<string, number>> = {
  ii: 2,
  iii: 3,
  iv: 4,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
};

const SEQUEL_PREFIX_KEYWORDS = new Set([
  "part",
  "parte",
  "episode",
  "episodio",
  "chapter",
  "capitulo",
  "vol",
  "volumen",
  "book",
  "libro",
  "season",
  "temporada",
]);

function extractSequelSignature(normalized: string): string {
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length < 2) return "";

  const markers: number[] = [];
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^(?:19|20)\d{2}$/.test(token)) {
      continue;
    }
    if (/^[2-9]$/.test(token)) {
      markers.push(Number.parseInt(token, 10));
      continue;
    }
    if (token === "v") {
      const isTrailing = i === tokens.length - 1;
      const precededByKeyword = SEQUEL_PREFIX_KEYWORDS.has(tokens[i - 1] ?? "");
      if (isTrailing || precededByKeyword) {
        markers.push(5);
      }
      continue;
    }
    const roman = ROMAN_SEQUEL_MAP[token];
    if (roman !== undefined) {
      markers.push(roman);
    }
  }

  return markers.join(",");
}

function parseYearNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1900 && value <= 2100) {
    return value;
  }
  if (typeof value === "string") {
    const match = value.match(/\b(19\d{2}|20\d{2})\b/);
    if (match) return Number.parseInt(match[1], 10);
  }
  return undefined;
}

function readNormalizedId(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    return trimmed || undefined;
  }
  return undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function classifyProviderMatch(
  target: {
    title: string;
    originalTitle?: string;
    alternativeTitles?: string[];
    year?: string | number;
    type?: MediaType;
    imdbId?: string;
    tmdbId?: string | number;
  },
  candidate: {
    title: string;
    year?: string | number;
    type?: MediaType;
    context?: Record<string, unknown> | null;
  },
): MatchClassification {
  if (target.type && candidate.type && target.type !== candidate.type) {
    return { confidence: "rejected", reason: "type_mismatch", score: 0 };
  }

  const targetImdb = readNormalizedId(target.imdbId);
  const candidateImdb = readNormalizedId(candidate.context?.imdbId ?? candidate.context?.imdb_id);
  if (targetImdb && candidateImdb) {
    if (targetImdb === candidateImdb) {
      return { confidence: "high", reason: "imdb_id", score: 1 };
    }
    return { confidence: "rejected", reason: "id_mismatch", score: 0 };
  }

  const targetTmdb = readNormalizedId(target.tmdbId);
  const candidateTmdb = readNormalizedId(candidate.context?.tmdbId ?? candidate.context?.tmdb_id);
  if (targetTmdb && candidateTmdb) {
    if (targetTmdb === candidateTmdb) {
      return { confidence: "high", reason: "tmdb_id", score: 1 };
    }
    return { confidence: "rejected", reason: "id_mismatch", score: 0 };
  }

  const targetYear = parseYearNumber(target.year);
  const candidateYear = parseYearNumber(candidate.year);
  if (targetYear !== undefined && candidateYear !== undefined) {
    if (Math.abs(targetYear - candidateYear) >= 2) {
      return { confidence: "rejected", reason: "year_mismatch", score: 0 };
    }
  }

  const targetTitles = [
    target.title,
    target.originalTitle,
    ...(target.alternativeTitles ?? []),
  ].filter((t): t is string => Boolean(t && t.trim()));

  const candidateTitles = [
    candidate.title,
    readNonEmptyString(candidate.context?.originalTitle),
  ].filter((t): t is string => Boolean(t && t.trim()));

  let bestScore = 0;
  let exactMatch = false;
  for (const query of targetTitles) {
    const normQuery = normalizeForComparison(query);
    if (!normQuery) continue;
    for (const candidateTitle of candidateTitles) {
      const normCandidate = normalizeForComparison(candidateTitle);
      if (normCandidate && normQuery === normCandidate) {
        exactMatch = true;
        bestScore = 1;
        break;
      }
      const score = scoreTitleMatch(query, candidateTitle);
      const reverseScore = scoreTitleMatch(candidateTitle, query);
      const bestPair = Math.max(score, reverseScore);
      if (bestPair > bestScore) bestScore = bestPair;
    }
    if (exactMatch) break;
  }

  if (exactMatch) {
    if (
      targetYear === undefined ||
      (candidateYear !== undefined && Math.abs(targetYear - candidateYear) <= 1)
    ) {
      return { confidence: "high", reason: "title_year", score: 1 };
    }
    return {
      confidence: "medium",
      reason: "title_unverified",
      score: UNVERIFIED_EXACT_TITLE_SCORE,
    };
  }

  if (bestScore >= MEDIUM_MATCH_MIN_SCORE) {
    return { confidence: "medium", reason: "fuzzy", score: bestScore };
  }

  return { confidence: "rejected", reason: "low_score", score: bestScore };
}

export function scoreTitleMatch(queryTitle: string, candidateTitle: string): number {
  const normQuery = normalizeForComparison(queryTitle);
  const normCandidate = normalizeForComparison(candidateTitle);
  if (!normQuery || !normCandidate) return 0;

  if (normQuery === normCandidate) return 1;

  const querySequel = extractSequelSignature(normQuery);
  const candidateSequel = extractSequelSignature(normCandidate);
  if (querySequel !== candidateSequel) {
    return 0;
  }

  const rawQueryTokens = tokenizeNormalized(normQuery);
  const rawCandidateTokens = tokenizeNormalized(normCandidate);
  const queryTokens = new Set(tokenizeContentWords(normQuery));
  const candidateTokens = new Set(tokenizeContentWords(normCandidate));
  if (queryTokens.size === 0 || candidateTokens.size === 0) return 0;

  let overlap = 0;
  for (const token of queryTokens) {
    if (candidateTokens.has(token)) overlap++;
  }

  // Reject single-word collisions against multi-word titles (e.g. "Dexter" vs "Dexter: Resurrección" / "El Laboratorio de Dexter")
  if (overlap === 1 && Math.max(queryTokens.size, candidateTokens.size) > 1) {
    return 0;
  }

  const union = new Set([...queryTokens, ...candidateTokens]).size;
  const jaccard = union > 0 ? overlap / union : 0;
  const precision = overlap / candidateTokens.size;
  const recall = overlap / queryTokens.size;

  // Reject colon-appended spin-offs/subtitles when query has no colon and precision is weak
  if (
    !queryTitle.includes(":") &&
    candidateTitle.includes(":") &&
    precision < COLON_SUBTITLE_MIN_PRECISION
  ) {
    return 0;
  }

  const f1 = overlap > 0 ? (2 * precision * recall) / (precision + recall) : 0;

  const maxRawCount = Math.max(rawQueryTokens.length, rawCandidateTokens.length);
  const minRawCount = Math.min(rawQueryTokens.length, rawCandidateTokens.length);
  const tokenRatio = maxRawCount > 0 ? minRawCount / maxRawCount : 0;

  let blended = Math.max(jaccard, f1 * 0.9);
  if (
    overlap >= 2 &&
    tokenRatio >= CONTAINMENT_MIN_TOKEN_RATIO &&
    (hasWordBoundaryContainment(normCandidate, normQuery) ||
      hasWordBoundaryContainment(normQuery, normCandidate))
  ) {
    blended = Math.max(blended, 0.8);
  }

  blended = Math.min(0.95, blended);
  return blended >= MIN_TITLE_MATCH_SCORE ? Number(blended.toFixed(3)) : 0;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      return parsed > 0 ? parsed : undefined;
    }
  }
  return undefined;
}

function extractSeasonNumber(label: string | undefined, fallbackIndex: number): number | undefined {
  if (!label) return fallbackIndex + 1;
  const direct = parsePositiveInt(label);
  if (direct !== undefined) return direct;
  const match = label.match(/(\d+)/);
  return match ? Number.parseInt(match[1], 10) : fallbackIndex + 1;
}

function extractEpisodeCoordsFromLabel(
  episode: Episode,
): { season?: number; episode?: number } {
  const ctxSeason = parsePositiveInt(episode.context?.season);
  const ctxEpisode = parsePositiveInt(episode.context?.episode);
  if (ctxEpisode !== undefined) {
    return { season: ctxSeason, episode: ctxEpisode };
  }

  const raw = `${episode.numberEpisode ?? ""} ${episode.title ?? ""}`.trim();
  const sxeMatch = raw.match(/(\d+)\s*[xX]\s*(\d+)/);
  if (sxeMatch) {
    return {
      season: Number.parseInt(sxeMatch[1], 10),
      episode: Number.parseInt(sxeMatch[2], 10),
    };
  }

  const seMatch = raw.match(/s(\d+)\s*[-_ ]?\s*e(\d+)/i);
  if (seMatch) {
    return {
      season: Number.parseInt(seMatch[1], 10),
      episode: Number.parseInt(seMatch[2], 10),
    };
  }

  const hashMatch = episode.link?.match(/#s(\d+)-e(\d+)/i);
  if (hashMatch) {
    return {
      season: Number.parseInt(hashMatch[1], 10),
      episode: Number.parseInt(hashMatch[2], 10),
    };
  }

  const numMatch = (episode.numberEpisode ?? "").match(/(\d+)/);
  if (numMatch) {
    return { episode: Number.parseInt(numMatch[1], 10) };
  }

  return {};
}

export function findEpisodeInSeasons(
  seasons: Season[] | undefined,
  season: number,
  episode: number,
): Episode | null {
  if (!seasons || seasons.length === 0) return null;

  for (let i = 0; i < seasons.length; i++) {
    const group = seasons[i];
    const groupSeason = extractSeasonNumber(group.season, i);
    for (const ep of group.episodes ?? []) {
      const coords = extractEpisodeCoordsFromLabel(ep);
      const effectiveSeason = coords.season ?? groupSeason;
      if (effectiveSeason === season && coords.episode === episode) {
        return ep;
      }
    }
  }

  return null;
}

function normalizeRequestedMediaType(
  type: AlternateContentTypeInput | undefined,
  hasEpisodeCoords: boolean,
): MediaType | undefined {
  if (type === "movie" || type === "pelicula") return "movie";
  if (type === "serie") return "serie";
  if (type === "anime") return hasEpisodeCoords ? "serie" : undefined;
  return hasEpisodeCoords ? "serie" : undefined;
}

function isCompatibleItemType(
  item: MediaItem,
  expectedType: MediaType | undefined,
): boolean {
  if (!expectedType || !item.type) return true;
  return item.type === expectedType;
}

function getDefaultDeps(): Required<Omit<CrossProviderDeps, "resolveCustomSource">> {
  return {
    getAvailableProviders: () => DriverRegistry.getAvailableProviders(),
    resolveDriver: (providerId: string) => DriverRegistry.resolveDriverForContent(providerId),
  };
}

export async function findAlternateProviders(
  input: FindAlternateProvidersInput,
  deps: CrossProviderDeps = {},
): Promise<FindAlternateProvidersResult> {
  const query = cleanSearchTitle(input.searchQuery ?? input.title);
  const matchTitle = cleanSearchTitle(input.title);
  if (!query) {
    return { query: "", alternatives: [] };
  }

  const resolvedDeps = { ...getDefaultDeps(), ...deps };
  const hasEpisodeCoords =
    parsePositiveInt(input.season) !== undefined ||
    parsePositiveInt(input.episode) !== undefined;
  const expectedType = normalizeRequestedMediaType(input.type, hasEpisodeCoords);
  const excludeProvider = input.excludeProvider?.trim().toLowerCase();
  const timeoutMs = input.perProviderTimeoutMs ?? DEFAULT_PER_PROVIDER_TIMEOUT_MS;

  const candidateProviders = buildProviderInfoList(resolvedDeps.getAvailableProviders()).filter(
    (p) => {
      if (!p.enabled) return false;
      if (excludeProvider && p.id.toLowerCase() === excludeProvider) return false;
      if (expectedType === "movie" && !p.supportsMovies) return false;
      if (expectedType === "serie" && !p.supportsSeries) return false;
      return true;
    },
  );

  const settled = await Promise.allSettled(
    candidateProviders.map(async (providerInfo): Promise<AlternateProviderMatch | null> => {
      const driver = resolvedDeps.resolveDriver(providerInfo.id);
      const res = await withTimeout(
        driver.getAll({ search: query, pageNumber: 1 }),
        timeoutMs,
        new Error(`Timeout searching provider ${providerInfo.id}`),
      );
      const movies = res?.movies ?? [];
      if (movies.length === 0) return null;

      let bestItem: MediaItem | null = null;
      let bestScore = 0;
      let bestClassification: MatchClassification | undefined;
      const strictMode =
        input.year !== undefined ||
        input.imdbId !== undefined ||
        input.tmdbId !== undefined ||
        input.originalTitle !== undefined ||
        (input.alternativeTitles !== undefined && input.alternativeTitles.length > 0);

      for (const item of movies) {
        if (!item.link || !item.title) continue;
        if (!isCompatibleItemType(item, expectedType)) continue;

        if (strictMode) {
          const classification = classifyProviderMatch(
            {
              title: matchTitle,
              originalTitle: input.originalTitle,
              alternativeTitles: input.alternativeTitles,
              year: input.year,
              type: expectedType,
              imdbId: input.imdbId,
              tmdbId: input.tmdbId,
            },
            {
              title: item.title,
              year: item.year,
              type: item.type ?? expectedType,
              context: item.context ?? null,
            },
          );
          if (classification.confidence === "rejected") continue;
          const incomingPriority = getMatchPriority(classification);
          const bestPriority = bestClassification ? getMatchPriority(bestClassification) : -1;
          if (
            !bestClassification ||
            incomingPriority > bestPriority ||
            (incomingPriority === bestPriority && classification.score > bestScore)
          ) {
            bestScore = classification.score;
            bestItem = item;
            bestClassification = classification;
          }
        } else {
          const score = scoreTitleMatch(query, item.title);
          if (score > bestScore) {
            bestScore = score;
            bestItem = item;
          }
        }
      }

      if (!bestItem || (!strictMode && bestScore < MIN_TITLE_MATCH_SCORE)) return null;

      return {
        provider: providerInfo.id,
        providerName: providerInfo.name,
        title: bestItem.title,
        link: bestItem.link,
        image: bestItem.image || null,
        year: bestItem.year || null,
        type: bestItem.type ?? expectedType ?? null,
        context: bestItem.context ?? null,
        score: bestScore,
        ...(bestClassification
          ? {
              confidence: bestClassification.confidence,
              matchReason: bestClassification.reason,
            }
          : {}),
      };
    }),
  );

  const alternatives: AlternateProviderMatch[] = [];
  for (const entry of settled) {
    if (entry.status === "fulfilled" && entry.value) {
      alternatives.push(entry.value);
    }
  }

  alternatives.sort((a, b) => b.score - a.score);

  return { query, alternatives };
}

export async function resolveAlternateStream(
  input: ResolveAlternateStreamInput,
  deps: CrossProviderDeps = {},
): Promise<Url> {
  if (input.provider.startsWith("custom:")) {
    const sourceId = input.provider.slice("custom:".length).trim();
    const resolveCustom = deps.resolveCustomSource ?? resolveCustomSourceStream;
    return resolveCustom(sourceId);
  }

  if (input.provider.startsWith("stremio:")) {
    const rawUrl =
      (typeof input.detailContext?.stremioUrl === "string" && input.detailContext.stremioUrl) ||
      (typeof input.params?.stremioUrl === "string" && input.params.stremioUrl) ||
      input.link;
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl.trim())) {
      throw new Error(`Enlace HTTP inválido para el addon ${input.provider}`);
    }
    const validation = validatePublicAddonUrl(rawUrl.trim());
    if (!validation.ok) {
      throw new Error(`Enlace bloqueado para el addon ${input.provider}: ${validation.error}`);
    }
    const rawHeaders =
      (input.detailContext?.stremioHeaders as Record<string, string> | undefined) ??
      (input.params?.stremioHeaders as Record<string, string> | undefined) ??
      {};
    const referer =
      (typeof input.detailContext?.stremioReferer === "string" && input.detailContext.stremioReferer) ||
      (typeof input.params?.stremioReferer === "string" && input.params.stremioReferer) ||
      rawHeaders.Referer ||
      rawHeaders.referer ||
      undefined;
    const mediaType =
      input.detailContext?.mediaType === "mp4" || input.params?.mediaType === "mp4"
        ? "mp4"
        : "hls";

    return toProxiedStremioUrl({
      url: rawUrl.trim(),
      mediaType,
      referer,
      headers: rawHeaders,
    });
  }

  const resolvedDeps = { ...getDefaultDeps(), ...deps };
  const driver = resolvedDeps.resolveDriver(input.provider);

  const season = parsePositiveInt(input.season);
  const episode = parsePositiveInt(input.episode);

  let targetLink = input.link;
  let mergedContext: Record<string, unknown> = {
    ...input.detailContext,
    provider: input.provider,
  };

  if (season !== undefined && episode !== undefined) {
    const detail = await driver.getDetail(input.link);
    const matchedEpisode = findEpisodeInSeasons(detail?.episodes, season, episode);
    if (!matchedEpisode) {
      throw new AlternateEpisodeNotFoundError(driver.name || input.provider, season, episode);
    }

    targetLink = matchedEpisode.link;
    mergedContext = {
      ...detail?.context,
      ...input.detailContext,
      ...matchedEpisode.context,
      season,
      episode,
      provider: input.provider,
    };
  }

  const mergedParams: Record<string, unknown> = {
    ...input.params,
    ...mergedContext,
  };
  const effectiveLanguage =
    input.language ??
    (typeof mergedParams.lang === "string" ? mergedParams.lang : undefined);

  const options: GetUrlOptions = {
    ...(season !== undefined ? { season } : {}),
    ...(episode !== undefined ? { episode } : {}),
    ...(effectiveLanguage ? { language: effectiveLanguage } : {}),
    ...(input.serverId ? { serverId: input.serverId } : {}),
    detailContext: mergedContext,
    params: mergedParams,
  };

  return await driver.getUrl(targetLink, options);
}
