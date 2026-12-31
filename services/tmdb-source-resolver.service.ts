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
  type FindAlternateProvidersInput,
  type FindAlternateProvidersResult,
} from "./cross-provider.service";
import {
  listCustomSources,
  type CustomSourceRecord,
  type CustomSourceTarget,
} from "./custom-source.store";
import { resolveCustomSourceStream } from "./custom-source.service";
import {
  recordPendingReview,
  type PendingReviewReason,
  type RecordPendingReviewInput,
} from "./pending-review.store";
import {
  getCachedTmdbSources,
  saveTmdbSources,
  type CachedTmdbSourceRecord,
} from "./tmdb-source-cache.store";
import {
  queryPlayableStremioAddonStreams,
  resolvePlayableStremioStream,
  type StremioClientDeps,
  type StremioResolvedStreamCandidate,
  type StremioStreamQuery,
} from "./stremio-addon.service";
import {
  getTmdbDetail,
  isTmdbConfigured,
  type TmdbRequestDeps,
} from "./tmdb.service";

export const TMDB_SOURCE_CACHE_VERSION = "v2";
const DEFAULT_DETAIL_VERIFY_TIMEOUT_MS = 4_000;
const DEFAULT_PER_PROVIDER_STREAM_TIMEOUT_MS = 10_000;
const MAX_STREMIO_ALTERNATIVES_PER_ADDON = 3;
const DEFAULT_STREMIO_POSTER_FALLBACK = "/logo-with-background.png";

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
  perProviderStreamTimeoutMs?: number;
  stremio?: StremioClientDeps;
  queryStremioStreams?: (target: StremioStreamQuery) => Promise<StremioResolvedStreamCandidate[]>;
  resolveStremioStream?: (target: StremioStreamQuery) => Promise<Url | null>;
  listCustomSources?: (target: CustomSourceTarget) => CustomSourceRecord[];
  resolveCustomSource?: (sourceId: string) => Promise<Url>;
  recordPendingReview?: (input: RecordPendingReviewInput) => void;
}

export interface ResolveTmdbSourcesTarget {
  type: MediaType;
  tmdbId: number;
  title: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  year?: string;
  imdbId?: string;
  image?: string;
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
  for (const altTitle of target.alternativeTitles ?? []) {
    push(altTitle);
  }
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
  fallbackImage?: string | null,
): AlternateProviderMatch[] {
  const perAddonCounts = new Map<string, number>();
  const mapped: AlternateProviderMatch[] = [];
  const resolvedImage =
    readStringField(target.image) ??
    readStringField(fallbackImage) ??
    DEFAULT_STREMIO_POSTER_FALLBACK;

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
      image: resolvedImage,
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
  fallbackImage?: string | null,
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
      ((q: StremioStreamQuery) => queryPlayableStremioAddonStreams(q, deps.stremio));
    const candidates = await queryFn({
      type: target.type,
      imdbId: target.imdbId,
      season: target.season,
      episode: target.episode,
    });
    return mapStremioCandidatesToAlternatives(candidates, target, fallbackImage);
  } catch {
    return [];
  }
}

function mapCustomSourcesToAlternatives(
  records: CustomSourceRecord[],
  target: {
    type: MediaType;
    tmdbId?: number;
    year?: string;
    imdbId?: string;
    image?: string;
  },
  fallbackImage?: string | null,
): AlternateProviderMatch[] {
  const resolvedImage =
    readStringField(target.image) ??
    readStringField(fallbackImage) ??
    DEFAULT_STREMIO_POSTER_FALLBACK;

  return records.map((record) => {
    const providerId = `custom:${record.id}`;
    const baseLabel = record.label || `${record.hostName} · ${record.language}`;
    const qualityTag =
      typeof record.maxQualityHeight === "number" && record.maxQualityHeight > 0
        ? `${record.maxQualityHeight}p`
        : null;
    const hasQualityAlready =
      qualityTag !== null && new RegExp(`\\b${qualityTag}\\b`, "i").test(baseLabel);
    const displayTitle =
      qualityTag && !hasQualityAlready ? `${qualityTag} · ${baseLabel}` : baseLabel;

    return {
      provider: providerId,
      providerName: `Mi fuente · ${record.hostName}`,
      title: displayTitle,
      link: record.sourceUrl,
      image: resolvedImage,
      year: target.year ?? null,
      type: target.type,
      context: {
        provider: providerId,
        customSourceId: record.id,
        hostName: record.hostName,
        language: record.language,
        ...(qualityTag ? { quality: qualityTag } : {}),
        type: target.type,
        ...(typeof target.tmdbId === "number" && target.tmdbId > 0
          ? { tmdbId: target.tmdbId }
          : {}),
        ...(target.year ? { year: target.year } : {}),
        ...(target.imdbId ? { imdbId: target.imdbId } : {}),
      },
      score: 1,
      confidence: "high",
      matchReason: "tmdb_id",
    };
  });
}

function listCustomAlternativesForTarget(
  target: {
    type: MediaType;
    tmdbId: number;
    year?: string;
    imdbId?: string;
    image?: string;
    season?: number;
    episode?: number;
  },
  deps: TmdbResolverDeps,
  fallbackImage?: string | null,
): AlternateProviderMatch[] {
  if (!Number.isInteger(target.tmdbId) || target.tmdbId <= 0) return [];
  if (
    target.type === "serie" &&
    (target.season === undefined || target.episode === undefined)
  ) {
    return [];
  }

  try {
    const listFn = deps.listCustomSources ?? listCustomSources;
    const records = listFn({
      mediaType: target.type,
      tmdbId: target.tmdbId,
      season: target.season,
      episode: target.episode,
    });
    return mapCustomSourcesToAlternatives(records, target, fallbackImage);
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

  const localPoster = localSorted.find((entry) => Boolean(entry.image))?.image ?? null;
  const customAlternatives = listCustomAlternativesForTarget(target, deps, localPoster);

  if (target.includeStremio === false) {
    return customAlternatives.length > 0
      ? [...customAlternatives, ...localSorted]
      : localSorted;
  }

  const stremioAlternatives = await fetchEphemeralStremioAlternatives(target, deps, localPoster);
  if (customAlternatives.length === 0 && stremioAlternatives.length === 0) {
    return localSorted;
  }

  return [...customAlternatives, ...localSorted, ...stremioAlternatives];
}

export async function resolveTmdbStream(
  input: ResolveTmdbStreamInput,
  deps: TmdbResolverDeps = {},
): Promise<Url> {
  if (
    input.preferredProvider &&
    (input.preferredLink || input.preferredProvider.startsWith("custom:"))
  ) {
    return resolveAlternateStream(
      {
        provider: input.preferredProvider,
        link: input.preferredLink ?? "",
        season: input.season,
        episode: input.episode,
        language: input.language,
        serverId: input.serverId,
      },
      deps,
    );
  }

  const perProviderTimeoutMs =
    deps.perProviderStreamTimeoutMs ?? DEFAULT_PER_PROVIDER_STREAM_TIMEOUT_MS;
  const errors: string[] = [];

  // Priority #1: user-curated custom sources saved for this exact TMDB title/episode
  const canQueryCustom =
    input.type === "movie" ||
    (typeof input.season === "number" &&
      input.season > 0 &&
      typeof input.episode === "number" &&
      input.episode > 0);
  if (canQueryCustom) {
    let customRecords: CustomSourceRecord[] = [];
    try {
      const listFn = deps.listCustomSources ?? listCustomSources;
      customRecords = listFn({
        mediaType: input.type,
        tmdbId: input.tmdbId,
        season: input.season,
        episode: input.episode,
      });
    } catch {
      customRecords = [];
    }

    const resolveCustom = deps.resolveCustomSource ?? resolveCustomSourceStream;
    for (const record of customRecords) {
      try {
        const customUrl = await withTimeout(
          resolveCustom(record.id),
          perProviderTimeoutMs,
          new Error(`timeout after ${perProviderTimeoutMs}ms`),
        );
        if (customUrl?.url) {
          return {
            ...customUrl,
            provider: customUrl.provider ?? `custom:${record.id}`,
          };
        }
        errors.push(`custom:${record.id}: empty stream`);
      } catch (err) {
        errors.push(
          `custom:${record.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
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

  // Only high-confidence local matches are attempted next.
  const highConfidence = sources.filter(
    (source) =>
      source.confidence === "high" &&
      !source.provider.startsWith("stremio:") &&
      !source.provider.startsWith("custom:"),
  );

  for (let i = 0; i < highConfidence.length; i++) {
    const source = highConfidence[i];
    const hasRemainingFallback = i < highConfidence.length - 1 || Boolean(imdbId);
    try {
      const resolvePromise = resolveAlternateStream(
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
      const url =
        hasRemainingFallback || deps.perProviderStreamTimeoutMs !== undefined
          ? await withTimeout(
              resolvePromise,
              perProviderTimeoutMs,
              new Error(`timeout after ${perProviderTimeoutMs}ms`),
            )
          : await resolvePromise;
      if (url?.url) {
        return {
          ...url,
          provider: url.provider ?? source.provider,
        };
      }
      errors.push(`${source.provider}: empty stream`);
    } catch (err) {
      errors.push(`${source.provider}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Neither a custom source nor any verified traditional provider succeeded.
  // Record for manual review BEFORE trying Stremio addon fallback (addons are fallback-only).
  if (canQueryCustom) {
    const traditionalCandidates = sources.filter(
      (source) =>
        !source.provider.startsWith("stremio:") &&
        !source.provider.startsWith("custom:"),
    );
    let reason: PendingReviewReason;
    let lastError: string;
    if (traditionalCandidates.length === 0) {
      reason = "no_traditional_sources";
      lastError =
        errors.length > 0
          ? errors.join("; ")
          : "Sin coincidencias en proveedores tradicionales";
    } else if (highConfidence.length === 0) {
      reason = "only_unverified_matches";
      const candidateNames = traditionalCandidates
        .map((c) => c.providerName || c.provider)
        .slice(0, 4)
        .join(", ");
      lastError = `Solo coincidencias similares sin verificar: ${candidateNames}`;
    } else {
      reason = "traditional_providers_failed";
      lastError = errors.join("; ") || "Todos los proveedores tradicionales fallaron";
    }

    const recordFn = deps.recordPendingReview ?? recordPendingReview;
    try {
      recordFn({
        mediaType: input.type,
        tmdbId: input.tmdbId,
        season: input.type === "serie" ? input.season : undefined,
        episode: input.type === "serie" ? input.episode : undefined,
        mediaTitle: detail.title?.trim() ?? "",
        mediaYear: detail.year?.trim() ?? "",
        posterUrl: detail.image?.trim() || detail.backgroundImage?.trim() || "",
        reason,
        lastError,
      });
    } catch (err) {
      console.warn(
        `[TmdbResolver] Failed to record pending review for ${input.type}:${input.tmdbId}:`,
        err,
      );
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
        return {
          ...stremioUrl,
          provider: stremioUrl.provider?.startsWith("stremio:")
            ? stremioUrl.provider
            : "stremio:fallback",
        };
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

function parsePositiveIntValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function readStringField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function readStringArrayField(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    .map((entry) => entry.trim());
  return items.length > 0 ? items : undefined;
}

async function hydrateTmdbMetadata(
  type: MediaType,
  tmdbId: number,
  deps: TmdbResolverDeps,
): Promise<{
  title?: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  year?: string;
  imdbId?: string;
  image?: string;
} | null> {
  if (!deps.fetchFn && !isTmdbConfigured()) return null;
  try {
    const detail = await getTmdbDetail(type, tmdbId, deps);
    return {
      title: readStringField(detail.title),
      originalTitle: readStringField(detail.context?.originalTitle),
      alternativeTitles: readStringArrayField(detail.context?.alternativeTitles),
      year: readStringField(detail.year),
      imdbId: readStringField(detail.context?.imdbId),
      image: readStringField(detail.image) ?? readStringField(detail.backgroundImage),
    };
  } catch {
    return null;
  }
}

export async function resolveAlternateProvidersForAction(
  input: FindAlternateProvidersInput,
  deps: TmdbResolverDeps = {},
): Promise<FindAlternateProvidersResult> {
  const parsedTmdbId = parsePositiveIntValue(input.tmdbId);
  const parsedSeason = parsePositiveIntValue(input.season);
  const parsedEpisode = parsePositiveIntValue(input.episode);

  if (
    parsedTmdbId &&
    (input.type === "movie" || input.type === "pelicula" || input.type === "serie")
  ) {
    const normalizedType: MediaType = input.type === "serie" ? "serie" : "movie";
    let imdbId = readStringField(input.imdbId);
    let year = input.year !== undefined ? String(input.year).trim() || undefined : undefined;
    let originalTitle = readStringField(input.originalTitle);
    let alternativeTitles = input.alternativeTitles;
    let title = input.title;
    let image: string | undefined;

    if (!imdbId || !year) {
      const hydrated = await hydrateTmdbMetadata(normalizedType, parsedTmdbId, deps);
      if (hydrated) {
        imdbId = imdbId ?? hydrated.imdbId;
        year = year ?? hydrated.year;
        originalTitle = originalTitle ?? hydrated.originalTitle;
        alternativeTitles =
          alternativeTitles && alternativeTitles.length > 0
            ? alternativeTitles
            : hydrated.alternativeTitles;
        image = hydrated.image;
        if (!title.trim() && hydrated.title) {
          title = hydrated.title;
        }
      }
    }

    const alternatives = await resolveTmdbSources(
      {
        type: normalizedType,
        tmdbId: parsedTmdbId,
        title,
        originalTitle,
        alternativeTitles,
        year,
        imdbId,
        ...(image ? { image } : {}),
        ...(parsedSeason ? { season: parsedSeason } : {}),
        ...(parsedEpisode ? { episode: parsedEpisode } : {}),
      },
      deps,
    );
    return { query: input.title, alternatives };
  }

  const localResult = await findAlternateProviders(input, deps);

  const normalizedType: MediaType | undefined =
    input.type === "serie" || parsedSeason !== undefined || parsedEpisode !== undefined
      ? "serie"
      : input.type === "movie" || input.type === "pelicula"
        ? "movie"
        : undefined;

  if (!normalizedType) {
    return localResult;
  }

  let imdbId = readStringField(input.imdbId);
  let year = input.year !== undefined ? String(input.year).trim() || undefined : undefined;
  let hydratedImage: string | undefined;
  let discoveredTmdbId: number | undefined;

  if (!imdbId) {
    const exactWithTmdbId = localResult.alternatives.find(
      (alt) => alt.score >= 0.9 && parsePositiveIntValue(alt.context?.tmdbId) !== undefined,
    );
    discoveredTmdbId = parsePositiveIntValue(exactWithTmdbId?.context?.tmdbId);
    if (discoveredTmdbId) {
      const hydrated = await hydrateTmdbMetadata(normalizedType, discoveredTmdbId, deps);
      if (hydrated) {
        imdbId = hydrated.imdbId;
        year = year ?? hydrated.year;
        hydratedImage = hydrated.image;
      }
    }
  }

  if (!imdbId) {
    return localResult;
  }

  const localPoster =
    hydratedImage ??
    localResult.alternatives.find((alt) => Boolean(alt.image))?.image ??
    null;

  const customAlternatives = discoveredTmdbId
    ? listCustomAlternativesForTarget(
        {
          type: normalizedType,
          tmdbId: discoveredTmdbId,
          year,
          ...(localPoster ? { image: localPoster } : {}),
          ...(parsedSeason ? { season: parsedSeason } : {}),
          ...(parsedEpisode ? { episode: parsedEpisode } : {}),
        },
        deps,
        localPoster,
      )
    : [];

  const stremioAlternatives = await fetchEphemeralStremioAlternatives(
    {
      type: normalizedType,
      tmdbId: discoveredTmdbId ?? 0,
      title: input.title,
      year,
      imdbId,
      ...(localPoster ? { image: localPoster } : {}),
      ...(parsedSeason ? { season: parsedSeason } : {}),
      ...(parsedEpisode ? { episode: parsedEpisode } : {}),
    },
    deps,
    localPoster,
  );

  if (customAlternatives.length === 0 && stremioAlternatives.length === 0) {
    return localResult;
  }

  return {
    query: localResult.query,
    alternatives: [...customAlternatives, ...localResult.alternatives, ...stremioAlternatives],
  };
}
