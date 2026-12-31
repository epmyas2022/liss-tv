import type { MediaType, Url } from "@/types/movie";
import {
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  type DetailedStreamHealthChecker,
  type HosterMediaType,
} from "@/strategies/_shared/extractors/index";
import {
  getEffectiveStremioAddons,
  normalizeAddonUrls,
  validatePublicAddonUrl,
  validatePublicAddonUrlWithDns,
  type DnsLookupFn,
  type StremioAddonRecord,
} from "./stremio-addon.store";

const MANIFEST_TIMEOUT_MS = 6_000;
const STREAM_QUERY_TIMEOUT_MS = 5_000;
const MAX_HEALTH_CHECKS = 8;
const MAX_REDIRECT_HOPS = 3;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEPRECATION_PATTERN = /\b(deprecated|discontinued|sunset|retired|no longer available)\b/i;

export class StremioAddonError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "StremioAddonError";
    this.statusCode = statusCode;
  }
}

export interface StremioAddonManifestSummary {
  id: string;
  name: string;
  description: string;
  manifestUrl: string;
  baseUrl: string;
  types: string[];
}

export interface StremioStreamQuery {
  type: MediaType;
  imdbId: string;
  season?: number;
  episode?: number;
}

export interface StremioResolvedStreamCandidate {
  addonId: string;
  addonName: string;
  url: string;
  label: string;
  languageScore: number;
  qualityScore: number;
  totalScore: number;
  mediaType: HosterMediaType;
  referer?: string;
  headers: Record<string, string>;
}

export interface StremioClientDeps {
  fetchFn?: typeof fetch;
  lookupFn?: DnsLookupFn;
  addons?: StremioAddonRecord[];
  timeoutMs?: number;
  healthChecker?: DetailedStreamHealthChecker;
}

interface RawStremioManifest {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  resources?: unknown;
  types?: unknown;
}

interface RawStremioStream {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  url?: unknown;
  infoHash?: unknown;
  externalUrl?: unknown;
  behaviorHints?: {
    proxyHeaders?: {
      request?: Record<string, unknown>;
    };
  };
}

function manifestSupportsStreamResource(resources: unknown): boolean {
  if (!Array.isArray(resources)) return false;
  for (const entry of resources) {
    if (typeof entry === "string" && entry.toLowerCase() === "stream") {
      return true;
    }
    if (
      entry &&
      typeof entry === "object" &&
      "name" in entry &&
      typeof (entry as { name?: unknown }).name === "string" &&
      (entry as { name: string }).name.toLowerCase() === "stream"
    ) {
      return true;
    }
  }
  return false;
}

async function assertPublicTarget(
  url: string,
  deps: StremioClientDeps,
  allowHttp = false,
): Promise<boolean> {
  const shouldRunDns = !deps.fetchFn || Boolean(deps.lookupFn);
  if (shouldRunDns) {
    const check = await validatePublicAddonUrlWithDns(url, {
      lookupFn: deps.lookupFn,
      allowHttp,
    });
    return check.ok;
  }
  return validatePublicAddonUrl(url, { allowHttp }).ok;
}

async function safePublicFetch(
  initialUrl: string,
  init: RequestInit,
  deps: StremioClientDeps,
  allowHttp = false,
): Promise<Response> {
  const fetchImpl = deps.fetchFn ?? fetch;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const ok = await assertPublicTarget(currentUrl, deps, allowHttp);
    if (!ok) {
      throw new StremioAddonError(
        "Solicitud bloqueada: destino privado, local o no permitido.",
        403,
      );
    }

    const res = await fetchImpl(currentUrl, {
      ...init,
      redirect: "manual",
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location || hop === MAX_REDIRECT_HOPS) {
        throw new StremioAddonError("Redirección inválida o demasiados saltos.", 400);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return res;
  }

  throw new StremioAddonError("Demasiadas redirecciones al consultar el addon.", 400);
}

export async function fetchAndValidateAddonManifest(
  rawUrl: string,
  deps: StremioClientDeps = {},
): Promise<StremioAddonManifestSummary> {
  const { manifestUrl, baseUrl } = normalizeAddonUrls(rawUrl);

  let res: Response;
  try {
    res = await safePublicFetch(
      manifestUrl,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(deps.timeoutMs ?? MANIFEST_TIMEOUT_MS),
      },
      deps,
      false,
    );
  } catch (err) {
    if (err instanceof StremioAddonError) throw err;
    throw new StremioAddonError(
      `No se pudo conectar con el manifest del addon: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!res.ok) {
    throw new StremioAddonError(
      `El manifest del addon respondió HTTP ${res.status}`,
      res.status,
    );
  }

  let parsed: RawStremioManifest;
  try {
    parsed = (await res.json()) as RawStremioManifest;
  } catch {
    throw new StremioAddonError("La URL no devolvió un JSON de manifest Stremio válido.");
  }

  const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!id || !name) {
    throw new StremioAddonError("El manifest de Stremio no contiene 'id' y 'name'.");
  }

  if (!manifestSupportsStreamResource(parsed.resources)) {
    throw new StremioAddonError(
      `El addon "${name}" no ofrece el recurso "stream" para reproducción.`,
    );
  }

  const types = Array.isArray(parsed.types)
    ? parsed.types.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : ["movie", "series"];

  return {
    id,
    name,
    description: typeof parsed.description === "string" ? parsed.description.trim() : "",
    manifestUrl,
    baseUrl,
    types: types.length > 0 ? types : ["movie", "series"],
  };
}

function scoreLanguage(metaText: string): { score: number; tag?: string } {
  const lower = metaText.toLowerCase();
  if (/\b(latino|latin|lat|es-mx|es-419|audio latino)\b|🇲🇽|🇦🇷|🇨🇴|🇨🇱|🇵🇪|🇻🇪/.test(lower)) {
    return { score: 40, tag: "Latino" };
  }
  if (/\b(castellano|español|espanol|spanish|esp|es-es)\b|🇪🇸/.test(lower)) {
    return { score: 30, tag: "Español" };
  }
  if (/\b(sub|subtitulado|subbed|vose)\b/.test(lower)) {
    return { score: 15, tag: "Sub" };
  }
  if (/\b(english|eng|en-us|en-gb)\b|🇺🇸|🇬🇧/.test(lower)) {
    return { score: 5, tag: "Inglés" };
  }
  if (/\b(original audio|original)\b|🌐/.test(lower)) {
    return { score: 5, tag: "Original" };
  }
  if (/\b(portugu[eê]s|portuguese|dublado)\b|🇧🇷|🇵🇹/.test(lower)) {
    return { score: -10, tag: "Portugués" };
  }
  if (/\b(t[uü]rk[cç]e|turkish)\b|🇹🇷/.test(lower)) {
    return { score: -10, tag: "Turco" };
  }
  if (/\b(fran[cç]ais|french|vff?)\b|🇫🇷/.test(lower)) {
    return { score: -10, tag: "Francés" };
  }
  if (/\b(italiano|italian)\b|🇮🇹/.test(lower)) {
    return { score: -10, tag: "Italiano" };
  }
  if (/\b(deutsch|german)\b|🇩🇪/.test(lower)) {
    return { score: -10, tag: "Alemán" };
  }
  if (/\b(russian|ruso)\b|русский|🇷🇺/.test(lower)) {
    return { score: -10, tag: "Ruso" };
  }
  if (/\b(hindi)\b|हिन्दी|🇮🇳/.test(lower)) {
    return { score: -10, tag: "Hindi" };
  }
  if (/\b(arabic|[aá]rabe)\b|العربية|🇸🇦/.test(lower)) {
    return { score: -10, tag: "Árabe" };
  }
  return { score: 0 };
}

function scoreQuality(metaText: string): { score: number; tag?: string } {
  const lower = metaText.toLowerCase();
  if (/\b(2160p|4k|uhd)\b/.test(lower)) return { score: 12, tag: "4K" };
  if (/\b1080p\b/.test(lower)) return { score: 10, tag: "1080p" };
  if (/\b720p\b/.test(lower)) return { score: 6, tag: "720p" };
  if (/\b(480p|360p|sd)\b/.test(lower)) return { score: 2, tag: "SD" };
  return { score: 0 };
}

function detectMediaType(streamUrl: string): HosterMediaType {
  const lower = streamUrl.toLowerCase();
  if (/\.(mp4|mkv|webm|mov)(?:[?#]|$)/i.test(lower)) {
    return "mp4";
  }
  return "hls";
}

function extractRequestHeaders(stream: RawStremioStream): {
  headers: Record<string, string>;
  referer?: string;
} {
  const headers: Record<string, string> = {};
  let referer: string | undefined;
  const rawHeaders = stream.behaviorHints?.proxyHeaders?.request;
  if (rawHeaders && typeof rawHeaders === "object") {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (typeof value !== "string" || !value.trim()) continue;
      headers[key] = value.trim();
      if (key.toLowerCase() === "referer") {
        referer = value.trim();
      }
    }
  }
  return { headers, referer };
}

function extractQuerySuffix(manifestUrl: string): string {
  try {
    return new URL(manifestUrl).search;
  } catch {
    return "";
  }
}

function buildStreamEndpoint(addon: StremioAddonRecord, target: StremioStreamQuery): string | null {
  const stremioType = target.type === "serie" ? "series" : "movie";
  const cleanImdb = target.imdbId.trim();
  if (!cleanImdb) return null;
  const querySuffix = extractQuerySuffix(addon.manifestUrl);

  if (stremioType === "series") {
    if (
      typeof target.season !== "number" ||
      !Number.isInteger(target.season) ||
      target.season <= 0 ||
      typeof target.episode !== "number" ||
      !Number.isInteger(target.episode) ||
      target.episode <= 0
    ) {
      return null;
    }
    const resourceId = `${cleanImdb}:${target.season}:${target.episode}`;
    return `${addon.baseUrl.replace(/\/+$/, "")}/stream/series/${encodeURIComponent(resourceId)}.json${querySuffix}`;
  }

  return `${addon.baseUrl.replace(/\/+$/, "")}/stream/movie/${encodeURIComponent(cleanImdb)}.json${querySuffix}`;
}

export async function queryStremioAddonStreams(
  target: StremioStreamQuery,
  deps: StremioClientDeps = {},
): Promise<StremioResolvedStreamCandidate[]> {
  const stremioType = target.type === "serie" ? "series" : "movie";
  const allAddons = deps.addons ?? getEffectiveStremioAddons();
  const addons = allAddons.filter(
    (addon) =>
      addon.enabled &&
      (addon.types.length === 0 || addon.types.includes(stremioType)),
  );
  if (addons.length === 0) return [];

  const fetchImpl = deps.fetchFn ?? fetch;
  const timeoutMs = deps.timeoutMs ?? STREAM_QUERY_TIMEOUT_MS;

  const settled = await Promise.allSettled(
    addons.map(async (addon): Promise<StremioResolvedStreamCandidate[]> => {
      const endpoint = buildStreamEndpoint(addon, target);
      if (!endpoint) return [];

      const reqInit: RequestInit = {
        headers: {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      };

      const res =
        addon.source === "db"
          ? await safePublicFetch(endpoint, reqInit, deps, false)
          : await fetchImpl(endpoint, reqInit);
      if (!res.ok) return [];

      const payload = (await res.json()) as { streams?: unknown };
      if (!Array.isArray(payload?.streams)) return [];

      const items: StremioResolvedStreamCandidate[] = [];
      for (const raw of payload.streams) {
        if (!raw || typeof raw !== "object") continue;
        const stream = raw as RawStremioStream;
        const rawUrl = typeof stream.url === "string" ? stream.url.trim() : "";
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) continue;

        if (addon.source === "db") {
          const isPublicStream = await assertPublicTarget(rawUrl, deps, true);
          if (!isPublicStream) continue;
        }

        const namePart = typeof stream.name === "string" ? stream.name.trim() : "";
        const titlePart = typeof stream.title === "string" ? stream.title.trim() : "";
        const descPart = typeof stream.description === "string" ? stream.description.trim() : "";
        const combinedMeta = `${namePart} ${titlePart} ${descPart}`.trim();
        if (DEPRECATION_PATTERN.test(combinedMeta)) continue;

        const lang = scoreLanguage(combinedMeta);
        const qual = scoreQuality(combinedMeta);
        const labelParts = [qual.tag, lang.tag].filter(Boolean);
        const label =
          labelParts.length > 0
            ? labelParts.join(" · ")
            : titlePart.split("\n")[0]?.slice(0, 48) || namePart || addon.name;

        const { headers, referer } = extractRequestHeaders(stream);
        items.push({
          addonId: addon.id,
          addonName: addon.name,
          url: rawUrl,
          label,
          languageScore: lang.score,
          qualityScore: qual.score,
          totalScore: lang.score + qual.score,
          mediaType: detectMediaType(rawUrl),
          referer,
          headers,
        });
      }

      return items;
    }),
  );

  const candidates: StremioResolvedStreamCandidate[] = [];
  const seenUrls = new Set<string>();
  for (const entry of settled) {
    if (entry.status !== "fulfilled") continue;
    for (const item of entry.value) {
      if (seenUrls.has(item.url)) continue;
      seenUrls.add(item.url);
      candidates.push(item);
    }
  }

  candidates.sort((a, b) => b.totalScore - a.totalScore);
  return candidates;
}

export function toProxiedStremioUrl(
  candidate: Pick<StremioResolvedStreamCandidate, "url" | "mediaType" | "referer" | "headers"> & {
    addonId?: string;
  },
): Url {
  const referer = candidate.referer ?? "";
  const proxyUrl =
    candidate.mediaType === "mp4"
      ? formatDirectVideoProxyUrl(candidate.url, referer)
      : formatM3u8ProxyUrl(candidate.url, referer, false);

  return {
    url: proxyUrl,
    directSegments: false,
    provider: candidate.addonId ? `stremio:${candidate.addonId}` : "stremio:fallback",
    ...(referer ? { referer } : {}),
    ...(Object.keys(candidate.headers).length > 0 ? { headers: candidate.headers } : {}),
  };
}

function buildCandidateHealthChecker(
  candidate: StremioResolvedStreamCandidate,
  deps: StremioClientDeps,
): DetailedStreamHealthChecker {
  if (deps.healthChecker) return deps.healthChecker;
  const fetchImpl = deps.fetchFn ?? fetch;
  return candidate.mediaType === "mp4"
    ? (videoUrl, ref) => checkDirectVideoHealth(videoUrl, ref, fetchImpl)
    : (m3u8Url, ref) => checkHlsManifestHealth(m3u8Url, ref, fetchImpl);
}

export async function queryPlayableStremioAddonStreams(
  target: StremioStreamQuery,
  deps: StremioClientDeps = {},
): Promise<StremioResolvedStreamCandidate[]> {
  const candidates = await queryStremioAddonStreams(target, deps);
  if (candidates.length === 0) return [];

  const toCheck = candidates.slice(0, MAX_HEALTH_CHECKS);
  const settled = await Promise.allSettled(
    toCheck.map(async (candidate): Promise<StremioResolvedStreamCandidate | null> => {
      const checker = buildCandidateHealthChecker(candidate, deps);
      const health = await checker(candidate.url, candidate.referer ?? "");
      if (health.status !== "healthy") return null;
      const effectiveReferer = health.effectiveReferer || candidate.referer;
      return {
        ...candidate,
        ...(effectiveReferer ? { referer: effectiveReferer } : {}),
      };
    }),
  );

  const healthy: StremioResolvedStreamCandidate[] = [];
  for (const outcome of settled) {
    if (outcome.status === "fulfilled" && outcome.value) {
      healthy.push(outcome.value);
    }
  }
  return healthy;
}

export async function resolvePlayableStremioStream(
  target: StremioStreamQuery,
  deps: StremioClientDeps = {},
): Promise<Url | null> {
  const candidates = await queryStremioAddonStreams(target, deps);
  if (candidates.length === 0) return null;

  const healthy: Url[] = [];
  let transientFallback: Url | null = null;

  for (const candidate of candidates.slice(0, MAX_HEALTH_CHECKS)) {
    if (healthy.length >= 2) break;
    const checker = buildCandidateHealthChecker(candidate, deps);

    const checkReferer = candidate.referer ?? "";
    const health = await checker(candidate.url, checkReferer);
    const effectiveReferer = health.effectiveReferer ?? candidate.referer;
    const proxied = toProxiedStremioUrl({
      ...candidate,
      referer: effectiveReferer,
    });

    if (health.status === "healthy") {
      healthy.push(proxied);
    } else if (health.status === "transient_failure" && !transientFallback) {
      transientFallback = proxied;
    }
  }

  if (healthy.length === 0) {
    return transientFallback;
  }

  return {
    ...healthy[0],
    ...(healthy[1]?.url ? { fallbackUrl: healthy[1].url } : {}),
  };
}
