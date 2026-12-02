import type { LaMovieWpGenre } from "./types";

export const LAMOVIE_BASE_URL = "https://lamovie.org";
export const LAMOVIE_API_BASE_URL = "https://lamovie.org/wp-api/v1";
export const LAMOVIE_UPLOADS_BASE_URL = "https://lamovie.org/wp-content/uploads";
export const LAMOVIE_GENRES_ENDPOINT =
  "https://lamovie.org/wp-json/wp/v2/genres?per_page=100";

const GENRE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;

const DEFAULT_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: `${LAMOVIE_BASE_URL}/`,
  Accept: "application/json",
  "Accept-Language": "es-MX,es;q=0.9",
};

export class LaMovieError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "LaMovieError";
    this.status = status;
  }
}

export async function lamovieFetchJson<T>(
  urlOrApiPath: string,
  options: RequestInit = {},
  fetchFn: typeof fetch = fetch,
): Promise<T> {
  const url = urlOrApiPath.startsWith("http")
    ? urlOrApiPath
    : `${LAMOVIE_API_BASE_URL}${urlOrApiPath.startsWith("/") ? "" : "/"}${urlOrApiPath}`;

  const res = await fetchFn(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ...options,
    headers: {
      ...DEFAULT_HEADERS,
      ...(options.headers as Record<string, string> | undefined),
    },
  });

  if (!res.ok) {
    throw new LaMovieError(
      `[LaMovie] Request failed with status ${res.status}: ${url}`,
      res.status,
    );
  }

  try {
    return (await res.json()) as T;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new LaMovieError(`[LaMovie] Invalid JSON response from ${url}: ${detail}`);
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;|&#038;|&#38;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .trim();
}

let cachedGenreMap: Map<number, string> | null = null;
let cachedGenreFetchedAt = 0;

export function resetGenreCache(): void {
  cachedGenreMap = null;
  cachedGenreFetchedAt = 0;
}

export async function getGenreMap(
  fetchFn: typeof fetch = fetch,
): Promise<Map<number, string>> {
  if (cachedGenreMap && Date.now() - cachedGenreFetchedAt < GENRE_CACHE_TTL_MS) {
    return cachedGenreMap;
  }

  try {
    const genres = await lamovieFetchJson<LaMovieWpGenre[]>(
      LAMOVIE_GENRES_ENDPOINT,
      {},
      fetchFn,
    );
    const map = new Map<number, string>();
    if (Array.isArray(genres)) {
      for (const genre of genres) {
        if (typeof genre?.id === "number" && typeof genre?.name === "string") {
          const decoded = decodeHtmlEntities(genre.name);
          if (decoded) map.set(genre.id, decoded);
        }
      }
    }
    cachedGenreMap = map;
    cachedGenreFetchedAt = Date.now();
    return map;
  } catch (err) {
    console.warn("[LaMovie] Failed to load WP genres map:", err);
    return new Map<number, string>();
  }
}
