import type {
  Episode,
  MediaItem,
  MediaType,
  Movies,
  Season,
  StoredMovie,
} from "@/types/movie";

export const TMDB_PROVIDER_ID = "tmdb";
export const TMDB_LINK_PREFIX = "tmdb--";

const TMDB_API_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_IMAGE_BASE_URL = "https://image.tmdb.org/t/p";
const TMDB_POSTER_SIZE = "w500";
const TMDB_BACKDROP_SIZE = "w1280";
const TMDB_STILL_SIZE = "w500";
const TMDB_MAX_TAGS = 4;
const TMDB_TIMEOUT_MS = 10_000;
const TMDB_LIST_REVALIDATE_SECONDS = 900;
const TMDB_DETAIL_REVALIDATE_SECONDS = 3_600;

export class TmdbError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "TmdbError";
    this.statusCode = statusCode;
  }
}

export interface TmdbRequestDeps {
  fetchFn?: typeof fetch;
  token?: string;
  apiKey?: string;
}

interface TmdbListItem {
  id?: number;
  media_type?: string;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
}

interface TmdbListResponse {
  page?: number;
  total_pages?: number;
  results?: TmdbListItem[];
}

interface TmdbGenre {
  id?: number;
  name?: string;
}

interface TmdbSeasonSummary {
  season_number?: number;
  name?: string;
  episode_count?: number;
}

interface TmdbTranslationEntry {
  iso_639_1?: string;
  iso_3166_1?: string;
  data?: {
    title?: string;
    name?: string;
  };
}

interface TmdbDetailResponse {
  id?: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  runtime?: number;
  episode_run_time?: number[];
  poster_path?: string | null;
  backdrop_path?: string | null;
  genres?: TmdbGenre[];
  external_ids?: { imdb_id?: string | null };
  translations?: { translations?: TmdbTranslationEntry[] };
  seasons?: TmdbSeasonSummary[];
}

interface TmdbEpisodeItem {
  episode_number?: number;
  name?: string;
  overview?: string;
  still_path?: string | null;
}

interface TmdbSeasonResponse {
  name?: string;
  episodes?: TmdbEpisodeItem[];
}

function getCredentials(deps?: TmdbRequestDeps): { token?: string; apiKey?: string } {
  const token = deps?.token ?? process.env.TMDB_READ_ACCESS_TOKEN?.trim();
  const apiKey = deps?.apiKey ?? process.env.TMDB_API_KEY?.trim();
  return {
    token: token || undefined,
    apiKey: apiKey || undefined,
  };
}

export function isTmdbConfigured(deps?: TmdbRequestDeps): boolean {
  const creds = getCredentials(deps);
  return Boolean(creds.token || creds.apiKey);
}

export function formatTmdbLink(type: MediaType, tmdbId: number): string {
  const prefix = type === "serie" ? "serie" : "pelicula";
  return `${prefix}/${TMDB_LINK_PREFIX}${tmdbId}`;
}

export function parseTmdbLink(link: string): { type: MediaType; tmdbId: number } | null {
  if (!link) return null;
  const match = link.match(/(?:^|\/)(pelicula|serie)\/tmdb--(\d+)(?:$|[?#])/i);
  if (!match) return null;
  const tmdbId = Number.parseInt(match[2], 10);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;
  return {
    type: match[1].toLowerCase() === "serie" ? "serie" : "movie",
    tmdbId,
  };
}

function toTmdbImageUrl(path: string | null | undefined, size: string): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${TMDB_IMAGE_BASE_URL}/${size}${path.startsWith("/") ? path : `/${path}`}`;
}

function extractYear(dateString: string | undefined): string {
  if (!dateString) return "";
  const match = dateString.match(/^(\d{4})/);
  return match ? match[1] : "";
}

function formatRating(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "";
  return value.toFixed(1);
}

async function tmdbFetchJson<T>(
  endpoint: string,
  params: Record<string, string | number>,
  revalidateSeconds: number,
  deps?: TmdbRequestDeps,
): Promise<T> {
  const creds = getCredentials(deps);
  if (!creds.token && !creds.apiKey) {
    throw new TmdbError("[TMDB] Missing TMDB_READ_ACCESS_TOKEN / TMDB_API_KEY", 500);
  }

  const url = new URL(`${TMDB_API_BASE_URL}${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (creds.token) {
    headers.Authorization = `Bearer ${creds.token}`;
  } else if (creds.apiKey) {
    url.searchParams.set("api_key", creds.apiKey);
  }

  const fetchImpl = deps?.fetchFn ?? fetch;
  const init: RequestInit & { next?: { revalidate: number } } = {
    headers,
    signal: AbortSignal.timeout(TMDB_TIMEOUT_MS),
    ...(deps?.fetchFn ? {} : { next: { revalidate: revalidateSeconds } }),
  };

  let res: Response;
  try {
    res = await fetchImpl(url.toString(), init);
  } catch (err) {
    throw new TmdbError(`[TMDB] Network error calling ${endpoint}: ${String(err)}`);
  }

  if (!res.ok) {
    throw new TmdbError(`[TMDB] HTTP ${res.status} calling ${endpoint}`, res.status);
  }

  return (await res.json()) as T;
}

function mapListItem(item: TmdbListItem, forcedType?: MediaType): MediaItem | null {
  if (typeof item.id !== "number" || !Number.isFinite(item.id)) return null;
  if (item.media_type === "person") return null;

  const mediaType: MediaType =
    forcedType ?? (item.media_type === "tv" ? "serie" : "movie");
  const title = (item.title ?? item.name ?? item.original_title ?? item.original_name ?? "").trim();
  if (!title) return null;

  const originalTitle = (item.original_title ?? item.original_name ?? "").trim() || undefined;
  const year = extractYear(item.release_date ?? item.first_air_date);

  return {
    id: String(item.id),
    title,
    link: formatTmdbLink(mediaType, item.id),
    image: toTmdbImageUrl(item.poster_path, TMDB_POSTER_SIZE),
    rating: formatRating(item.vote_average),
    year,
    type: mediaType,
    provider: TMDB_PROVIDER_ID,
    context: {
      provider: TMDB_PROVIDER_ID,
      tmdbId: item.id,
      type: mediaType,
      ...(originalTitle ? { originalTitle } : {}),
      ...(year ? { year } : {}),
    },
  };
}

export async function getTmdbCatalog(
  options: { search?: string; filter?: string; page?: number } = {},
  deps?: TmdbRequestDeps,
): Promise<Movies> {
  const safePage =
    typeof options.page === "number" && Number.isFinite(options.page) && options.page > 0
      ? Math.floor(options.page)
      : 1;
  const trimmedSearch = options.search?.trim();

  let endpoint = "/trending/all/week";
  let forcedType: MediaType | undefined;
  const params: Record<string, string | number> = {
    language: "es-MX",
    page: safePage,
    include_adult: "false",
  };

  if (trimmedSearch) {
    endpoint = "/search/multi";
    params.query = trimmedSearch;
  } else if (options.filter === "peliculas" || options.filter === "movies") {
    endpoint = "/movie/popular";
    forcedType = "movie";
  } else if (options.filter === "series" || options.filter === "tv") {
    endpoint = "/tv/popular";
    forcedType = "serie";
  }

  const data = await tmdbFetchJson<TmdbListResponse>(
    endpoint,
    params,
    TMDB_LIST_REVALIDATE_SECONDS,
    deps,
  );

  const movies: MediaItem[] = [];
  for (const item of data.results ?? []) {
    const mapped = mapListItem(item, forcedType);
    if (mapped) movies.push(mapped);
  }

  const lastPageNumber = Math.min(data.total_pages ?? 1, 500);
  return {
    movies,
    lastPageNumber,
    hasMore: safePage < lastPageNumber,
  };
}

export interface TmdbSeasonEpisodeMeta {
  imdbId?: string;
  year?: string;
  originalTitle?: string;
  alternativeTitles?: string[];
}

export async function getTmdbSeasonEpisodes(
  tmdbId: number,
  seasonNumber: number,
  seriesTitle?: string,
  deps?: TmdbRequestDeps,
  showMeta?: TmdbSeasonEpisodeMeta,
): Promise<Season> {
  const data = await tmdbFetchJson<TmdbSeasonResponse>(
    `/tv/${tmdbId}/season/${seasonNumber}`,
    { language: "es-MX" },
    TMDB_DETAIL_REVALIDATE_SECONDS,
    deps,
  );

  const episodes: Episode[] = (data.episodes ?? []).map((ep) => {
    const episodeNumber = ep.episode_number ?? 1;
    const epTitle = ep.name?.trim() || `${seriesTitle ?? "Episodio"} ${seasonNumber}x${episodeNumber}`;
    return {
      link: `serie/${TMDB_LINK_PREFIX}${tmdbId}#s${seasonNumber}-e${episodeNumber}`,
      title: epTitle,
      image: toTmdbImageUrl(ep.still_path, TMDB_STILL_SIZE),
      numberEpisode: `${seasonNumber}x${String(episodeNumber).padStart(2, "0")}`,
      caption: ep.overview?.trim() ?? "",
      context: {
        provider: TMDB_PROVIDER_ID,
        tmdbId,
        type: "serie",
        season: seasonNumber,
        episode: episodeNumber,
        ...(showMeta?.originalTitle ? { originalTitle: showMeta.originalTitle } : {}),
        ...(showMeta?.alternativeTitles && showMeta.alternativeTitles.length > 0
          ? { alternativeTitles: showMeta.alternativeTitles }
          : {}),
        ...(showMeta?.imdbId ? { imdbId: showMeta.imdbId } : {}),
        ...(showMeta?.year ? { year: showMeta.year } : {}),
      },
    };
  });

  return {
    season: data.name?.trim() || `Temporada ${seasonNumber}`,
    episodes,
  };
}

const MAX_ALTERNATIVE_TITLES = 2;

function extractAlternativeTitles(
  translations: TmdbTranslationEntry[] | undefined,
  primaryTitle: string,
  originalTitle?: string,
): string[] {
  if (!Array.isArray(translations) || translations.length === 0) return [];

  const known = new Set(
    [primaryTitle, originalTitle]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toLowerCase()),
  );
  const results: string[] = [];

  const pushFirstDistinct = (entries: TmdbTranslationEntry[]) => {
    for (const entry of entries) {
      if (results.length >= MAX_ALTERNATIVE_TITLES) return;
      const candidate = (entry.data?.title ?? entry.data?.name ?? "").trim();
      if (!candidate) continue;
      const lower = candidate.toLowerCase();
      if (known.has(lower)) continue;
      known.add(lower);
      results.push(candidate);
      return;
    }
  };

  const englishEntries = translations
    .filter((entry) => entry.iso_639_1?.toLowerCase() === "en")
    .sort((a, b) => {
      const aIsUs = a.iso_3166_1?.toUpperCase() === "US" ? 0 : 1;
      const bIsUs = b.iso_3166_1?.toUpperCase() === "US" ? 0 : 1;
      return aIsUs - bIsUs;
    });
  pushFirstDistinct(englishEntries);

  const spanishEntries = translations
    .filter((entry) => entry.iso_639_1?.toLowerCase() === "es")
    .sort((a, b) => {
      const aIsEs = a.iso_3166_1?.toUpperCase() === "ES" ? 0 : 1;
      const bIsEs = b.iso_3166_1?.toUpperCase() === "ES" ? 0 : 1;
      return aIsEs - bIsEs;
    });
  pushFirstDistinct(spanishEntries);

  return results;
}

export async function getTmdbDetail(
  type: MediaType,
  tmdbId: number,
  deps?: TmdbRequestDeps,
): Promise<Omit<StoredMovie, "link" | "updatedAt">> {
  const endpoint = type === "serie" ? `/tv/${tmdbId}` : `/movie/${tmdbId}`;
  const data = await tmdbFetchJson<TmdbDetailResponse>(
    endpoint,
    { language: "es-MX", append_to_response: "external_ids,translations" },
    TMDB_DETAIL_REVALIDATE_SECONDS,
    deps,
  );

  let overview = data.overview?.trim() ?? "";
  if (!overview) {
    try {
      const enData = await tmdbFetchJson<{ overview?: string }>(
        endpoint,
        { language: "en-US" },
        TMDB_DETAIL_REVALIDATE_SECONDS,
        deps,
      );
      overview = enData.overview?.trim() ?? "";
    } catch {
      // Non-fatal: keep empty overview if English fallback fails
    }
  }

  const title = (data.title ?? data.name ?? data.original_title ?? data.original_name ?? "").trim();
  const originalTitle = (data.original_title ?? data.original_name ?? "").trim() || undefined;
  const alternativeTitles = extractAlternativeTitles(
    data.translations?.translations,
    title,
    originalTitle,
  );
  const year = extractYear(data.release_date ?? data.first_air_date);
  const imdbId = data.external_ids?.imdb_id?.trim() || undefined;
  const image = toTmdbImageUrl(data.poster_path, TMDB_POSTER_SIZE);
  const backgroundImage = toTmdbImageUrl(data.backdrop_path, TMDB_BACKDROP_SIZE) || image;
  const tags = (data.genres ?? [])
    .map((g) => g.name?.trim() ?? "")
    .filter(Boolean)
    .slice(0, TMDB_MAX_TAGS);

  const runtimeMinutes =
    data.runtime ??
    (Array.isArray(data.episode_run_time) && data.episode_run_time.length > 0
      ? data.episode_run_time[0]
      : undefined);

  let episodes: Season[] = [];
  if (type === "serie") {
    const showMeta: TmdbSeasonEpisodeMeta = {
      imdbId,
      year,
      originalTitle,
      alternativeTitles,
    };
    const validSeasons = (data.seasons ?? []).filter(
      (s) => typeof s.season_number === "number" && s.season_number > 0 && (s.episode_count ?? 0) > 0,
    );
    const settled = await Promise.allSettled(
      validSeasons.map((s) =>
        getTmdbSeasonEpisodes(tmdbId, s.season_number as number, title, deps, showMeta),
      ),
    );
    episodes = settled
      .filter((r): r is PromiseFulfilledResult<Season> => r.status === "fulfilled")
      .map((r) => r.value)
      .filter((s) => s.episodes.length > 0);
  }

  return {
    title,
    image,
    backgroundImage,
    rating: formatRating(data.vote_average),
    year,
    duration: runtimeMinutes ? `${runtimeMinutes} min` : undefined,
    tags,
    caption: overview,
    type,
    provider: TMDB_PROVIDER_ID,
    episodes,
    context: {
      provider: TMDB_PROVIDER_ID,
      tmdbId,
      type,
      ...(originalTitle ? { originalTitle } : {}),
      ...(alternativeTitles.length > 0 ? { alternativeTitles } : {}),
      ...(imdbId ? { imdbId } : {}),
      ...(year ? { year } : {}),
    },
  };
}
