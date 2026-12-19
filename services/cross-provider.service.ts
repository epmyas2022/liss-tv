import { DriverRegistry } from "@/drivers/registry";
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
}

export interface FindAlternateProvidersInput {
  title: string;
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

function tokenizeNormalized(normalized: string): string[] {
  return normalized.split(" ").filter((token) => token.length > 1 || /^\d+$/.test(token));
}

function hasWordBoundaryContainment(haystack: string, needle: string): boolean {
  if (needle.length < 4) return false;
  const paddedHaystack = ` ${haystack} `;
  return paddedHaystack.includes(` ${needle} `);
}

export function scoreTitleMatch(queryTitle: string, candidateTitle: string): number {
  const normQuery = normalizeForComparison(queryTitle);
  const normCandidate = normalizeForComparison(candidateTitle);
  if (!normQuery || !normCandidate) return 0;

  if (normQuery === normCandidate) return 1;
  if (
    hasWordBoundaryContainment(normCandidate, normQuery) ||
    hasWordBoundaryContainment(normQuery, normCandidate)
  ) {
    return 0.85;
  }

  const queryTokens = new Set(tokenizeNormalized(normQuery));
  const candidateTokens = new Set(tokenizeNormalized(normCandidate));
  if (queryTokens.size === 0 || candidateTokens.size === 0) return 0;

  let overlap = 0;
  for (const token of queryTokens) {
    if (candidateTokens.has(token)) overlap++;
  }

  const union = new Set([...queryTokens, ...candidateTokens]).size;
  const jaccard = union > 0 ? overlap / union : 0;
  const recall = overlap / queryTokens.size;
  const blended = Math.max(jaccard, recall * 0.85);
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

function getDefaultDeps(): Required<CrossProviderDeps> {
  return {
    getAvailableProviders: () => DriverRegistry.getAvailableProviders(),
    resolveDriver: (providerId: string) => DriverRegistry.resolveDriverForContent(providerId),
  };
}

export async function findAlternateProviders(
  input: FindAlternateProvidersInput,
  deps: CrossProviderDeps = {},
): Promise<FindAlternateProvidersResult> {
  const query = cleanSearchTitle(input.title);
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

      for (const item of movies) {
        if (!item.link || !item.title) continue;
        if (!isCompatibleItemType(item, expectedType)) continue;

        const score = scoreTitleMatch(query, item.title);
        if (score > bestScore) {
          bestScore = score;
          bestItem = item;
        }
      }

      if (!bestItem || bestScore < MIN_TITLE_MATCH_SCORE) return null;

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
