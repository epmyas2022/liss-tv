import { DriverRegistry } from "@/drivers/registry";
import type { MediaType, Url } from "@/types/movie";
import { withTimeout } from "@/utils/utils";
import {
  classifyProviderMatch,
  findAlternateProviders,
  getMatchPriority,
  resolveAlternateStream,
  type AlternateProviderMatch,
  type CrossProviderDeps,
} from "./cross-provider.service";
import {
  getCachedTmdbSources,
  saveTmdbSources,
  type CachedTmdbSourceRecord,
} from "./tmdb-source-cache.store";
import {
  queryStremioAddonStreams,
  resolvePlayableStremioStream,
  type StremioClientDeps,
  type StremioResolvedStreamCandidate,
  type StremioStreamQuery,
} from "./stremio-addon.service";
import { getTmdbDetail, type TmdbRequestDeps } from "./tmdb.service";

export const TMDB_SOURCE_CACHE_VERSION = "v2";
const DEFAULT_DETAIL_VERIFY_TIMEOUT_MS = 4_000;
const MAX_STREMIO_ALTERNATIVES_PER_ADDON = 3;

export class TmdbNoPlayableSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TmdbNoPlayableSourceError";
  }
}

export interface TmdbSourceCacheAdapter {
  get(canonicalKey: string): CachedTmdbSourceRecord[] | null;
  set(canonicalKey: string, sources: CachedTmdbSourceRecord[]): void;
}

export interface TmdbResolverDeps extends CrossProviderDeps, TmdbRequestDeps {
  cache?: TmdbSourceCacheAdapter;
  detailVerifyTimeoutMs?: number;
  stremio?: StremioClientDeps;
  queryStremioStreams?: (target: StremioStreamQuery) => Promise<StremioResolvedStreamCandidate[]>;
  resolveStremioStream?: (target: StremioStreamQuery) => Promise<Url | null>;
}

export interface ResolveTmdbSourcesTarget {
  type: MediaType;
  tmdbId: number;
  title: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  year?: string;
  imdbId?: string;
  season?: number;
  episode?: number;
  includeStremio?: boolean;
  forceRefresh?: boolean;
}

export interface ResolveTmdbStreamInput {
  type: MediaType;
  tmdbId: number;
  season?: number;
  episode?: number;
  preferredProvider?: string;
  preferredLink?: string;
  language?: string;
  serverId?: string;
}

const DEFAULT_CACHE_ADAPTER: TmdbSourceCacheAdapter = {
  get: (key) => getCachedTmdbSources(key),
  set: (key, sources) => saveTmdbSources(key, sources),
};

function toCanonicalKey(type: MediaType, tmdbId: number): string {
  return `${TMDB_SOURCE_CACHE_VERSION}:${type}:${tmdbId}`;
}

function toCachedRecord(match: AlternateProviderMatch): CachedTmdbSourceRecord {
  return {
    provider: match.provider,
    providerName: match.providerName,
    link: match.link,
    title: match.title,
    year: match.year,
    image: match.image,
    confidence: match.confidence ?? "medium",
    matchReason: match.matchReason ?? "fuzzy",
    score: match.score,
    context: match.context,
  };
}

function fromCachedRecord(
  record: CachedTmdbSourceRecord,
  type: MediaType,
): AlternateProviderMatch {
  return {
    provider: record.provider,
    providerName: record.providerName,
    link: record.link,
    title: record.title,
    year: record.year,
    image: record.image,
    type,
    context: record.context,
    score: record.score,
    confidence: record.confidence,
    matchReason: record.matchReason,
  };
}

export function buildSearchQueries(target: {
  title: string;
  originalTitle?: string;
  alternativeTitles?: string[];
}): string[] {
  const seen = new Set<string>();
  const queries: string[] = [];

  const push = (raw: string | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(trimmed);
  };

  push(target.title);
  push(target.originalTitle);
  push(target.alternativeTitles?.[0]);
  if (target.title.includes(":")) {
    const shortTitle = target.title.split(":")[0]?.trim();
    if (shortTitle && shortTitle.length >= 3) {
      push(shortTitle);
    }
  }

  return queries;
}

function mergeMatchMaps(
  byProvider: Map<string, AlternateProviderMatch>,
  incoming: AlternateProviderMatch[],
): void {
  for (const match of incoming) {
    const existing = byProvider.get(match.provider);
    if (!existing) {
      byProvider.set(match.provider, match);
      continue;
    }
    const existingPriority = getMatchPriority(existing);
    const incomingPriority = getMatchPriority(match);
    if (
      incomingPriority > existingPriority ||
      (incomingPriority === existingPriority && match.score > existing.score)
    ) {
      byProvider.set(match.provider, match);
    }
  }
}

async function verifyUnverifiedMatches(
  byProvider: Map<string, AlternateProviderMatch>,
  target: ResolveTmdbSourcesTarget,
  deps: TmdbResolverDeps,
): Promise<void> {
  const candidates = Array.from(byProvider.values()).filter(
    (match) => match.confidence === "medium" && match.matchReason === "title_unverified",
  );
  if (candidates.length === 0) return;

  const resolveDriver =
    deps.resolveDriver ??
    ((providerId: string) => DriverRegistry.resolveDriverForContent(providerId));
  const timeoutMs = deps.detailVerifyTimeoutMs ?? DEFAULT_DETAIL_VERIFY_TIMEOUT_MS;

  await Promise.allSettled(
    candidates.map(async (match) => {
      try {
        const driver = resolveDriver(match.provider);
        const detail = await withTimeout(
          driver.getDetail(match.link),
          timeoutMs,
          new Error(`Timeout verifying detail for ${match.provider}`),
        );
        if (!detail) return;

        const mergedContext: Record<string, unknown> = {
          ...(match.context ?? {}),
          ...(detail.context ?? {}),
        };
        const classification = classifyProviderMatch(
          {
            title: target.title,
            originalTitle: target.originalTitle,
            alternativeTitles: target.alternativeTitles,
            year: target.year,
            type: target.type,
            imdbId: target.imdbId,
            tmdbId: target.tmdbId,
          },
          {
            title: detail.title?.trim() || match.title,
            year: detail.year || match.year || undefined,
            type: detail.type ?? match.type ?? target.type,
            context: mergedContext,
          },
        );

        if (classification.confidence === "rejected") {
          byProvider.delete(match.provider);
          return;
        }

        if (classification.confidence === "high") {
          byProvider.set(match.provider, {
            ...match,
            year: detail.year || match.year,
            context: Object.keys(mergedContext).length > 0 ? mergedContext : match.context,
            confidence: classification.confidence,
            matchReason: classification.reason,
            score: classification.score,
          });
        }
      } catch {
        // Non-fatal: keep candidate as medium (title_unverified) for manual selection
      }
    }),
  );
}

function mapStremioCandidatesToAlternatives(
  candidates: StremioResolvedStreamCandidate[],
  target: ResolveTmdbSourcesTarget,
): AlternateProviderMatch[] {
  const perAddonCounts = new Map<string, number>();
  const mapped: AlternateProviderMatch[] = [];

  for (const item of candidates) {
    const count = perAddonCounts.get(item.addonId) ?? 0;
    if (count >= MAX_STREMIO_ALTERNATIVES_PER_ADDON) continue;
    perAddonCounts.set(item.addonId, count + 1);

    const providerId = `stremio:${item.addonId}:${count + 1}`;
    mapped.push({
      provider: providerId,
      providerName: item.addonName,
      title: item.label,
      link: item.url,
      image: null,
      year: target.year ?? null,
      type: target.type,
      context: {
        provider: providerId,
        stremioUrl: item.url,
        stremioHeaders: item.headers,
        ...(item.referer ? { stremioReferer: item.referer } : {}),
        mediaType: item.mediaType,
      },
      score: 1,
      confidence: "high",
      matchReason: "imdb_id",
    });
  }

  return mapped;
}

async function fetchEphemeralStremioAlternatives(
  target: ResolveTmdbSourcesTarget,
  deps: TmdbResolverDeps,
): Promise<AlternateProviderMatch[]> {
  if (!target.imdbId) return [];
  if (
    target.type === "serie" &&
    (target.season === undefined || target.episode === undefined)
  ) {
    return [];
  }

  try {
    const queryFn =
      deps.queryStremioStreams ??
      ((q: StremioStreamQuery) => queryStremioAddonStreams(q, deps.stremio));
    const candidates = await queryFn({
      type: target.type,
      imdbId: target.imdbId,
      season: target.season,
      episode: target.episode,
    });
    return mapStremioCandidatesToAlternatives(candidates, target);
  } catch {
    return [];
  }
}

export async function resolveTmdbSources(
  target: ResolveTmdbSourcesTarget,
  deps: TmdbResolverDeps = {},
): Promise<AlternateProviderMatch[]> {
  const cache = deps.cache ?? DEFAULT_CACHE_ADAPTER;
  const canonicalKey = toCanonicalKey(target.type, target.tmdbId);

  let localSorted: AlternateProviderMatch[] | null = null;
  if (!target.forceRefresh) {
    const cached = cache.get(canonicalKey);
    if (cached !== null) {
      localSorted = cached.map((entry) => fromCachedRecord(entry, target.type));
    }
  }

  if (localSorted === null) {
    const queries = buildSearchQueries(target);
    const byProvider = new Map<string, AlternateProviderMatch>();

    for (const query of queries) {
      const result = await findAlternateProviders(
        {
          title: target.title,
          searchQuery: query,
          originalTitle: target.originalTitle,
          alternativeTitles: target.alternativeTitles,
          year: target.year,
          imdbId: target.imdbId,
          tmdbId: target.tmdbId,
          type: target.type,
        },
        deps,
      );
      mergeMatchMaps(byProvider, result.alternatives);
    }

    await verifyUnverifiedMatches(byProvider, target, deps);

    localSorted = Array.from(byProvider.values()).sort((a, b) => {
      const priorityDiff = getMatchPriority(b) - getMatchPriority(a);
      if (priorityDiff !== 0) return priorityDiff;
      return b.score - a.score;
    });

    cache.set(canonicalKey, localSorted.map(toCachedRecord));
  }

  if (target.includeStremio === false) {
    return localSorted;
  }

  const stremioAlternatives = await fetchEphemeralStremioAlternatives(target, deps);
  if (stremioAlternatives.length === 0) {
    return localSorted;
  }

  return [...localSorted, ...stremioAlternatives];
}

export async function resolveTmdbStream(
  input: ResolveTmdbStreamInput,
  deps: TmdbResolverDeps = {},
): Promise<Url> {
  if (input.preferredProvider && input.preferredLink) {
    return resolveAlternateStream(
      {
        provider: input.preferredProvider,
        link: input.preferredLink,
        season: input.season,
        episode: input.episode,
        language: input.language,
        serverId: input.serverId,
      },
      deps,
    );
  }

  const detail = await getTmdbDetail(input.type, input.tmdbId, deps);
  const imdbId =
    typeof detail.context?.imdbId === "string" && detail.context.imdbId.trim()
      ? detail.context.imdbId.trim()
      : undefined;

  const sources = await resolveTmdbSources(
    {
      type: input.type,
      tmdbId: input.tmdbId,
      title: detail.title ?? "",
      originalTitle: detail.context?.originalTitle as string | undefined,
      alternativeTitles: Array.isArray(detail.context?.alternativeTitles)
        ? (detail.context?.alternativeTitles as string[])
        : undefined,
      year: detail.year,
      imdbId,
      includeStremio: false,
    },
    deps,
  );

  // Only high-confidence local matches are attempted first.
  const highConfidence = sources.filter(
    (source) => source.confidence === "high" && !source.provider.startsWith("stremio:"),
  );

  const errors: string[] = [];
  for (const source of highConfidence) {
    try {
      const url = await resolveAlternateStream(
        {
          provider: source.provider,
          link: source.link,
          season: input.season,
          episode: input.episode,
          detailContext: source.context ?? undefined,
          language: input.language,
          serverId: input.serverId,
        },
        deps,
      );
      if (url?.url) {
        return url;
      }
      errors.push(`${source.provider}: empty stream`);
    } catch (err) {
      errors.push(`${source.provider}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Fallback to configured Stremio HTTP addons using canonical imdbId (+ S:E for series)
  if (imdbId) {
    try {
      const resolveStremio =
        deps.resolveStremioStream ??
        ((q: StremioStreamQuery) => resolvePlayableStremioStream(q, deps.stremio));
      const stremioUrl = await resolveStremio({
        type: input.type,
        imdbId,
        season: input.season,
        episode: input.episode,
      });
      if (stremioUrl?.url) {
        return stremioUrl;
      }
    } catch (err) {
      errors.push(`stremio: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (highConfidence.length === 0 && errors.length === 0) {
    throw new TmdbNoPlayableSourceError(
      `No se encontró una fuente verificada para "${detail.title ?? input.tmdbId}". Revisa "Otras fuentes" para confirmar manualmente.`,
    );
  }

  throw new TmdbNoPlayableSourceError(
    `Ninguna fuente verificada pudo reproducir "${detail.title ?? input.tmdbId}" (${errors.join("; ")})`,
  );
}
