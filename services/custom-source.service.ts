import type { Database as DatabaseType } from "better-sqlite3";
import type { Url } from "@/types/movie";
import {
  OKRU_REFERER,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  extractIframeSrc,
  fetchOkRuMetadata,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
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
const DIRECT_HLS_PATH_REGEX = /\.m3u8(?:$|\?)/i;
const DIRECT_MP4_PATH_REGEX = /\.(?:mp4|webm|mkv)(?:$|\?)/i;

const HOSTER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  okru: "OK.ru",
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
): Promise<ResolvedPlayableCandidate> {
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

    for (const hlsUrl of metadata.hlsUrls) {
      const probe = await probeStreamUrl(
        hlsUrl,
        "hls",
        OKRU_REFERER,
        deps,
        safeFetch,
      );
      if (probe.healthy) {
        return {
          streamUrl: hlsUrl,
          mediaType: "hls",
          referer: probe.effectiveReferer || OKRU_REFERER,
          hostName: "OK.ru",
          videoTitle: metadata.title,
          durationSeconds: metadata.durationSeconds,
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
        };
      }
    }

    throw new CustomSourceError(
      "El video de OK.ru existe pero su stream no respondió correctamente.",
      422,
    );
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
        return {
          streamUrl: candidateUrl,
          mediaType,
          referer: probe.effectiveReferer || referer,
          hostName: formatHosterDisplayName(extractor.name),
          videoTitle: "",
          durationSeconds: null,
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

    return {
      streamUrl: normalizedUrl,
      mediaType: directMediaType,
      referer: probe.effectiveReferer || referer,
      hostName: "Directo",
      videoTitle: "",
      durationSeconds: null,
    };
  }

  throw new CustomSourceError(
    "Servidor no soportado. Pega un enlace o <iframe> de OK.ru, Vidara, VOE, StreamWish, Doodstream, VidHide, Fastream, Dropload, SuperVideo, Vimeos o una URL directa .m3u8/.mp4.",
    400,
  );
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

  const okRu = normalizeOkRuUrl(extractedUrl);
  const canonicalUrl = okRu ? okRu.embedUrl : extractedUrl;

  await assertPublicSourceUrl(canonicalUrl, deps.dnsLookup);

  const resolved = await probeAndResolveNormalizedUrl(canonicalUrl, deps);
  return {
    normalizedUrl: canonicalUrl,
    hostName: resolved.hostName,
    mediaType: resolved.mediaType,
    videoTitle: resolved.videoTitle,
    durationSeconds: resolved.durationSeconds,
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

  const resolved = await probeAndResolveNormalizedUrl(record.sourceUrl, deps);
  const proxiedUrl =
    resolved.mediaType === "mp4"
      ? formatDirectVideoProxyUrl(resolved.streamUrl, resolved.referer)
      : formatM3u8ProxyUrl(resolved.streamUrl, resolved.referer, false);

  return {
    url: proxiedUrl,
    directSegments: false,
    referer: resolved.referer,
  };
}
