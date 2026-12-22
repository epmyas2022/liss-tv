import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  getHosterPriority,
  type DetailedStreamHealthChecker,
  type HosterExtractor,
  type HosterMediaType,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import { Cuevana3Error, cuevana3Fetch, extractCuevana3NextData, resolveCuevana3PlayerUrl } from "./client";
import { CUEVANA3_HOSTER_EXTRACTORS } from "./extractors";
import {
  buildCuevana3EpisodeSlug,
  parseCuevana3Link,
  toCuevana3UpstreamUrl,
} from "./get-detail.operation";
import {
  CUEVANA3_BASE_URL,
  CUEVANA3_PROVIDER_ID,
  type Cuevana3DetailPageProps,
  type Cuevana3VideosByLang,
} from "./types";

const MAX_RESOLVED_STREAMS = 2;
const FALLBACK_SEARCH_BUDGET_MS = 8_000;
const PREFERRED_LANGUAGES: readonly (keyof Cuevana3VideosByLang)[] = ["latino", "spanish", "english"];

export interface Cuevana3GetUrlDeps {
  fetchFn?: typeof fetch;
  extractors?: readonly HosterExtractor[];
  healthChecker?: StreamHealthChecker;
  nowFn?: () => number;
}

interface PlayerCandidate {
  server: string;
  playerUrl: string;
  langIndex: number;
  hosterPriority: number;
}

interface ResolvedStream {
  url: string;
  referer: string;
  mediaType: HosterMediaType;
}

function parsePositiveInt(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Number(value.trim()) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function resolveEpisodeCoords(path: string, options?: GetUrlOptions): { season?: number; episode?: number } {
  const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
  return {
    season:
      parsePositiveInt(options?.season) ??
      parsePositiveInt(hashMatch?.[1]) ??
      parsePositiveInt(options?.detailContext?.season),
    episode:
      parsePositiveInt(options?.episode) ??
      parsePositiveInt(hashMatch?.[2]) ??
      parsePositiveInt(options?.detailContext?.episode),
  };
}

export function resolveCuevana3TargetUrl(path: string, options?: GetUrlOptions): string {
  const rawEpisodeSlug =
    options?.detailContext?.episodeSlug ?? options?.params?.episodeSlug;
  if (typeof rawEpisodeSlug === "string" && rawEpisodeSlug.trim()) {
    const cleanEp = rawEpisodeSlug.trim().replace(/^\/?episodio\//i, "").replace(/\/+$/, "");
    return `${CUEVANA3_BASE_URL}/episodio/${cleanEp}`;
  }

  const parsed = parseCuevana3Link(path);
  if (parsed?.kind !== "serie") return toCuevana3UpstreamUrl(path);

  const { season, episode } = resolveEpisodeCoords(path, options);
  if (season === undefined || episode === undefined) return toCuevana3UpstreamUrl(path);

  return `${CUEVANA3_BASE_URL}/episodio/${buildCuevana3EpisodeSlug(parsed.slug, season, episode)}`;
}

function buildOrderedLanguages(preferredLang?: string): readonly (keyof Cuevana3VideosByLang)[] {
  const lower = (preferredLang ?? "").toLowerCase();
  if (lower.includes("esp") || lower.includes("cas")) {
    return ["spanish", "latino", "english"];
  }
  if (lower.includes("sub") || lower.includes("eng")) {
    return ["english", "latino", "spanish"];
  }
  return PREFERRED_LANGUAGES;
}

export function collectCuevana3PlayerCandidates(
  videos: Cuevana3VideosByLang | undefined,
  extractors: readonly HosterExtractor[],
  preferredLang?: string,
): PlayerCandidate[] {
  const candidates: PlayerCandidate[] = [];
  const seen = new Set<string>();

  buildOrderedLanguages(preferredLang).forEach((lang, langIndex) => {
    for (const entry of videos?.[lang] ?? []) {
      const playerUrl = entry.result?.trim();
      const server = entry.cyberlocker?.trim() ?? "";
      if (!playerUrl || seen.has(playerUrl)) continue;
      seen.add(playerUrl);

      const hosterPriority = getHosterPriority(server, "", extractors);
      if (hosterPriority === Number.MAX_SAFE_INTEGER) continue;
      candidates.push({ server, playerUrl, langIndex, hosterPriority });
    }
  });

  return candidates.sort((a, b) => a.langIndex - b.langIndex || a.hosterPriority - b.hosterPriority);
}

function formatProxyUrl(stream: ResolvedStream): string {
  if (stream.mediaType === "mp4") return formatDirectVideoProxyUrl(stream.url, stream.referer);
  // Hoster tokens are bound to the server IP, so segments must stay behind our proxy.
  return formatM3u8ProxyUrl(stream.url, stream.referer, false);
}

function resolveEmbedOrigin(embedUrl: string, fallback: string): string {
  try {
    return `${new URL(embedUrl).origin}/`;
  } catch {
    return fallback;
  }
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];
  private readonly healthChecker?: StreamHealthChecker;
  private readonly nowFn: () => number;

  constructor(deps?: Cuevana3GetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.extractors = deps?.extractors ?? CUEVANA3_HOSTER_EXTRACTORS;
    this.healthChecker = deps?.healthChecker;
    this.nowFn = deps?.nowFn ?? Date.now;
  }

  private buildHealthChecker(mediaType: HosterMediaType): DetailedStreamHealthChecker {
    if (this.healthChecker) {
      const custom = this.healthChecker;
      return async (url, referer) =>
        (await custom(url, referer))
          ? { status: "healthy", effectiveReferer: referer }
          : { status: "dead", reason: "custom-health-checker" };
    }
    if (mediaType === "mp4") {
      return (url, referer) => checkDirectVideoHealth(url, referer, this.fetchFn);
    }
    return (url, referer) => checkHlsManifestHealth(url, referer, this.fetchFn);
  }

  private async resolveCandidate(
    candidate: PlayerCandidate,
    pageUrl: string,
    seenUrls: Set<string>,
  ): Promise<{ healthy?: ResolvedStream; transient?: ResolvedStream }> {
    const embedUrl = await resolveCuevana3PlayerUrl(candidate.playerUrl, pageUrl, this.fetchFn);
    if (!embedUrl) return {};

    const extractor = findHosterExtractor(candidate.server, embedUrl, this.extractors);
    if (!extractor) return {};

    const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
    const embedOrigin = resolveEmbedOrigin(embedUrl, pageUrl);
    const checkHealth = this.buildHealthChecker(mediaType);
    const streamUrls = await extractHosterCandidateUrls(extractor, embedUrl, {
      referer: embedOrigin,
      fetchFn: this.fetchFn,
    });

    let transient: ResolvedStream | undefined;
    for (const url of streamUrls) {
      if (seenUrls.has(url)) continue;
      seenUrls.add(url);
      const health = await checkHealth(url, embedOrigin);
      if (health.status === "healthy") {
        return { healthy: { url, referer: health.effectiveReferer || embedOrigin, mediaType } };
      }
      if (health.status === "transient_failure" && !transient) {
        transient = { url, referer: embedOrigin, mediaType };
      }
    }
    return { transient };
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const startedAt = this.nowFn();
    const pageUrl = resolveCuevana3TargetUrl(path, options);
    const html = await cuevana3Fetch(pageUrl, { fetchFn: this.fetchFn });
    const props = extractCuevana3NextData<Cuevana3DetailPageProps>(html);
    const videos = props?.thisMovie?.videos ?? props?.episode?.videos;

    const preferredLang =
      options?.language ||
      (typeof options?.params?.lang === "string" ? options.params.lang : undefined);
    const candidates = collectCuevana3PlayerCandidates(videos, this.extractors, preferredLang);
    if (candidates.length === 0) {
      throw new Cuevana3Error(`[${CUEVANA3_PROVIDER_ID}] No supported video sources found for ${pageUrl}`, 404);
    }

    const resolved: ResolvedStream[] = [];
    let unverifiedFallback: ResolvedStream | undefined;
    const seenUrls = new Set<string>();

    for (const candidate of candidates) {
      if (resolved.length >= MAX_RESOLVED_STREAMS) break;
      if (resolved.length >= 1 && this.nowFn() - startedAt >= FALLBACK_SEARCH_BUDGET_MS) break;
      const { healthy, transient } = await this.resolveCandidate(candidate, pageUrl, seenUrls);
      if (healthy) resolved.push(healthy);
      unverifiedFallback ??= transient;
    }

    if (resolved.length === 0 && unverifiedFallback) resolved.push(unverifiedFallback);
    if (resolved.length === 0) {
      throw new Cuevana3Error(`[${CUEVANA3_PROVIDER_ID}] Could not extract a playable stream for ${pageUrl}`, 422);
    }

    const [primary, fallback] = resolved;
    return {
      url: formatProxyUrl(primary),
      ...(fallback ? { fallbackUrl: formatProxyUrl(fallback) } : {}),
      referer: primary.referer,
      directSegments: false,
      headers: { Referer: primary.referer },
    };
  }
}
