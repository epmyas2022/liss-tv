import { get, getAny, remove, upsert } from "@/services/movie.store";
import {
  hasManifest,
  getManifestPublicUrl,
  saveManifest,
  saveManifestFromUpstream,
  normalizeMoviePath,
  type SaveManifestOptions,
} from "@/services/minio.service";
import { rewriteManifest } from "@/utils/m3u8";
import type { Url } from "@/types/movie";
import { inferProviderFromLink } from "@/utils/utils";

const EPISODE_SUFFIX_PATTERN = /\/s\d+-e\d+$/i;
const SCOPED_PROVIDER_PATH_PATTERN =
  /^([a-z0-9_-]+)\/((?:pelicula|serie|ver|anime|movies|series)\/.+)$/i;

export function buildScopedStreamPath(path: string, providerId?: string): string {
  const cleanPath = normalizeMoviePath(path);
  if (!cleanPath) return "";
  const normalizedProvider = providerId?.trim().toLowerCase();
  if (!normalizedProvider) return cleanPath;
  if (cleanPath.toLowerCase().startsWith(`${normalizedProvider}/`)) {
    return cleanPath;
  }
  return `${normalizedProvider}/${cleanPath}`;
}

export function parseScopedStreamPath(rawPath: string): {
  provider: string | null;
  cleanPath: string;
} {
  const cleanPath = normalizeMoviePath(rawPath);
  if (!cleanPath) {
    return { provider: null, cleanPath: "" };
  }
  const match = cleanPath.match(SCOPED_PROVIDER_PATH_PATTERN);
  if (!match) {
    return { provider: null, cleanPath };
  }
  return {
    provider: match[1].toLowerCase(),
    cleanPath: match[2],
  };
}

export function persistManifestStoreEntry(pathParam: string, appUrl: string): void {
  const parsed = parseScopedStreamPath(pathParam);
  if (parsed.provider) {
    persistStoreKeys(parsed.provider, parsed.cleanPath, parsed.cleanPath, appUrl);
    return;
  }
  if (!parsed.cleanPath) return;
  const existing = getAny(pathParam);
  const provider = existing?.provider || "sololatino";
  persistStoreKeys(provider, pathParam, parsed.cleanPath, appUrl);
}

function persistStoreKeys(
  provider: string,
  rawPath: string,
  cleanPath: string,
  movieUrl: string,
): void {
  upsert(provider, cleanPath, { movieUrl });
  if (!EPISODE_SUFFIX_PATTERN.test(cleanPath) && cleanPath !== rawPath) {
    upsert(provider, rawPath, { movieUrl });
  }
}

function removeStoreKeys(
  provider: string,
  rawPath: string,
  cleanPath: string,
): void {
  remove(provider, cleanPath);
  if (!EPISODE_SUFFIX_PATTERN.test(cleanPath) && cleanPath !== rawPath) {
    remove(provider, rawPath);
  }
}

/**
 * Resolves a cached stream URL from either MinIO bucket or persistent store.
 * Returns null if no valid, non-expired stream is cached.
 */
export async function resolveCachedStream(path: string, providerId?: string): Promise<Url | null> {
  const cleanPath = normalizeMoviePath(path);
  if (!cleanPath) return null;
  const targetProvider = providerId?.trim() || inferProviderFromLink(path) || "sololatino";
  const minioPath = buildScopedStreamPath(path, providerId);
  const hasEpisodeSuffix = EPISODE_SUFFIX_PATTERN.test(cleanPath);

  // 1. Check if the manifest exists in MinIO bucket
  try {
    const inMinio = await hasManifest(minioPath);
    if (inMinio) {
      const appUrl = getManifestPublicUrl(minioPath);
      try {
        persistStoreKeys(targetProvider, path, cleanPath, appUrl);
      } catch {
        // Ignore store upsert failure
      }

      return {
        url: appUrl,
        fallbackUrl: appUrl,
      };
    }
  } catch (err) {
    console.warn(`[StreamCache] MinIO check failed for ${minioPath}:`, err);
  }

  // 2. Check SQLite persistent store for clean, non-expired manifest URLs
  const cached = providerId
    ? get(providerId, cleanPath) ||
      (!hasEpisodeSuffix && cleanPath !== path ? get(providerId, path) : undefined)
    : getAny(cleanPath) ||
      (!hasEpisodeSuffix && cleanPath !== path ? getAny(path) : undefined);

  if (cached?.movieUrl) {
    const movieUrl = cached.movieUrl;
    const cacheProvider = cached.provider || targetProvider;

    // Purge corrupted legacy paths
    if (movieUrl.includes("path=https") || movieUrl.includes("sololatino.net")) {
      removeStoreKeys(cacheProvider, path, cleanPath);
      return null;
    }

    // Clean API manifest URL (/api/video/m3u8?path=...)
    if (
      movieUrl.startsWith("/api/video/m3u8?path=") &&
      !movieUrl.includes("&url=")
    ) {
      if (providerId) {
        const expectedPrefix = `${providerId.trim().toLowerCase()}/`;
        const storedMinioPath = normalizeMoviePath(movieUrl).toLowerCase();
        if (!storedMinioPath.startsWith(expectedPrefix)) {
          removeStoreKeys(cacheProvider, path, cleanPath);
          return null;
        }
      }
      return {
        url: movieUrl,
        fallbackUrl: movieUrl,
      };
    }

    // Purge ephemeral upstream tokens that are not backed by MinIO
    if (
      movieUrl.includes("player.pelisserieshoy.com") ||
      movieUrl.includes("p.php") ||
      movieUrl.includes(".ts") ||
      movieUrl.includes("&url=") ||
      movieUrl.includes("?url=")
    ) {
      removeStoreKeys(cacheProvider, path, cleanPath);
      return null;
    }

    // Direct proxy or generic streaming URL
    if (movieUrl.startsWith("/api/")) {
      return {
        url: movieUrl,
        fallbackUrl: movieUrl,
      };
    }
  }

  return null;
}

export type PersistManifestOptions = SaveManifestOptions;

/**
 * Persists an upstream M3U8 manifest into MinIO bucket, rewriting segments for local proxying,
 * and updates SQLite persistent store. Returns the public stream URL.
 */
export async function persistUpstreamManifest(
  path: string,
  rawM3u8Url: string,
  options?: PersistManifestOptions,
  providerId?: string,
): Promise<string | null> {
  const cleanPath = normalizeMoviePath(path);
  const targetProvider = providerId?.trim() || inferProviderFromLink(path) || "sololatino";
  const minioPath = buildScopedStreamPath(path, targetProvider);

  try {
    console.info(`[StreamCache] Uploading M3U8 to MinIO bucket for: ${minioPath}...`);
    const minioAppUrl = await saveManifestFromUpstream(minioPath, rawM3u8Url, options);

    try {
      persistStoreKeys(targetProvider, path, cleanPath, minioAppUrl);
    } catch {
      // Ignore store upsert failure
    }

    console.info(`[StreamCache] Successfully saved in MinIO bucket: ${minioPath}`);
    return minioAppUrl;
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("player.pelisserieshoy.com")
    ) {
      console.warn(
        `[StreamCache] Skipping StreamCache for ${minioPath}: manifest is host-bound (player.pelisserieshoy.com).`,
      );
      return null;
    }

    console.warn(`[StreamCache] Failed to save manifest in MinIO for ${minioPath}:`, err);
    const fallbackUrl = `/api/video/m3u8?path=${encodeURIComponent(minioPath)}&url=${encodeURIComponent(rawM3u8Url)}`;

    try {
      persistStoreKeys(targetProvider, path, cleanPath, fallbackUrl);
    } catch {
      // Ignore store upsert failure
    }

    return fallbackUrl;
  }
}

/**
 * Persists an in-memory M3U8 manifest directly into MinIO bucket,
 * rewriting segments for local proxying, and updates SQLite persistent store.
 */
export async function persistManifestContent(
  path: string,
  content: string,
  manifestUrl: string,
  referer?: string,
  providerId?: string,
): Promise<string | null> {
  const cleanPath = normalizeMoviePath(path);
  if (!cleanPath) return null;
  const targetProvider = providerId?.trim() || inferProviderFromLink(path) || "sololatino";
  const minioPath = buildScopedStreamPath(path, targetProvider);

  try {
    const origin =
      process.env.APP_URL ||
      process.env.NEXT_PUBLIC_APP_URL;
    const rewritten = rewriteManifest(content, manifestUrl, {
      baseOrigin: origin,
      directSegments: true,
      referer: referer,
    });

    const appUrl = await saveManifest(minioPath, rewritten);
    try {
      persistStoreKeys(targetProvider, path, cleanPath, appUrl);
    } catch {
      // Ignore store upsert failure
    }

    return appUrl;
  } catch (err) {
    console.warn(`[StreamCache] Failed to save in-memory manifest for ${minioPath}:`, err);
    return null;
  }
}

/**
 * Persists any resolved stream URL to the local store for quick retrieval.
 */
export function persistStreamUrl(path: string, streamUrl: string, providerId?: string): void {
  const cleanPath = normalizeMoviePath(path);
  if (!cleanPath) return;
  const targetProvider = providerId?.trim() || inferProviderFromLink(path) || "sololatino";
  try {
    persistStoreKeys(targetProvider, path, cleanPath, streamUrl);
  } catch (err) {
    console.warn(`[StreamCache] Failed to persist stream url for ${path}:`, err);
  }
}
