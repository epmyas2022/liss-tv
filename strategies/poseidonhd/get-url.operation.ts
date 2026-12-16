import type { GetUrlOptions, StrategyGetUrl, Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  findHosterExtractor,
  formatM3u8ProxyUrl,
  getHosterPriority,
  verifyHlsManifestHealth,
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

    const resolvedStreams: Array<{ proxyUrl: string; referer: string }> = [];
    const seenM3u8 = new Set<string>();

    for (const candidate of candidates) {
      if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) break;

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

      const rawStreamUrl = await extractor.extract(embedUrl, {
        referer: embedOrigin,
        fetchFn: this.fetchFn,
      });
      if (!rawStreamUrl || seenM3u8.has(rawStreamUrl)) continue;
      seenM3u8.add(rawStreamUrl);

      const isHealthy = this.healthChecker
        ? await this.healthChecker(rawStreamUrl, embedOrigin)
        : await verifyHlsManifestHealth(rawStreamUrl, embedOrigin, this.fetchFn);

      if (!isHealthy) continue;

      resolvedStreams.push({
        proxyUrl: formatM3u8ProxyUrl(rawStreamUrl, embedOrigin, true),
        referer: embedOrigin,
      });
    }

    if (resolvedStreams.length === 0) {
      throw new PoseidonHdError(
        `[${POSEIDONHD_PROVIDER_ID}] Could not extract a healthy stream for ${targetUrl}`,
        422,
      );
    }

    const primary = resolvedStreams[0];
    const fallback = resolvedStreams[1];

    return {
      url: primary.proxyUrl,
      ...(fallback ? { fallbackUrl: fallback.proxyUrl } : {}),
      referer: primary.referer,
      directSegments: true,
    };
  }
}
