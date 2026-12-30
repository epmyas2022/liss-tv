import { DriverRegistry } from "@/drivers/registry";
import {
  AlternateEpisodeNotFoundError,
  buildProviderInfoList,
  resolveAlternateStream,
} from "@/services/cross-provider.service";
import {
  getTmdbCatalog,
  getTmdbDetail,
  isTmdbConfigured,
  parseTmdbLink,
  TMDB_PROVIDER_ID,
} from "@/services/tmdb.service";
import {
  CustomSourceError,
  resolveCustomSourceStream,
} from "@/services/custom-source.service";
import {
  resolveTmdbStream,
  TmdbNoPlayableSourceError,
} from "@/services/tmdb-source-resolver.service";
import { findProviderBySlugOrLink, get, getAny } from "@/services/movie.store";
import type { GetUrlOptions, MovieDriver, StoredMovie, Url } from "@/types/movie";
import { inferProviderFromLink } from "@/utils/utils";
import {
  asNonEmptyString,
  isPlainObject,
  V1ApiError,
  type V1CatalogResponse,
  type V1MediaDetail,
  type V1MediaItem,
  type V1ProviderInfo,
  type V1ProvidersResponse,
  type V1StreamResponse,
} from "@/utils/api-v1";

export const DEFAULT_PROVIDER_ID = "poseidonhd";
export const PROVIDER_COOKIE_NAME = "liss_provider";
const DEFAULT_STREAM_TIMEOUT_MS = 25_000;
const DEFAULT_STREAM_ATTEMPTS = 1;
const DEFAULT_STREAM_RETRY_DELAY_MS = 1_000;

export { buildProviderInfoList };

export interface V1CatalogDeps {
  getAvailableProviders?: () => { id: string; name: string }[];
  resolveDriver?: (providerId?: string) => MovieDriver;
  resolveCustomSource?: (sourceId: string) => Promise<Url>;
  getStored?: typeof get;
  getAnyStored?: typeof getAny;
  findProviderByLink?: typeof findProviderBySlugOrLink;
  inferProvider?: typeof inferProviderFromLink;
  streamTimeoutMs?: number;
  streamAttempts?: number;
  streamRetryDelayMs?: number;
}

function getDefaultDeps(): Required<Omit<V1CatalogDeps, "resolveCustomSource">> {
  return {
    getAvailableProviders: () => DriverRegistry.getAvailableProviders(),
    resolveDriver: (providerId?: string) => DriverRegistry.resolveDriverForContent(providerId),
    getStored: get,
    getAnyStored: getAny,
    findProviderByLink: findProviderBySlugOrLink,
    inferProvider: inferProviderFromLink,
    streamTimeoutMs: DEFAULT_STREAM_TIMEOUT_MS,
    streamAttempts: DEFAULT_STREAM_ATTEMPTS,
    streamRetryDelayMs: DEFAULT_STREAM_RETRY_DELAY_MS,
  };
}

function normalizeLegacyProviderId(providerId: string | undefined): string | undefined {
  if (!providerId) return undefined;
  const trimmed = providerId.trim();
  if (!trimmed) return undefined;
  if (trimmed === "sololatino") return "solo-latino";
  return trimmed;
}

function resolveExplicitEnabledCookie(
  providers: V1ProviderInfo[],
  cookieProvider?: string,
): string | undefined {
  const normalizedCookie = normalizeLegacyProviderId(cookieProvider);
  if (
    normalizedCookie &&
    providers.some((p) => p.id === normalizedCookie && p.enabled)
  ) {
    return normalizedCookie;
  }
  return undefined;
}

export function resolveActiveProvider(
  providers: V1ProviderInfo[],
  cookieProvider?: string,
): string {
  const explicitCookie = resolveExplicitEnabledCookie(providers, cookieProvider);
  if (explicitCookie) {
    return explicitCookie;
  }

  const defaultEnabled = providers.find(
    (p) => p.id === DEFAULT_PROVIDER_ID && p.enabled,
  );
  if (defaultEnabled) return defaultEnabled.id;

  const firstEnabled = providers.find((p) => p.enabled);
  return firstEnabled?.id ?? DEFAULT_PROVIDER_ID;
}

export function getProvidersPayload(
  cookieProvider?: string,
  deps: V1CatalogDeps = {},
): V1ProvidersResponse {
  const resolved = { ...getDefaultDeps(), ...deps };
  const providers = buildProviderInfoList(resolved.getAvailableProviders());
  const activeProvider = resolveActiveProvider(providers, cookieProvider);
  return {
    activeProvider,
    providers,
  };
}

function assertKnownProviderIfExplicit(
  explicitProvider: string | undefined,
  providers: V1ProviderInfo[],
): string | undefined {
  const normalized = normalizeLegacyProviderId(explicitProvider);
  if (!normalized) return undefined;
  const matched = providers.find((p) => p.id === normalized);
  if (!matched) {
    throw new V1ApiError(
      404,
      "NOT_FOUND",
      `Proveedor no encontrado: ${normalized}`,
    );
  }
  return matched.id;
}

function normalizeCatalogFilter(
  providerId: string,
  filter?: string,
  search?: string,
): string | undefined {
  if (search) return undefined;
  const trimmed = filter?.trim();
  if (!trimmed) return undefined;

  const lower = trimmed.toLowerCase();
  if (lower === "home") return undefined;

  if (
    providerId === "serieslan" &&
    (lower === "peliculas" ||
      lower === "movies" ||
      lower === "movie" ||
      lower === "pelicula")
  ) {
    return "movies";
  }

  if (
    providerId === "gnula" &&
    (lower === "movies" || lower === "movie" || lower === "pelicula")
  ) {
    return "peliculas";
  }

  return trimmed;
}

function coerceString(value: unknown, fallback = ""): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

function coerceNullableString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function coercePlainContext(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null;
}

function mapMediaItem(item: {
  id?: unknown;
  link: unknown;
  image?: unknown;
  rating?: unknown;
  title?: unknown;
  year?: unknown;
  type?: unknown;
  provider?: unknown;
  context?: unknown;
}, fallbackProvider: string): V1MediaItem {
  const itemProvider = asNonEmptyString(item.provider);
  return {
    id: coerceNullableString(item.id),
    link: coerceString(item.link),
    image: coerceString(item.image),
    rating: coerceString(item.rating),
    title: coerceString(item.title),
    year: coerceString(item.year),
    type: item.type === "movie" || item.type === "serie" ? item.type : null,
    provider: itemProvider || fallbackProvider,
    context: coercePlainContext(item.context),
  };
}

function extractHttpStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const record = err as { status?: unknown; statusCode?: unknown; message?: unknown };
  if (typeof record.status === "number") return record.status;
  if (typeof record.statusCode === "number") return record.statusCode;
  if (typeof record.message === "string") {
    const match = record.message.match(/\b(?:with status|HTTP(?: status)?)\s+(\d{3})\b/i);
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

export async function getCatalogPayload(
  params: {
    provider?: string;
    filter?: string;
    search?: string;
    page: number;
    cookieProvider?: string;
  },
  deps: V1CatalogDeps = {},
): Promise<V1CatalogResponse> {
  const resolved = { ...getDefaultDeps(), ...deps };
  if (!deps.resolveDriver && isTmdbConfigured()) {
    const tmdbCatalog = await getTmdbCatalog({
      search: asNonEmptyString(params.search),
      filter: params.filter,
      page: params.page,
    });
    return {
      provider: TMDB_PROVIDER_ID,
      lastPageNumber: tmdbCatalog.lastPageNumber ?? 1,
      hasMore: tmdbCatalog.hasMore ?? params.page < (tmdbCatalog.lastPageNumber ?? 1),
      items: (tmdbCatalog.movies ?? []).map((item) =>
        mapMediaItem(item, TMDB_PROVIDER_ID),
      ),
    };
  }

  const providers = buildProviderInfoList(resolved.getAvailableProviders());
  const explicitProvider = assertKnownProviderIfExplicit(
    asNonEmptyString(params.provider),
    providers,
  );
  const providerId =
    explicitProvider ?? resolveActiveProvider(providers, params.cookieProvider);

  const normalizedSearch = asNonEmptyString(params.search);
  const normalizedFilter = normalizeCatalogFilter(
    providerId,
    params.filter,
    normalizedSearch,
  );

  const driver = resolved.resolveDriver(providerId);

  let result;
  try {
    result = await driver.getAll({
      search: normalizedSearch,
      slug: normalizedFilter,
      pageNumber: params.page,
    });
  } catch (err) {
    const status = extractHttpStatus(err);
    if (status === 404) {
      throw new V1ApiError(404, "NOT_FOUND", "Catálogo no encontrado");
    }
    const message =
      err instanceof Error && err.message
        ? err.message
        : `Error al consultar el catálogo en ${providerId}`;
    throw new V1ApiError(502, "UPSTREAM_ERROR", message);
  }

  if (!result) {
    throw new V1ApiError(
      502,
      "UPSTREAM_ERROR",
      `El proveedor ${providerId} no respondió al consultar el catálogo`,
    );
  }

  const lastPageNumber = result.lastPageNumber ?? 1;
  const hasMore =
    typeof result.hasMore === "boolean"
      ? result.hasMore
      : params.page < lastPageNumber;

  return {
    provider: providerId,
    lastPageNumber,
    hasMore,
    items: (result.movies ?? []).map((item) => mapMediaItem(item, providerId)),
  };
}

function mapDetailResponse(
  link: string,
  providerId: string,
  detail: Omit<StoredMovie, "link" | "updatedAt"> & { updatedAt?: string },
): V1MediaDetail {
  const seasons = (Array.isArray(detail.episodes) ? detail.episodes : []).map((season) => ({
    season: coerceString(season.season, "1"),
    episodes: (Array.isArray(season.episodes) ? season.episodes : []).map((ep) => ({
      link: coerceString(ep.link),
      title: coerceString(ep.title),
      image: coerceString(ep.image),
      numberEpisode: coerceString(ep.numberEpisode, "1"),
      caption: coerceString(ep.caption),
      context: coercePlainContext(ep.context),
    })),
  }));

  const resolvedType =
    detail.type === "movie" || detail.type === "serie"
      ? detail.type
      : seasons.length > 0 || link.toLowerCase().includes("serie")
        ? "serie"
        : "movie";

  const tags = Array.isArray(detail.tags)
    ? detail.tags
        .map((tag) => coerceString(tag).trim())
        .filter((tag) => tag.length > 0)
    : [];

  return {
    link,
    title: coerceNullableString(detail.title),
    image: coerceNullableString(detail.image),
    backgroundImage: coerceNullableString(detail.backgroundImage),
    rating: coerceNullableString(detail.rating),
    year: coerceNullableString(detail.year),
    duration: coerceNullableString(detail.duration),
    tags,
    caption: coerceNullableString(detail.caption),
    movieUrl: coerceNullableString(detail.movieUrl),
    updatedAt: asNonEmptyString(detail.updatedAt) ?? new Date().toISOString(),
    type: resolvedType,
    provider: asNonEmptyString(detail.provider) || providerId,
    context: coercePlainContext(detail.context),
    episodes: seasons,
  };
}

export async function getDetailPayload(
  params: {
    link: string;
    provider?: string;
    cookieProvider?: string;
  },
  deps: V1CatalogDeps = {},
): Promise<V1MediaDetail> {
  const tmdbTarget = parseTmdbLink(params.link);
  if (tmdbTarget && !deps.resolveDriver && isTmdbConfigured()) {
    const tmdbDetail = await getTmdbDetail(tmdbTarget.type, tmdbTarget.tmdbId);
    return mapDetailResponse(params.link, TMDB_PROVIDER_ID, tmdbDetail);
  }

  const resolved = { ...getDefaultDeps(), ...deps };
  const providers = buildProviderInfoList(resolved.getAvailableProviders());
  const explicitProvider = assertKnownProviderIfExplicit(
    asNonEmptyString(params.provider),
    providers,
  );

  const isRegistered = (id: string | undefined): id is string =>
    Boolean(id && providers.some((p) => p.id === id));

  const explicitCookieProvider = resolveExplicitEnabledCookie(
    providers,
    params.cookieProvider,
  );
  const inferred = normalizeLegacyProviderId(resolved.inferProvider(params.link));
  const cachedProvider = normalizeLegacyProviderId(
    resolved.findProviderByLink(params.link),
  );

  const providerId =
    explicitProvider ??
    explicitCookieProvider ??
    (isRegistered(inferred) ? inferred : undefined) ??
    (isRegistered(cachedProvider) ? cachedProvider : undefined) ??
    resolveActiveProvider(providers, params.cookieProvider);

  const driver = resolved.resolveDriver(providerId);

  let detail: Omit<StoredMovie, "link" | "updatedAt"> | undefined;
  try {
    detail = await driver.getDetail(params.link);
  } catch (err) {
    const status = extractHttpStatus(err);
    if (status === 404) {
      throw new V1ApiError(404, "NOT_FOUND", "Título no encontrado");
    }
    const message =
      err instanceof Error && err.message
        ? err.message
        : `Error al obtener el detalle en ${providerId}`;
    throw new V1ApiError(502, "UPSTREAM_ERROR", message);
  }

  if (!detail) {
    throw new V1ApiError(404, "NOT_FOUND", "Título no encontrado");
  }

  return mapDetailResponse(params.link, providerId, detail);
}

class StreamTimeoutError extends Error {
  constructor(message = "Error al obtener la URL del video") {
    super(message);
    this.name = "StreamTimeoutError";
  }
}

function classifyStreamError(err: unknown): V1ApiError {
  if (err instanceof V1ApiError) return err;

  const status = extractHttpStatus(err);
  const message =
    err instanceof Error && err.message
      ? err.message
      : "Error al resolver la fuente de reproducción";

  if (status === 404) {
    return new V1ApiError(404, "NOT_FOUND", "Título o episodio no encontrado");
  }

  const lower = message.toLowerCase();
  const isTimeoutOrNetwork =
    err instanceof StreamTimeoutError ||
    lower.includes("error al obtener la url del video") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    lower.includes("fetch failed") ||
    lower.includes("network request failed") ||
    (status !== undefined && status >= 400);

  if (isTimeoutOrNetwork) {
    return new V1ApiError(502, "UPSTREAM_ERROR", message);
  }

  const isStreamUnavailable =
    lower.includes("no streaming") ||
    lower.includes("no servers") ||
    lower.includes("no playable") ||
    lower.includes("could not extract") ||
    lower.includes("failed to extract player tokens") ||
    lower.includes("missing cryptographic keys") ||
    lower.includes("failed to parse datalink") ||
    lower.includes("no player embed") ||
    lower.includes("no video embed") ||
    lower.includes("no .m3u8") ||
    lower.includes("no datalink") ||
    lower.includes("unable to locate") ||
    lower.includes("not found in") ||
    lower.includes("invalid episode link") ||
    lower.includes("could not resolve");

  if (isStreamUnavailable) {
    return new V1ApiError(
      422,
      "STREAM_UNAVAILABLE",
      "No se pudo resolver ninguna fuente reproducible",
    );
  }

  return new V1ApiError(502, "UPSTREAM_ERROR", message);
}

async function executeWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  error: Error,
): Promise<T> {
  if (ms <= 0) {
    throw error;
  }
  let timeoutId: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<T>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(error);
    }, ms);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

function mapCustomSourceErrorToV1ApiError(err: CustomSourceError): V1ApiError {
  if (err.statusCode === 404) {
    return new V1ApiError(404, "NOT_FOUND", err.message);
  }
  if (err.statusCode === 400) {
    return new V1ApiError(400, "INVALID_REQUEST", err.message);
  }
  return new V1ApiError(422, "STREAM_UNAVAILABLE", err.message);
}

export async function getStreamPayload(
  input: {
    link: string;
    provider?: string;
    season?: string | number;
    episode?: string | number;
    language?: string;
    serverId?: string;
    detailContext?: Record<string, unknown>;
    params?: Record<string, unknown>;
    cookieProvider?: string;
    resolveEpisodeFromDetail?: boolean;
  },
  deps: V1CatalogDeps = {},
): Promise<V1StreamResponse> {
  const explicitProviderHint =
    asNonEmptyString(input.provider) ??
    asNonEmptyString(input.params?.provider) ??
    asNonEmptyString(input.detailContext?.provider);

  if (explicitProviderHint?.startsWith("custom:")) {
    const sourceId = explicitProviderHint.slice("custom:".length).trim();
    const resolveCustom = deps.resolveCustomSource ?? resolveCustomSourceStream;
    try {
      const streamResult = await executeWithTimeout(
        resolveCustom(sourceId),
        deps.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS,
        new V1ApiError(504, "UPSTREAM_ERROR", "Tiempo agotado al obtener el video"),
      );
      const primaryUrl = asNonEmptyString(streamResult.url);
      if (!primaryUrl) {
        throw new V1ApiError(
          422,
          "STREAM_UNAVAILABLE",
          "No se pudo resolver ninguna fuente reproducible",
        );
      }
      return {
        url: primaryUrl,
        fallbackUrl: asNonEmptyString(streamResult.fallbackUrl) ?? null,
        headers: streamResult.headers ?? {},
        directSegments: Boolean(streamResult.directSegments),
        referer: asNonEmptyString(streamResult.referer) ?? null,
      };
    } catch (err) {
      if (err instanceof V1ApiError) throw err;
      if (err instanceof CustomSourceError) {
        throw mapCustomSourceErrorToV1ApiError(err);
      }
      throw new V1ApiError(
        422,
        "STREAM_UNAVAILABLE",
        err instanceof Error ? err.message : "No se pudo resolver la fuente personalizada",
      );
    }
  }

  const tmdbTarget = parseTmdbLink(input.link);
  if (tmdbTarget && !deps.resolveDriver && isTmdbConfigured()) {
    const hashMatch = input.link.match(/#s(\d+)-e(\d+)/i);
    const seasonRaw =
      input.season ??
      input.detailContext?.season ??
      input.params?.season ??
      hashMatch?.[1];
    const episodeRaw =
      input.episode ??
      input.detailContext?.episode ??
      input.params?.episode ??
      hashMatch?.[2];
    const season = seasonRaw !== undefined ? Number(seasonRaw) : undefined;
    const episode = episodeRaw !== undefined ? Number(episodeRaw) : undefined;
    try {
      const source = await executeWithTimeout(
        resolveTmdbStream({
          type: tmdbTarget.type,
          tmdbId: tmdbTarget.tmdbId,
          ...(season !== undefined && Number.isFinite(season) ? { season } : {}),
          ...(episode !== undefined && Number.isFinite(episode) ? { episode } : {}),
          preferredProvider:
            asNonEmptyString(input.params?.preferredProvider) ??
            asNonEmptyString(input.detailContext?.preferredProvider),
          preferredLink:
            asNonEmptyString(input.params?.preferredLink) ??
            asNonEmptyString(input.detailContext?.preferredLink),
          language: input.language,
          serverId: input.serverId,
        }),
        deps.streamTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS,
        new V1ApiError(504, "UPSTREAM_ERROR", "Tiempo agotado al obtener el video"),
      );
      if (!source.url) {
        throw new V1ApiError(422, "STREAM_UNAVAILABLE", "No se pudo resolver ninguna fuente reproducible");
      }
      return {
        url: source.url,
        fallbackUrl: source.fallbackUrl ?? null,
        headers: source.headers ?? {},
        directSegments: Boolean(source.directSegments),
        referer: source.referer ?? source.headers?.Referer ?? null,
      };
    } catch (err) {
      if (err instanceof V1ApiError) throw err;
      if (err instanceof CustomSourceError) {
        throw mapCustomSourceErrorToV1ApiError(err);
      }
      if (err instanceof TmdbNoPlayableSourceError) {
        throw new V1ApiError(422, "STREAM_UNAVAILABLE", err.message);
      }
      throw new V1ApiError(
        502,
        "UPSTREAM_ERROR",
        err instanceof Error ? err.message : "Error al resolver el video",
      );
    }
  }

  const resolved = { ...getDefaultDeps(), ...deps };
  const providers = buildProviderInfoList(resolved.getAvailableProviders());

  if (explicitProviderHint?.startsWith("stremio:")) {
    let streamResult: Url;
    try {
      streamResult = await resolveAlternateStream({
        provider: explicitProviderHint,
        link: input.link,
        season: input.season,
        episode: input.episode,
        detailContext: input.detailContext,
        params: input.params,
        language: input.language,
        serverId: input.serverId,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Enlace de addon Stremio inválido";
      throw new V1ApiError(400, "INVALID_REQUEST", message);
    }

    const primaryUrl = asNonEmptyString(streamResult.url);
    if (!primaryUrl) {
      throw new V1ApiError(
        422,
        "STREAM_UNAVAILABLE",
        "No se pudo resolver ninguna fuente reproducible",
      );
    }

    const headers: Record<string, string> = {};
    if (streamResult.headers && typeof streamResult.headers === "object") {
      for (const [key, value] of Object.entries(streamResult.headers)) {
        if (typeof value === "string" && value.trim().length > 0) {
          headers[key] = value;
        }
      }
    }

    const headerReferer = Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "referer",
    )?.[1];

    return {
      url: primaryUrl,
      fallbackUrl: asNonEmptyString(streamResult.fallbackUrl) ?? null,
      headers,
      directSegments: Boolean(streamResult.directSegments),
      referer: asNonEmptyString(streamResult.referer) ?? asNonEmptyString(headerReferer) ?? null,
    };
  }

  const validatedExplicitProvider = assertKnownProviderIfExplicit(
    explicitProviderHint,
    providers,
  );

  const explicitCookieProvider = resolveExplicitEnabledCookie(
    providers,
    input.cookieProvider,
  );

  const stored = validatedExplicitProvider
    ? resolved.getStored(validatedExplicitProvider, input.link)
    : explicitCookieProvider
      ? resolved.getStored(explicitCookieProvider, input.link)
      : resolved.getAnyStored(input.link);

  const isRegistered = (id: string | undefined): id is string =>
    Boolean(id && providers.some((p) => p.id === id));

  const storedProvider = normalizeLegacyProviderId(stored?.provider);
  const inferredProvider = normalizeLegacyProviderId(
    resolved.inferProvider(input.link, input.detailContext || input.params),
  );
  const cachedLookupProvider = normalizeLegacyProviderId(
    resolved.findProviderByLink(input.link),
  );

  const providerId =
    validatedExplicitProvider ??
    (isRegistered(storedProvider) ? storedProvider : undefined) ??
    explicitCookieProvider ??
    (isRegistered(inferredProvider) ? inferredProvider : undefined) ??
    (isRegistered(cachedLookupProvider) ? cachedLookupProvider : undefined) ??
    resolveActiveProvider(providers, input.cookieProvider);

  const mergedParams: Record<string, unknown> = {
    ...stored?.context,
    ...input.params,
    provider: providerId,
  };
  if (input.language && mergedParams.lang === undefined) {
    mergedParams.lang = input.language;
  }

  const resolvedSeason =
    input.season ??
    (typeof input.params?.season === "string" || typeof input.params?.season === "number"
      ? input.params.season
      : undefined) ??
    (typeof input.detailContext?.season === "string" ||
    typeof input.detailContext?.season === "number"
      ? input.detailContext.season
      : undefined);

  const resolvedEpisode =
    input.episode ??
    (typeof input.params?.episode === "string" || typeof input.params?.episode === "number"
      ? input.params.episode
      : undefined) ??
    (typeof input.detailContext?.episode === "string" ||
    typeof input.detailContext?.episode === "number"
      ? input.detailContext.episode
      : undefined);

  const mergedOptions: GetUrlOptions = {
    ...(input.serverId ? { serverId: input.serverId } : {}),
    ...(input.language ? { language: input.language } : {}),
    ...(resolvedSeason !== undefined ? { season: resolvedSeason } : {}),
    ...(resolvedEpisode !== undefined ? { episode: resolvedEpisode } : {}),
    detailContext: {
      ...stored?.context,
      ...input.detailContext,
      provider: providerId,
    },
    params: mergedParams,
  };

  const driver = resolved.resolveDriver(providerId);
  const maxAttempts = Math.max(1, resolved.streamAttempts);
  const deadline = Date.now() + resolved.streamTimeoutMs;
  let lastError: unknown;
  let streamResult;

  for (let attemptIdx = 0; attemptIdx < maxAttempts; attemptIdx++) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      lastError = lastError ?? new StreamTimeoutError();
      break;
    }

    try {
      const fetchStreamPromise =
        input.resolveEpisodeFromDetail &&
        resolvedSeason !== undefined &&
        resolvedEpisode !== undefined
          ? resolveAlternateStream(
              {
                provider: providerId,
                link: input.link,
                season: resolvedSeason,
                episode: resolvedEpisode,
                detailContext: mergedOptions.detailContext,
                params: mergedParams,
                language: input.language,
                serverId: input.serverId,
              },
              {
                getAvailableProviders: resolved.getAvailableProviders,
                resolveDriver: (id) => resolved.resolveDriver(id),
              },
            )
          : driver.getUrl(input.link, mergedOptions);

      streamResult = await executeWithTimeout(
        fetchStreamPromise,
        remainingMs,
        new StreamTimeoutError(),
      );
      lastError = undefined;
      break;
    } catch (err) {
      if (err instanceof AlternateEpisodeNotFoundError) {
        throw new V1ApiError(404, "NOT_FOUND", err.message);
      }
      lastError = err;
      if (err instanceof StreamTimeoutError || extractHttpStatus(err) === 404) {
        break;
      }

      const hasMoreAttempts = attemptIdx < maxAttempts - 1;
      const msLeftForRetry = deadline - Date.now();
      if (!hasMoreAttempts || msLeftForRetry <= resolved.streamRetryDelayMs) {
        break;
      }

      if (resolved.streamRetryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, resolved.streamRetryDelayMs));
      }
    }
  }

  if (lastError !== undefined || !streamResult) {
    throw classifyStreamError(lastError);
  }

  const primaryUrl = asNonEmptyString(streamResult.url);
  const fallbackUrl = asNonEmptyString(streamResult.fallbackUrl);
  if (!primaryUrl && !fallbackUrl) {
    throw new V1ApiError(
      422,
      "STREAM_UNAVAILABLE",
      "No se pudo resolver ninguna fuente reproducible",
    );
  }

  const headers: Record<string, string> = {};
  if (streamResult.headers && typeof streamResult.headers === "object") {
    for (const [key, value] of Object.entries(streamResult.headers)) {
      if (typeof value === "string" && value.trim().length > 0) {
        headers[key] = value;
      }
    }
  }

  const headerReferer = Object.entries(headers).find(
    ([key]) => key.toLowerCase() === "referer",
  )?.[1];

  const referer =
    asNonEmptyString(streamResult.referer) ??
    asNonEmptyString(headerReferer) ??
    null;

  return {
    url: primaryUrl ?? null,
    fallbackUrl: fallbackUrl ?? null,
    headers,
    directSegments: Boolean(streamResult.directSegments),
    referer,
  };
}
