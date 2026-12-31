import type { Database as DatabaseType } from "better-sqlite3";
import type { Url } from "@/types/movie";
import {
  MEDIAFIRE_REFERER,
  OKRU_REFERER,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  extractIframeSrc,
  fetchMediaFireMetadata,
  fetchOkRuMetadata,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  normalizeMediaFireUrl,
  normalizeOkRuUrl,
  type DetailedStreamHealthChecker,
  type HosterMediaType,
} from "@/strategies/_shared/extractors/index";
import {
  validatePublicAddonUrlWithDns,
  type DnsLookupFn,
} from "./stremio-addon.store";
import { getCustomSourceById } from "./custom-source.store";

const MAX_REDIRECT_HOPS = 3;
const QUALITY_MANIFEST_TIMEOUT_MS = 4_000;
const MAX_QUALITY_MANIFEST_BYTES = 256 * 1024;
const OKRU_PLAYBACK_CACHE_TTL_MS = 2 * 60 * 1000;
const OKRU_PLAYBACK_CACHE_MAX_ENTRIES = 100;
const DIRECT_HLS_PATH_REGEX = /\.m3u8(?:$|\?)/i;
const DIRECT_MP4_PATH_REGEX = /\.(?:mp4|webm|mkv)(?:$|\?)/i;
const HLS_RESOLUTION_REGEX = /RESOLUTION=(\d+)x(\d+)/i;
const BINARY_CONTENT_TYPE_REGEX = /^(?:video|audio|image)\/|application\/octet-stream/i;
const QUALITY_PROBE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

interface CachedOkRuPlaybackEntry {
  url: Url;
  expiresAt: number;
}

const okRuPlaybackCache = new Map<string, CachedOkRuPlaybackEntry>();

export function clearOkRuPlaybackCache(): void {
  okRuPlaybackCache.clear();
}

function getCachedOkRuPlayback(sourceUrl: string): Url | null {
  const entry = okRuPlaybackCache.get(sourceUrl);
  if (!entry) return null;
  if (Date.now() >= entry.expiresAt) {
    okRuPlaybackCache.delete(sourceUrl);
    return null;
  }
  return entry.url;
}

function setCachedOkRuPlayback(sourceUrl: string, resolved: Url): void {
  if (okRuPlaybackCache.size >= OKRU_PLAYBACK_CACHE_MAX_ENTRIES) {
    const oldestKey = okRuPlaybackCache.keys().next().value;
    if (oldestKey !== undefined) {
      okRuPlaybackCache.delete(oldestKey);
    }
  }
  okRuPlaybackCache.set(sourceUrl, {
    url: resolved,
    expiresAt: Date.now() + OKRU_PLAYBACK_CACHE_TTL_MS,
  });
}

const HOSTER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  okru: "OK.ru",
  mediafire: "MediaFire",
  vidara: "Vidara",
  fastream: "Fastream",
  streamwish: "StreamWish",
  doodstream: "Doodstream",
  voe: "VOE",
  vidhide: "VidHide",
  dropload: "Dropload",
  supervideo: "SuperVideo",
  vimeos: "Vimeos",
};

export class CustomSourceError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CustomSourceError";
    this.statusCode = statusCode;
  }
}

export interface ValidatedCustomSource {
  normalizedUrl: string;
  hostName: string;
  mediaType: HosterMediaType;
  videoTitle: string;
  durationSeconds: number | null;
  maxQualityHeight: number | null;
  availableQualities: string[];
}

export interface CustomSourcePreview extends ValidatedCustomSource {
  streamUrl: string;
  referer: string;
  okRuEmbedUrl: string | null;
}

export interface CustomSourceServiceDeps {
  fetchFn?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  healthChecker?: DetailedStreamHealthChecker;
  db?: DatabaseType;
}

interface ResolvedPlayableCandidate {
  streamUrl: string;
  mediaType: HosterMediaType;
  referer: string;
  hostName: string;
  videoTitle: string;
  durationSeconds: number | null;
  maxQualityHeight: number | null;
  availableQualities: string[];
}

function classifyResolutionTier(width: number, height: number): number {
  if (width >= 3800 || height >= 2160) return 2160;
  if (width >= 2500 || height >= 1440) return 1440;
  if (width >= 1800 || height >= 1080) return 1080;
  if (width >= 1200 || height >= 720) return 720;
  if (width >= 800 || height >= 480) return 480;
  if (width >= 600 || height >= 360) return 360;
  if (width >= 400 || height >= 240) return 240;
  return 144;
}

export function parseHlsMasterQualities(manifestText: string): {
  maxQualityHeight: number | null;
  availableQualities: string[];
} {
  if (!manifestText || !manifestText.includes("#EXT-X-STREAM-INF")) {
    return { maxQualityHeight: null, availableQualities: [] };
  }

  const tiers = new Set<number>();
  for (const rawLine of manifestText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const match = line.match(HLS_RESOLUTION_REGEX);
    if (!match) continue;
    const width = Number.parseInt(match[1], 10);
    const height = Number.parseInt(match[2], 10);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      continue;
    }
    tiers.add(classifyResolutionTier(width, height));
  }

  if (tiers.size === 0) {
    return { maxQualityHeight: null, availableQualities: [] };
  }

  const sorted = Array.from(tiers).sort((a, b) => a - b);
  return {
    maxQualityHeight: sorted[sorted.length - 1],
    availableQualities: sorted.map((h) => `${h}p`),
  };
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const slice = buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
    return new TextDecoder().decode(slice);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const remaining = maxBytes - total;
        const slice =
          value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  if (chunks.length === 0) return "";
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function detectHlsMasterQualities(
  streamUrl: string,
  referer: string,
  safeFetch: typeof fetch,
): Promise<{ maxQualityHeight: number | null; availableQualities: string[] }> {
  try {
    const res = await safeFetch(streamUrl, {
      headers: {
        "User-Agent": QUALITY_PROBE_USER_AGENT,
        ...(referer ? { Referer: referer } : {}),
      },
      signal: AbortSignal.timeout(QUALITY_MANIFEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { maxQualityHeight: null, availableQualities: [] };
    }

    const contentType = (res.headers.get("content-type") ?? "").trim();
    if (BINARY_CONTENT_TYPE_REGEX.test(contentType)) {
      await res.body?.cancel().catch(() => undefined);
      return { maxQualityHeight: null, availableQualities: [] };
    }

    const text = await readBoundedText(res, MAX_QUALITY_MANIFEST_BYTES);
    return parseHlsMasterQualities(text);
  } catch {
    return { maxQualityHeight: null, availableQualities: [] };
  }
}

function formatHosterDisplayName(extractorName: string): string {
  const key = extractorName.trim().toLowerCase();
  const known = HOSTER_DISPLAY_NAMES[key];
  if (known) return known;
  if (!key) return "Hoster";
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
}

function deriveOriginReferer(url: string): string {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return "";
  }
}

export function extractInputUrl(rawInput: string): string | null {
  return extractIframeSrc(rawInput);
}

function detectDirectMediaType(url: string): HosterMediaType | null {
  try {
    const parsed = new URL(url);
    const pathAndSearch = `${parsed.pathname}${parsed.search}`;
    if (DIRECT_HLS_PATH_REGEX.test(pathAndSearch)) return "hls";
    if (DIRECT_MP4_PATH_REGEX.test(pathAndSearch)) return "mp4";
  } catch {
    return null;
  }
  return null;
}

async function isPublicSourceUrl(
  url: string,
  dnsLookup?: DnsLookupFn,
): Promise<boolean> {
  const check = await validatePublicAddonUrlWithDns(url, {
    lookupFn: dnsLookup,
    allowHttp: false,
  });
  return check.ok;
}

async function assertPublicSourceUrl(
  url: string,
  dnsLookup?: DnsLookupFn,
): Promise<void> {
  const check = await validatePublicAddonUrlWithDns(url, {
    lookupFn: dnsLookup,
    allowHttp: false,
  });
  if (!check.ok) {
    throw new CustomSourceError(
      `URL no permitida o inválida: ${check.error}`,
      400,
    );
  }
}

function createSafePublicFetch(
  baseFetch: typeof fetch,
  dnsLookup?: DnsLookupFn,
): typeof fetch {
  return (async (input: URL | RequestInfo, init?: RequestInit): Promise<Response> => {
    let currentUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      await assertPublicSourceUrl(currentUrl, dnsLookup);

      const response = await baseFetch(currentUrl, {
        ...init,
        redirect: "manual",
      });

      const isRedirect =
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.has("location");

      if (!isRedirect) {
        return response;
      }

      const location = response.headers.get("location")?.trim();
      await response.body?.cancel().catch(() => undefined);

      if (!location || hop === MAX_REDIRECT_HOPS) {
        throw new CustomSourceError(
          "Demasiadas redirecciones al validar el enlace.",
          400,
        );
      }

      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new CustomSourceError("Redirección con URL inválida.", 400);
      }
    }

    throw new CustomSourceError(
      "Demasiadas redirecciones al validar el enlace.",
      400,
    );
  }) as typeof fetch;
}

async function probeStreamUrl(
  streamUrl: string,
  mediaType: HosterMediaType,
  referer: string,
  deps: CustomSourceServiceDeps,
  safeFetch: typeof fetch,
): Promise<{ healthy: boolean; effectiveReferer: string; reason?: string }> {
  const isPublic = await isPublicSourceUrl(streamUrl, deps.dnsLookup);
  if (!isPublic) {
    return {
      healthy: false,
      effectiveReferer: referer,
      reason: "blocked-non-public-stream-url",
    };
  }

  if (deps.healthChecker) {
    const result = await deps.healthChecker(streamUrl, referer);
    return {
      healthy: result.status === "healthy",
      effectiveReferer: result.effectiveReferer ?? referer,
      reason: result.reason,
    };
  }

  const result =
    mediaType === "mp4"
      ? await checkDirectVideoHealth(streamUrl, referer, safeFetch)
      : await checkHlsManifestHealth(streamUrl, referer, safeFetch);

  return {
    healthy: result.status === "healthy",
    effectiveReferer: result.effectiveReferer ?? referer,
    reason: result.reason,
  };
}

async function probeAndResolveNormalizedUrl(
  normalizedUrl: string,
  deps: CustomSourceServiceDeps,
  options: { detectQuality?: boolean; fastOkRuPlayback?: boolean } = {},
): Promise<ResolvedPlayableCandidate> {
  const shouldDetectQuality = options.detectQuality ?? true;
  const useFastOkRuPlayback = Boolean(options.fastOkRuPlayback && !deps.healthChecker);
  const safeFetch = createSafePublicFetch(deps.fetchFn ?? fetch, deps.dnsLookup);

  const okRu = normalizeOkRuUrl(normalizedUrl);
  if (okRu) {
    const metadata = await fetchOkRuMetadata(okRu.embedUrl, safeFetch);
    if (!metadata) {
      throw new CustomSourceError(
        "No se pudo leer el video de OK.ru. Verifica que el enlace sea público y siga activo.",
        422,
      );
    }

    if (useFastOkRuPlayback) {
      for (const hlsUrl of metadata.hlsUrls) {
        if (await isPublicSourceUrl(hlsUrl, deps.dnsLookup)) {
          return {
            streamUrl: hlsUrl,
            mediaType: "hls",
            referer: OKRU_REFERER,
            hostName: "OK.ru",
            videoTitle: metadata.title,
            durationSeconds: metadata.durationSeconds,
            maxQualityHeight: metadata.maxQualityHeight,
            availableQualities: metadata.availableQualities,
          };
        }
      }

      if (
        metadata.mp4Url &&
        (await isPublicSourceUrl(metadata.mp4Url, deps.dnsLookup))
      ) {
        return {
          streamUrl: metadata.mp4Url,
          mediaType: "mp4",
          referer: OKRU_REFERER,
          hostName: "OK.ru",
          videoTitle: metadata.title,
          durationSeconds: metadata.durationSeconds,
          maxQualityHeight: metadata.maxQualityHeight,
          availableQualities: metadata.availableQualities,
        };
      }

      throw new CustomSourceError(
        "El video de OK.ru existe pero su stream no respondió correctamente.",
        422,
      );
    }

    for (const hlsUrl of metadata.hlsUrls) {
      const probe = await probeStreamUrl(
        hlsUrl,
        "hls",
        OKRU_REFERER,
        deps,
        safeFetch,
      );
      if (probe.healthy) {
        const effectiveReferer = probe.effectiveReferer || OKRU_REFERER;
        const qualities =
          metadata.maxQualityHeight !== null
            ? {
                maxQualityHeight: metadata.maxQualityHeight,
                availableQualities: metadata.availableQualities,
              }
            : shouldDetectQuality
              ? await detectHlsMasterQualities(hlsUrl, effectiveReferer, safeFetch)
              : { maxQualityHeight: null, availableQualities: [] };
        return {
          streamUrl: hlsUrl,
          mediaType: "hls",
          referer: effectiveReferer,
          hostName: "OK.ru",
          videoTitle: metadata.title,
          durationSeconds: metadata.durationSeconds,
          maxQualityHeight: qualities.maxQualityHeight,
          availableQualities: qualities.availableQualities,
        };
      }
    }

    if (metadata.mp4Url) {
      const probe = await probeStreamUrl(
        metadata.mp4Url,
        "mp4",
        OKRU_REFERER,
        deps,
        safeFetch,
      );
      if (probe.healthy) {
        return {
          streamUrl: metadata.mp4Url,
          mediaType: "mp4",
          referer: probe.effectiveReferer || OKRU_REFERER,
          hostName: "OK.ru",
          videoTitle: metadata.title,
          durationSeconds: metadata.durationSeconds,
          maxQualityHeight: metadata.maxQualityHeight,
          availableQualities: metadata.availableQualities,
        };
      }
    }

    throw new CustomSourceError(
      "El video de OK.ru existe pero su stream no respondió correctamente.",
      422,
    );
  }

  const mediaFire = normalizeMediaFireUrl(normalizedUrl);
  if (mediaFire) {
    const metadata = await fetchMediaFireMetadata(mediaFire.fileUrl, safeFetch);
    if (!metadata) {
      throw new CustomSourceError(
        "No se pudo obtener el enlace de descarga desde MediaFire. Verifica que el archivo sea público y siga disponible.",
        422,
      );
    }

    const probe = await probeStreamUrl(
      metadata.downloadUrl,
      "mp4",
      MEDIAFIRE_REFERER,
      deps,
      safeFetch,
    );
    if (!probe.healthy) {
      throw new CustomSourceError(
        "El archivo de MediaFire no contiene un video reproducible válido.",
        422,
      );
    }

    return {
      streamUrl: metadata.downloadUrl,
      mediaType: "mp4",
      referer: probe.effectiveReferer || MEDIAFIRE_REFERER,
      hostName: "MediaFire",
      videoTitle: metadata.fileName,
      durationSeconds: null,
      maxQualityHeight: null,
      availableQualities: [],
    };
  }

  const extractor = findHosterExtractor("", normalizedUrl);
  if (extractor) {
    const referer = deriveOriginReferer(normalizedUrl);
    const candidates = await extractHosterCandidateUrls(
      extractor,
      normalizedUrl,
      { referer, fetchFn: safeFetch },
    );

    if (candidates.length === 0) {
      throw new CustomSourceError(
        `No se pudo extraer un stream reproducible desde ${formatHosterDisplayName(extractor.name)}.`,
        422,
      );
    }

    const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
    for (const candidateUrl of candidates) {
      const probe = await probeStreamUrl(
        candidateUrl,
        mediaType,
        referer,
        deps,
        safeFetch,
      );
      if (probe.healthy) {
        const effectiveReferer = probe.effectiveReferer || referer;
        const qualities =
          shouldDetectQuality && mediaType === "hls"
            ? await detectHlsMasterQualities(candidateUrl, effectiveReferer, safeFetch)
            : { maxQualityHeight: null, availableQualities: [] };
        return {
          streamUrl: candidateUrl,
          mediaType,
          referer: effectiveReferer,
          hostName: formatHosterDisplayName(extractor.name),
          videoTitle: "",
          durationSeconds: null,
          maxQualityHeight: qualities.maxQualityHeight,
          availableQualities: qualities.availableQualities,
        };
      }
    }

    throw new CustomSourceError(
      `El enlace de ${formatHosterDisplayName(extractor.name)} no devolvió un stream reproducible.`,
      422,
    );
  }

  const directMediaType = detectDirectMediaType(normalizedUrl);
  if (directMediaType) {
    const referer = deriveOriginReferer(normalizedUrl);
    const probe = await probeStreamUrl(
      normalizedUrl,
      directMediaType,
      referer,
      deps,
      safeFetch,
    );
    if (!probe.healthy) {
      throw new CustomSourceError(
        "El enlace directo no respondió con un stream reproducible.",
        422,
      );
    }

    const effectiveReferer = probe.effectiveReferer || referer;
    const qualities =
      shouldDetectQuality && directMediaType === "hls"
        ? await detectHlsMasterQualities(normalizedUrl, effectiveReferer, safeFetch)
        : { maxQualityHeight: null, availableQualities: [] };

    return {
      streamUrl: normalizedUrl,
      mediaType: directMediaType,
      referer: effectiveReferer,
      hostName: "Directo",
      videoTitle: "",
      durationSeconds: null,
      maxQualityHeight: qualities.maxQualityHeight,
      availableQualities: qualities.availableQualities,
    };
  }

  throw new CustomSourceError(
    "Servidor no soportado. Pega un enlace o <iframe> de OK.ru, MediaFire, Vidara, VOE, StreamWish, Doodstream, VidHide, Fastream, Dropload, SuperVideo, Vimeos o una URL directa .m3u8/.mp4.",
    400,
  );
}

function canonicalizeCustomSourceUrl(extractedUrl: string): {
  canonicalUrl: string;
  okRuEmbedUrl: string | null;
} {
  const okRu = normalizeOkRuUrl(extractedUrl);
  if (okRu) {
    return { canonicalUrl: okRu.embedUrl, okRuEmbedUrl: okRu.embedUrl };
  }
  const mediaFire = normalizeMediaFireUrl(extractedUrl);
  if (mediaFire) {
    return { canonicalUrl: mediaFire.fileUrl, okRuEmbedUrl: null };
  }
  return { canonicalUrl: extractedUrl, okRuEmbedUrl: null };
}

function buildProxiedStreamUrl(resolved: ResolvedPlayableCandidate): string {
  return resolved.mediaType === "mp4"
    ? formatDirectVideoProxyUrl(resolved.streamUrl, resolved.referer)
    : formatM3u8ProxyUrl(resolved.streamUrl, resolved.referer, false);
}

export async function validateAndProbeCustomSource(
  rawInput: string,
  deps: CustomSourceServiceDeps = {},
): Promise<ValidatedCustomSource> {
  const extractedUrl = extractInputUrl(rawInput);
  if (!extractedUrl) {
    throw new CustomSourceError(
      "Pega una URL válida o un código <iframe>.",
      400,
    );
  }

  const { canonicalUrl } = canonicalizeCustomSourceUrl(extractedUrl);

  await assertPublicSourceUrl(canonicalUrl, deps.dnsLookup);

  const resolved = await probeAndResolveNormalizedUrl(canonicalUrl, deps);
  return {
    normalizedUrl: canonicalUrl,
    hostName: resolved.hostName,
    mediaType: resolved.mediaType,
    videoTitle: resolved.videoTitle,
    durationSeconds: resolved.durationSeconds,
    maxQualityHeight: resolved.maxQualityHeight,
    availableQualities: resolved.availableQualities,
  };
}

export async function previewCustomSourceInput(
  rawInput: string,
  deps: CustomSourceServiceDeps = {},
): Promise<CustomSourcePreview> {
  const extractedUrl = extractInputUrl(rawInput);
  if (!extractedUrl) {
    throw new CustomSourceError(
      "Pega una URL válida o un código <iframe>.",
      400,
    );
  }

  const { canonicalUrl, okRuEmbedUrl } = canonicalizeCustomSourceUrl(extractedUrl);

  await assertPublicSourceUrl(canonicalUrl, deps.dnsLookup);

  const resolved = await probeAndResolveNormalizedUrl(canonicalUrl, deps);
  return {
    normalizedUrl: canonicalUrl,
    hostName: resolved.hostName,
    mediaType: resolved.mediaType,
    videoTitle: resolved.videoTitle,
    durationSeconds: resolved.durationSeconds,
    maxQualityHeight: resolved.maxQualityHeight,
    availableQualities: resolved.availableQualities,
    streamUrl: buildProxiedStreamUrl(resolved),
    referer: resolved.referer,
    okRuEmbedUrl,
  };
}

export async function resolveCustomSourceStream(
  sourceId: string,
  deps: CustomSourceServiceDeps = {},
): Promise<Url> {
  const trimmedId = sourceId.trim();
  if (!trimmedId) {
    throw new CustomSourceError("Identificador de fuente inválido.", 400);
  }

  const record = getCustomSourceById(trimmedId, { db: deps.db });
  if (!record) {
    throw new CustomSourceError("Fuente personalizada no encontrada.", 404);
  }

  await assertPublicSourceUrl(record.sourceUrl, deps.dnsLookup);

  const isOkRuSource = normalizeOkRuUrl(record.sourceUrl) !== null;
  if (isOkRuSource && !deps.healthChecker) {
    const cached = getCachedOkRuPlayback(record.sourceUrl);
    if (cached) {
      return cached;
    }
  }

  const resolved = await probeAndResolveNormalizedUrl(record.sourceUrl, deps, {
    detectQuality: false,
    fastOkRuPlayback: isOkRuSource,
  });
  const streamResult: Url = {
    url: buildProxiedStreamUrl(resolved),
    directSegments: false,
    referer: resolved.referer,
  };

  if (isOkRuSource && !deps.healthChecker) {
    setCachedOkRuPlayback(record.sourceUrl, streamResult);
  }

  return streamResult;
}
