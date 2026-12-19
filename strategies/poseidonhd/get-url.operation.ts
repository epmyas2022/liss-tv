import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatM3u8ProxyUrl,
  getHosterPriority,
  isDegradedStreamHost,
  orderResolvedStreamsByReliability,
  type DetailedStreamHealthChecker,
  type HosterExtractor,
  type StreamHealthChecker,
} from "@/strategies/_shared/extractors/index";
import {
  extractNextDataProps,
  PoseidonHdError,
  poseidonHdFetch,
  resolvePoseidonPlayerUrl,
} from "@/strategies/poseidonhd/client";
import { toPoseidonUpstreamUrl } from "@/strategies/poseidonhd/get-detail.operation";
import {
  POSEIDONHD_PROVIDER_ID,
  type PoseidonDetailPageProps,
  type PoseidonVideoSource,
  type PoseidonVideosByLang,
} from "@/strategies/poseidonhd/types";

const MAX_RESOLVED_STREAMS = 2;
const PREFERRED_LANGUAGES: readonly (keyof PoseidonVideosByLang)[] = [
  "latino",
  "spanish",
  "english",
];

export interface PoseidonHdGetUrlDeps {
  fetchFn?: typeof fetch;
  extractors?: readonly HosterExtractor[];
  healthChecker?: StreamHealthChecker;
}

interface PrioritizedCandidate {
  server: string;
  playerUrl: string;
  langIndex: number;
  hosterPriority: number;
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function resolveEpisodeTargetUrl(path: string, options?: GetUrlOptions): string {
  const base = toPoseidonUpstreamUrl(path);
  if (/\/temporada\/\d+\/episodio\/\d+/i.test(base)) {
    return base;
  }

  const hashMatch = path.match(/#s(\d+)-e(\d+)/i);
  const season =
    parsePositiveInt(options?.season) ??
    (hashMatch ? parsePositiveInt(hashMatch[1]) : undefined) ??
    parsePositiveInt(options?.detailContext?.season);
  const episode =
    parsePositiveInt(options?.episode) ??
    (hashMatch ? parsePositiveInt(hashMatch[2]) : undefined) ??
    parsePositiveInt(options?.detailContext?.episode);

  if (season !== undefined && episode !== undefined && /\/serie\//i.test(base)) {
    return `${base.replace(/\/+$/, "")}/temporada/${season}/episodio/${episode}`;
  }

  return base;
}

export function collectPrioritizedVideoCandidates(
  videos: PoseidonVideosByLang | undefined,
  extractors: readonly HosterExtractor[] = DEFAULT_HOSTER_EXTRACTORS,
): PrioritizedCandidate[] {
  if (!videos) return [];

  const candidates: PrioritizedCandidate[] = [];
  const seenUrls = new Set<string>();

  PREFERRED_LANGUAGES.forEach((lang, langIndex) => {
    const entries: PoseidonVideoSource[] = videos[lang] ?? [];
    for (const entry of entries) {
      const playerUrl = entry.result?.trim();
      const server = entry.cyberlocker?.trim() ?? "";
      if (!playerUrl || seenUrls.has(playerUrl)) continue;
      seenUrls.add(playerUrl);

      const hosterPriority = getHosterPriority(server, "", extractors);
      if (hosterPriority === Number.MAX_SAFE_INTEGER) {
        continue;
      }

      candidates.push({
        server,
        playerUrl,
        langIndex,
        hosterPriority,
      });
    }
  });

  candidates.sort((a, b) => {
    if (a.langIndex !== b.langIndex) return a.langIndex - b.langIndex;
    return a.hosterPriority - b.hosterPriority;
  });

  return candidates;
}

export class GetUrl implements StrategyGetUrl {
  private readonly fetchFn?: typeof fetch;
  private readonly extractors: readonly HosterExtractor[];
  private readonly healthChecker?: StreamHealthChecker;

  constructor(deps?: PoseidonHdGetUrlDeps) {
    this.fetchFn = deps?.fetchFn;
    this.extractors = deps?.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
    this.healthChecker = deps?.healthChecker;
  }

  private resolveHealthChecker(): DetailedStreamHealthChecker {
    if (this.healthChecker) {
      const legacyChecker = this.healthChecker;
      return async (m3u8Url, referer) => {
        const ok = await legacyChecker(m3u8Url, referer);
        return ok
          ? { status: "healthy", effectiveReferer: referer }
          : { status: "dead", reason: "custom-health-checker" };
      };
    }
    return (m3u8Url, referer) => checkHlsManifestHealth(m3u8Url, referer, this.fetchFn);
  }

  async operation(path: string, options?: GetUrlOptions): Promise<Url> {
    const targetUrl = resolveEpisodeTargetUrl(path, options);
    const html = await poseidonHdFetch(targetUrl, { fetchFn: this.fetchFn });
    const props = extractNextDataProps<PoseidonDetailPageProps>(html);
    const videos = props?.thisMovie?.videos ?? props?.episode?.videos;

    const candidates = collectPrioritizedVideoCandidates(videos, this.extractors);
    if (candidates.length === 0) {
      throw new PoseidonHdError(
        `[${POSEIDONHD_PROVIDER_ID}] No supported video sources found for ${targetUrl}`,
        404,
      );
    }

    const checkHealth = this.resolveHealthChecker();
    const resolvedStreams: Array<{ m3u8Url: string; referer: string }> = [];
    let unverifiedFallback: { m3u8Url: string; referer: string } | null = null;
    const seenM3u8 = new Set<string>();

    for (const candidate of candidates) {
      const hasReliableStream = resolvedStreams.some(
        (stream) => !isDegradedStreamHost(stream.m3u8Url),
      );
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS && hasReliableStream) break;

      const embedUrl = await resolvePoseidonPlayerUrl(candidate.playerUrl, {
        fetchFn: this.fetchFn,
      });
      if (!embedUrl) continue;

      const extractor = findHosterExtractor(
        candidate.server,
        embedUrl,
        this.extractors,
      );
      if (!extractor) continue;

      let embedOrigin: string;
      try {
        embedOrigin = `${new URL(embedUrl).origin}/`;
      } catch {
        embedOrigin = targetUrl;
      }

      const candidateUrls = await extractHosterCandidateUrls(extractor, embedUrl, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });

      for (const rawStreamUrl of candidateUrls) {
        if (seenM3u8.has(rawStreamUrl)) continue;
        seenM3u8.add(rawStreamUrl);

        const health = await checkHealth(rawStreamUrl, embedOrigin);
        if (health.status === "healthy") {
          resolvedStreams.push({
            m3u8Url: rawStreamUrl,
            referer: health.effectiveReferer || embedOrigin,
          });
          break;
        }

        if (health.status === "transient_failure") {
          if (
            !unverifiedFallback ||
            (isDegradedStreamHost(unverifiedFallback.m3u8Url) &&
              !isDegradedStreamHost(rawStreamUrl))
          ) {
            unverifiedFallback = { m3u8Url: rawStreamUrl, referer: embedOrigin };
          }
        }
      }
    }

    if (resolvedStreams.length === 0 && unverifiedFallback) {
      resolvedStreams.push(unverifiedFallback);
    }

    if (resolvedStreams.length === 0) {
      throw new PoseidonHdError(
        `[${POSEIDONHD_PROVIDER_ID}] Could not extract a healthy stream for ${targetUrl}`,
        422,
      );
    }

    const ordered = orderResolvedStreamsByReliability(resolvedStreams);
    const primary = ordered[0];
    const fallback = ordered[1];

    return {
      url: formatM3u8ProxyUrl(primary.m3u8Url, primary.referer, true),
      ...(fallback
        ? { fallbackUrl: formatM3u8ProxyUrl(fallback.m3u8Url, fallback.referer, true) }
        : {}),
      referer: primary.referer,
      directSegments: true,
    };
  }
}
