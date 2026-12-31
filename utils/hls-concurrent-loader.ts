import { isOkRuCdn, isOkRuReferer, parseContentLength } from "@/utils/m3u8-segment";

interface CachedSegment {
  data: ArrayBuffer;
  timestamp: number;
  durationMs: number;
}

interface HlsFragmentLike {
  sn: number | "initSegment";
  type?: string;
  url?: string;
  level?: number;
  byteRangeStartOffset?: number;
  byteRangeEndOffset?: number;
  levelDetails?: {
    fragments?: HlsFragmentLike[];
  };
}

export interface HlsLoadStats {
  aborted: boolean;
  loaded: number;
  retry: number;
  total: number;
  chunkCount: number;
  bwEstimate: number;
  loading: { start: number; first: number; end: number };
  parsing: { start: number; end: number };
  buffering: { start: number; first: number; end: number };
  trequest: number;
  tfirst: number;
  tload: number;
}

const segmentCache = new Map<string, CachedSegment>();
const pendingPrefetches = new Map<
  string,
  Promise<{ data: ArrayBuffer; durationMs: number } | null>
>();
const levelFragmentsMap = new Map<number, HlsFragmentLike[]>();
const blockedDirectHosts = new Set<string>();

const MAX_CACHE_ITEMS = 24;
const PREFETCH_AHEAD_COUNT = 3;
const OKRU_PREFETCH_AHEAD_COUNT = 1;
const FAST_START_MIN_HEIGHT = 300;
const CACHE_TTL_MS = 120_000;
const DEFAULT_LOADER_TIMEOUT_MS = 35_000;
let hasLoadedFirstFragment = false;

/**
 * Responsive ABR tuning applied exclusively to OK.ru streams so hls.js starts
 * quickly and continuously adapts to real measured throughput (e.g. 336p <-> 448p <-> 720p)
 * instead of getting stuck on the 500 kbps default estimate or stalling at 1080p.
 */
export const OKRU_ABR_HLS_CONFIG = {
  abrEwmaDefaultEstimate: 1_800_000,
  abrEwmaFastVoD: 2,
  abrEwmaSlowVoD: 4,
  abrBandWidthFactor: 0.9,
  abrBandWidthUpFactor: 0.85,
  capLevelToPlayerSize: true,
  fragLoadingTimeOut: 35_000,
  startFragPrefetch: false,
} as const;

export function isOkRuProxiedUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  if (isOkRuCdn(rawUrl)) return true;
  try {
    const parsed = new URL(rawUrl, "https://dummy.local");
    const upstream = parsed.searchParams.get("url");
    if (upstream && isOkRuCdn(upstream)) return true;
    const referer = parsed.searchParams.get("referer");
    return isOkRuReferer(referer);
  } catch {
    return false;
  }
}

function pickHighestLevelIndex(
  levels: ReadonlyArray<{ height?: number; bitrate?: number }>,
): number {
  if (!Array.isArray(levels) || levels.length === 0) return 0;
  let highestIdx = levels.length - 1;
  let maxScore = -1;
  for (let i = 0; i < levels.length; i++) {
    const lvl = levels[i];
    const score =
      (lvl?.height || 0) * 10_000_000 + (lvl?.bitrate || 0) + i;
    if (score >= maxScore) {
      maxScore = score;
      highestIdx = i;
    }
  }
  return highestIdx;
}

export function pickFastStartLevelIndex(
  levels: ReadonlyArray<{ height?: number; bitrate?: number }>,
): number {
  if (!Array.isArray(levels) || levels.length === 0) return 0;

  let bestFastIdx = -1;
  let bestFastScore = Number.POSITIVE_INFINITY;
  let lowestIdx = 0;
  let lowestScore = Number.POSITIVE_INFINITY;

  for (let i = 0; i < levels.length; i++) {
    const lvl = levels[i];
    const height = lvl?.height || 0;
    const bitrate = lvl?.bitrate || 0;
    const score = height * 10_000_000 + bitrate;

    if (score < lowestScore) {
      lowestScore = score;
      lowestIdx = i;
    }

    if (height >= FAST_START_MIN_HEIGHT && score < bestFastScore) {
      bestFastScore = score;
      bestFastIdx = i;
    }
  }

  return bestFastIdx >= 0 ? bestFastIdx : lowestIdx;
}

export const MAX_CONSECUTIVE_SEGMENT_SKIPS = 3;
export const MAX_TOTAL_SEGMENT_SKIPS_BEFORE_FALLBACK = 2;
export const MAX_LOOKAHEAD_SKIP_GAP_SEC = 3.5;
export const SEGMENT_SKIP_OFFSET_SEC = 0.15;
const EOF_SKIP_GUARD_SEC = 0.25;
const RECOVERABLE_FRAG_ERROR_DETAILS = new Set([
  "fragLoadError",
  "fragLoadTimeOut",
]);

export interface DeadSegmentRecoveryFrag {
  sn?: number | "initSegment";
  type?: string;
  level?: number;
  start?: number;
  duration?: number;
}

export interface DeadSegmentRecoveryErrorData {
  fatal?: boolean;
  details?: string;
  frag?: DeadSegmentRecoveryFrag;
}

export interface DeadSegmentRecoveryInstance {
  media?: {
    currentTime: number;
    duration?: number;
  } | null;
  startLoad?: (startPosition?: number) => void;
}

export interface DeadSegmentRecoveryController {
  handleFragError: (
    instance: DeadSegmentRecoveryInstance,
    data: DeadSegmentRecoveryErrorData,
  ) => boolean;
  recordFragLoaded: (sn?: number | "initSegment", type?: string) => void;
  getConsecutiveSkips: () => number;
}

export function clearSegmentCache(): void {
  segmentCache.clear();
  pendingPrefetches.clear();
  levelFragmentsMap.clear();
  hasLoadedFirstFragment = false;
}

export function registerLevelFragments(
  levelIndex: number,
  fragments: HlsFragmentLike[],
): void {
  levelFragmentsMap.set(levelIndex, fragments);
}

export function findAlternateVariantFragmentUrls(
  failedLevel: number,
  sn: number,
): string[] {
  const levels = Array.from(levelFragmentsMap.keys())
    .filter((lvl) => lvl !== failedLevel)
    .sort((a, b) => b - a);

  const urls: string[] = [];
  for (const lvl of levels) {
    const fragments = levelFragmentsMap.get(lvl);
    if (!fragments) continue;
    const match = fragments.find((frag) => frag.sn === sn && typeof frag.url === "string" && frag.url.length > 0);
    if (match?.url && !urls.includes(match.url)) {
      urls.push(match.url);
    }
  }
  return urls;
}

const NON_FATAL_ATTEMPTS_BEFORE_SKIP = 2;

export function createDeadSegmentRecoveryController(options?: {
  maxConsecutiveSkips?: number;
  maxTotalSkips?: number;
  maxLookaheadSkipGapSec?: number;
  skipOffsetSec?: number;
  onDegradedStream?: () => void;
}): DeadSegmentRecoveryController {
  const maxConsecutiveSkips =
    options?.maxConsecutiveSkips ?? MAX_CONSECUTIVE_SEGMENT_SKIPS;
  const maxTotalSkips =
    options?.maxTotalSkips ?? MAX_TOTAL_SEGMENT_SKIPS_BEFORE_FALLBACK;
  const maxLookaheadSkipGapSec =
    options?.maxLookaheadSkipGapSec ?? MAX_LOOKAHEAD_SKIP_GAP_SEC;
  const skipOffsetSec = options?.skipOffsetSec ?? SEGMENT_SKIP_OFFSET_SEC;
  const onDegradedStream = options?.onDegradedStream;

  let consecutiveSkips = 0;
  let totalSkips = 0;
  let degradedTriggered = false;
  let lastSkippedSn: number | null = null;
  let lastSkippedTargetSec: number | null = null;
  let consecutiveAudioRecoveries = 0;
  let lastRecoveredAudioSn: number | null = null;
  const attemptsBySn = new Map<number, number>();
  const futureRecoveryAttemptsBySn = new Map<number, number>();
  const timeoutRecoveriesBySn = new Map<number, number>();
  let totalFatalTimeouts = 0;

  return {
    handleFragError(instance, data) {
      if (!data?.details || !RECOVERABLE_FRAG_ERROR_DETAILS.has(data.details)) {
        return false;
      }
      const frag = data.frag;
      if (!frag || typeof frag.sn !== "number") {
        return false;
      }
      if (frag.type === "audio") {
        if (!data.fatal || typeof instance?.startLoad !== "function") {
          return false;
        }
        if (lastRecoveredAudioSn === frag.sn) {
          instance.startLoad();
          return true;
        }
        if (consecutiveAudioRecoveries >= maxConsecutiveSkips) {
          return false;
        }
        lastRecoveredAudioSn = frag.sn;
        consecutiveAudioRecoveries += 1;
        instance.startLoad();
        return true;
      }
      if (frag.type && frag.type !== "main") {
        return false;
      }
      if (
        typeof frag.start !== "number" ||
        !Number.isFinite(frag.start) ||
        typeof frag.duration !== "number" ||
        !Number.isFinite(frag.duration) ||
        frag.duration <= 0
      ) {
        return false;
      }
      const media = instance?.media;
      if (!media) {
        return false;
      }

      // Deduplicate repeated error callbacks for the same segment before seek settles
      if (lastSkippedSn === frag.sn) {
        if (data.fatal && lastSkippedTargetSec !== null && typeof instance.startLoad === "function") {
          instance.startLoad(lastSkippedTargetSec);
        }
        return true;
      }

      const currentTime = Number.isFinite(media.currentTime)
        ? media.currentTime
        : 0;

      // Never jump backwards for an already-played segment.
      if (currentTime >= frag.start + frag.duration) {
        return false;
      }

      // hls.js buffers far ahead (up to 180s). Never jump media.currentTime
      // over already-buffered scenes when a future read-ahead segment fails.
      if (frag.start > currentTime + maxLookaheadSkipGapSec) {
        if (!data.fatal) {
          return false;
        }
        if (typeof instance.startLoad !== "function") {
          return false;
        }
        const futureAttempts =
          (futureRecoveryAttemptsBySn.get(frag.sn) ?? 0) + 1;
        if (futureAttempts > maxConsecutiveSkips) {
          return false;
        }
        futureRecoveryAttemptsBySn.set(frag.sn, futureAttempts);
        instance.startLoad(frag.start);
        return true;
      }

      // A slow/throttled CDN timeout is NOT a missing 404 segment: never skip
      // valid scenes on fragLoadTimeOut; retry in place or switch to fallback.
      if (data.details === "fragLoadTimeOut") {
        if (!data.fatal) {
          return false;
        }
        totalFatalTimeouts += 1;
        if (onDegradedStream && totalFatalTimeouts >= maxTotalSkips) {
          if (!degradedTriggered) {
            degradedTriggered = true;
            onDegradedStream();
          }
          return true;
        }
        if (typeof instance.startLoad !== "function") {
          return false;
        }
        const timeoutAttempts =
          (timeoutRecoveriesBySn.get(frag.sn) ?? 0) + 1;
        if (timeoutAttempts > maxConsecutiveSkips) {
          return false;
        }
        timeoutRecoveriesBySn.set(frag.sn, timeoutAttempts);
        instance.startLoad(frag.start);
        return true;
      }

      // Skip proactively on the 2nd non-fatal error for the same sn so Vidstack
      // does not tear down the player on a subsequent fatal error.
      if (!data.fatal) {
        const count = (attemptsBySn.get(frag.sn) ?? 0) + 1;
        attemptsBySn.set(frag.sn, count);
        if (count < NON_FATAL_ATTEMPTS_BEFORE_SKIP) {
          return false;
        }
      }

      if (consecutiveSkips >= maxConsecutiveSkips) {
        return false;
      }

      // If this server already dropped multiple segments in the same playback session,
      // prefer switching to fallbackUrl instead of repeatedly skipping scenes.
      if (onDegradedStream && totalSkips + 1 >= maxTotalSkips) {
        if (!degradedTriggered) {
          degradedTriggered = true;
          onDegradedStream();
        }
        return true;
      }

      const nextStart = frag.start + frag.duration + skipOffsetSec;
      const totalDuration = media.duration;
      if (
        typeof totalDuration === "number" &&
        Number.isFinite(totalDuration) &&
        totalDuration > 0 &&
        nextStart >= totalDuration - EOF_SKIP_GUARD_SEC
      ) {
        return false;
      }

      lastSkippedSn = frag.sn;
      lastSkippedTargetSec = nextStart;
      consecutiveSkips += 1;
      totalSkips += 1;
      attemptsBySn.delete(frag.sn);
      media.currentTime = nextStart;
      if (typeof instance.startLoad === "function") {
        instance.startLoad(nextStart);
      }
      return true;
    },
    recordFragLoaded(sn, type) {
      if (typeof sn !== "number") {
        return;
      }
      if (type === "audio") {
        if (lastRecoveredAudioSn === null || sn > lastRecoveredAudioSn) {
          consecutiveAudioRecoveries = 0;
          lastRecoveredAudioSn = null;
        }
        return;
      }
      if (type && type !== "main") {
        return;
      }
      attemptsBySn.delete(sn);
      futureRecoveryAttemptsBySn.delete(sn);
      timeoutRecoveriesBySn.delete(sn);
      if (lastSkippedSn === null || sn > lastSkippedSn) {
        consecutiveSkips = 0;
        lastSkippedSn = null;
        lastSkippedTargetSec = null;
      }
    },
    getConsecutiveSkips() {
      return consecutiveSkips;
    },
  };
}

export function isCompleteSegmentResponse(
  res: Pick<Response, "headers">,
  byteLength: number,
): boolean {
  if (byteLength <= 0) return false;
  const contentEncoding = res.headers.get("content-encoding")?.trim().toLowerCase();
  if (contentEncoding && contentEncoding !== "identity") {
    return true;
  }
  const expectedLength = parseContentLength(res.headers.get("content-length"));
  if (expectedLength !== null && byteLength !== expectedLength) {
    return false;
  }
  return true;
}

export function resolveLoaderTimeoutMs(config: unknown): number {
  if (config && typeof config === "object") {
    const cfg = config as {
      timeout?: unknown;
      loadPolicy?: {
        maxLoadTimeMs?: unknown;
        default?: { maxLoadTimeMs?: unknown };
      };
    };
    const directPolicyTimeout = cfg.loadPolicy?.maxLoadTimeMs;
    if (
      typeof directPolicyTimeout === "number" &&
      Number.isFinite(directPolicyTimeout) &&
      directPolicyTimeout > 0
    ) {
      return directPolicyTimeout;
    }
    const legacyPolicyTimeout = cfg.loadPolicy?.default?.maxLoadTimeMs;
    if (
      typeof legacyPolicyTimeout === "number" &&
      Number.isFinite(legacyPolicyTimeout) &&
      legacyPolicyTimeout > 0
    ) {
      return legacyPolicyTimeout;
    }
    if (typeof cfg.timeout === "number" && Number.isFinite(cfg.timeout) && cfg.timeout > 0) {
      return cfg.timeout;
    }
  }
  return DEFAULT_LOADER_TIMEOUT_MS;
}

function hasValidByteRange(rangeStart?: number, rangeEnd?: number): boolean {
  return (
    typeof rangeStart === "number" &&
    typeof rangeEnd === "number" &&
    Number.isFinite(rangeStart) &&
    Number.isFinite(rangeEnd) &&
    rangeStart >= 0 &&
    rangeEnd > rangeStart
  );
}

function buildCacheKey(url: string, rangeStart?: number, rangeEnd?: number): string {
  if (hasValidByteRange(rangeStart, rangeEnd)) {
    return `${url}#bytes=${rangeStart}-${(rangeEnd as number) - 1}`;
  }
  return url;
}

function buildRangeHeader(rangeStart?: number, rangeEnd?: number): Record<string, string> | undefined {
  if (hasValidByteRange(rangeStart, rangeEnd)) {
    return { Range: `bytes=${rangeStart}-${(rangeEnd as number) - 1}` };
  }
  return undefined;
}

function getHostname(url: string): string | null {
  try {
    if (/^https?:\/\//i.test(url)) {
      return new URL(url).hostname.toLowerCase();
    }
  } catch {}
  return null;
}

function isDirectExternalUrl(url: string): boolean {
  if (!url || url.startsWith("/") || url.includes("/api/video/m3u8")) {
    return false;
  }
  if (typeof window !== "undefined" && url.startsWith(window.location.origin)) {
    return false;
  }
  return /^https?:\/\//i.test(url);
}

function toProxyUrl(url: string): string {
  return `/api/video/m3u8?url=${encodeURIComponent(url)}`;
}

function resolveEffectiveSegmentUrl(url: string): string {
  if (!isDirectExternalUrl(url)) return url;
  const host = getHostname(url);
  if (host && blockedDirectHosts.has(host)) {
    return toProxyUrl(url);
  }
  return url;
}

async function fetchSegmentWithFallback(
  rawUrl: string,
  headers: Record<string, string> | undefined,
  signal?: AbortSignal,
): Promise<Response> {
  const effectiveUrl = resolveEffectiveSegmentUrl(rawUrl);

  try {
    const res = await fetch(effectiveUrl, {
      ...(headers ? { headers } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!res.ok && res.status !== 206 && isDirectExternalUrl(effectiveUrl)) {
      const host = getHostname(rawUrl);
      if (host) blockedDirectHosts.add(host);
      return await fetch(toProxyUrl(rawUrl), {
        ...(headers ? { headers } : {}),
        ...(signal ? { signal } : {}),
      });
    }
    return res;
  } catch (err: any) {
    if (err?.name === "AbortError" || signal?.aborted) {
      throw err;
    }
    if (isDirectExternalUrl(effectiveUrl)) {
      const host = getHostname(rawUrl);
      if (host) blockedDirectHosts.add(host);
      return await fetch(toProxyUrl(rawUrl), {
        ...(headers ? { headers } : {}),
        ...(signal ? { signal } : {}),
      });
    }
    throw err;
  }
}

function pruneCache() {
  const now = Date.now();
  for (const [key, entry] of segmentCache.entries()) {
    if (now - entry.timestamp > CACHE_TTL_MS) {
      segmentCache.delete(key);
    }
  }
  while (segmentCache.size > MAX_CACHE_ITEMS) {
    const oldestKey = segmentCache.keys().next().value;
    if (!oldestKey) break;
    segmentCache.delete(oldestKey);
  }
}

function createFreshStats(): HlsLoadStats {
  return {
    aborted: false,
    loaded: 0,
    retry: 0,
    total: 0,
    chunkCount: 0,
    bwEstimate: 0,
    loading: { start: 0, first: 0, end: 0 },
    parsing: { start: 0, end: 0 },
    buffering: { start: 0, first: 0, end: 0 },
    trequest: 0,
    tfirst: 0,
    tload: 0,
  };
}

function populateStats(
  stats: HlsLoadStats,
  byteLength: number,
  startMs: number,
  firstMs: number,
  endMs: number,
): HlsLoadStats {
  const safeEnd = Math.max(endMs, startMs + 1);
  const safeFirst = Math.min(Math.max(firstMs, startMs), safeEnd);
  stats.loaded = byteLength;
  stats.total = byteLength;
  stats.chunkCount = 1;
  stats.loading.start = startMs;
  stats.loading.first = safeFirst;
  stats.loading.end = safeEnd;
  stats.trequest = startMs;
  stats.tfirst = safeFirst;
  stats.tload = safeEnd;
  return stats;
}

/**
 * Pre-fetches a segment in the background if not already cached or in flight.
 */
export function prefetchSegment(
  url: string,
  rangeStart?: number,
  rangeEnd?: number,
) {
  if (!url) return;
  const key = buildCacheKey(url, rangeStart, rangeEnd);
  if (segmentCache.has(key) || pendingPrefetches.has(key)) return;

  const t0 = performance.now();
  const headers = buildRangeHeader(rangeStart, rangeEnd);
  const prefetchController = new AbortController();
  const prefetchTimer = setTimeout(() => {
    prefetchController.abort();
  }, DEFAULT_LOADER_TIMEOUT_MS);
  if (typeof prefetchTimer === "object" && prefetchTimer !== null && "unref" in prefetchTimer) {
    (prefetchTimer as { unref: () => void }).unref();
  }

  const promise = fetchSegmentWithFallback(url, headers, prefetchController.signal)
    .then(async (res) => {
      if (!res.ok && res.status !== 206) return null;
      const data = await res.arrayBuffer();
      if (!isCompleteSegmentResponse(res, data.byteLength)) {
        return null;
      }
      const durationMs = Math.max(1, performance.now() - t0);
      return { data, durationMs };
    })
    .then((result) => {
      clearTimeout(prefetchTimer);
      if (result && result.data.byteLength > 0) {
        segmentCache.set(key, {
          data: result.data,
          timestamp: Date.now(),
          durationMs: result.durationMs,
        });
        pruneCache();
      }
      pendingPrefetches.delete(key);
      return result;
    })
    .catch(() => {
      clearTimeout(prefetchTimer);
      pendingPrefetches.delete(key);
      return null;
    });

  pendingPrefetches.set(key, promise);
}

function prefetchNextFromList(
  fragments: HlsFragmentLike[] | undefined,
  currentSn: number | "initSegment",
  aheadCount = PREFETCH_AHEAD_COUNT,
) {
  if (!Array.isArray(fragments) || typeof currentSn !== "number" || aheadCount <= 0) {
    return;
  }

  for (let step = 1; step <= aheadCount; step++) {
    const nextFrag = fragments.find((f) => f.sn === currentSn + step);
    if (nextFrag?.url) {
      prefetchSegment(
        nextFrag.url,
        nextFrag.byteRangeStartOffset,
        nextFrag.byteRangeEndOffset,
      );
    }
  }
}

/**
 * Attaches level selection and concurrent ahead-of-time segment prefetching
 * to a Vidstack HLSProvider via `hls.onInstance(...)`, ensuring hooks run even when
 * `hls.js` is loaded asynchronously after `onProviderChange`.
 */
export function configureHlsInstance(
  hlsProvider: {
    instance?: any;
    onInstance?: (cb: (instance: any) => void) => void;
  },
  options?: {
    onDegradedStream?: () => void;
    fastStart?: boolean;
  },
) {
  const fastStart = Boolean(options?.fastStart);

  const bindInstance = (instance: any) => {
    if (!instance || instance.__lissConfigured) return;
    instance.__lissConfigured = true;
    clearSegmentCache();
    let hasLoadedFirstMainFrag = false;
    const deadSegmentRecovery = createDeadSegmentRecoveryController({
      onDegradedStream: options?.onDegradedStream,
    });

    instance.on("hlsManifestLoading", () => {
      hasLoadedFirstMainFrag = false;
      clearSegmentCache();
    });

    instance.on("hlsManifestParsed", () => {
      try {
        const levels: Array<{ height?: number; bitrate?: number }> =
          instance.levels || [];
        if (levels.length > 1) {
          if (fastStart) {
            const startIdx = pickFastStartLevelIndex(levels);
            instance.autoLevelCapping = -1;
            instance.startLevel = startIdx;
            return;
          }

          const highestIdx = pickHighestLevelIndex(levels);
          instance.autoLevelCapping = -1;
          instance.startLevel = highestIdx;
          instance.nextLoadLevel = highestIdx;
          if (instance.currentLevel <= 0) {
            instance.loadLevel = highestIdx;
          }
        }
      } catch {}
    });

    instance.on("hlsLevelLoaded", (_event: unknown, data: any) => {
      try {
        const levelIndex = typeof data?.level === "number" ? data.level : 0;
        const fragments: HlsFragmentLike[] | undefined = data?.details?.fragments;
        if (Array.isArray(fragments) && fragments.length > 0) {
          registerLevelFragments(levelIndex, fragments);
        }
      } catch {}
    });

    instance.on("hlsFragLoading", (_event: unknown, data: any) => {
      try {
        const frag: HlsFragmentLike | undefined = data?.frag;
        if (!frag || typeof frag.sn !== "number") return;
        const isMainTrack = !frag.type || frag.type === "main";
        if (fastStart && isMainTrack && !hasLoadedFirstMainFrag) {
          return;
        }
        const levelIdx = typeof frag.level === "number" ? frag.level : 0;
        const fragments: HlsFragmentLike[] | undefined =
          frag.levelDetails?.fragments ||
          (isMainTrack
            ? instance.levels?.[levelIdx]?.details?.fragments ||
              levelFragmentsMap.get(levelIdx)
            : undefined);
        const aheadCount = fastStart ? OKRU_PREFETCH_AHEAD_COUNT : PREFETCH_AHEAD_COUNT;
        prefetchNextFromList(fragments, frag.sn, aheadCount);
      } catch {}
    });

    instance.on("hlsFragLoaded", (_event: unknown, data: unknown) => {
      try {
        const frag = (data as { frag?: DeadSegmentRecoveryFrag } | null)?.frag;
        if (
          typeof frag?.sn === "number" &&
          (!frag.type || frag.type === "main")
        ) {
          hasLoadedFirstMainFrag = true;
          hasLoadedFirstFragment = true;
        }
        deadSegmentRecovery.recordFragLoaded(frag?.sn, frag?.type);
      } catch {}
    });

    instance.on("hlsError", (_event: unknown, data: unknown) => {
      try {
        deadSegmentRecovery.handleFragError(
          instance as DeadSegmentRecoveryInstance,
          data as DeadSegmentRecoveryErrorData,
        );
      } catch {}
    });
  };

  if (typeof hlsProvider.onInstance === "function") {
    hlsProvider.onInstance(bindInstance);
  }
  if (hlsProvider.instance) {
    bindInstance(hlsProvider.instance);
  }
}

/**
 * Custom Fragment Loader for Hls.js v1.x that:
 * 1. Serves pre-downloaded segments from memory immediately.
 * 2. Joins in-flight parallel prefetch promises instead of starting duplicate downloads.
 * 3. Triggers parallel prefetching of upcoming segments (sn + 1 .. sn + 3).
 * 4. Transparently falls back to `/api/video/m3u8` proxy if direct CDN connections are reset/blocked.
 */
export function createConcurrentFragmentLoader(_HlsClass?: unknown) {
  return class ConcurrentFragmentLoader {
    public stats: HlsLoadStats = createFreshStats();
    public context: any = null;
    private abortController: AbortController | null = null;
    private timeoutId: ReturnType<typeof setTimeout> | null = null;

    constructor(_config?: unknown) {
      this.stats = createFreshStats();
    }

    load(context: any, config: unknown, callbacks: any) {
      this.context = context;
      this.stats = createFreshStats();

      const url: string = context.url;
      const rangeStart: number | undefined = context.rangeStart;
      const rangeEnd: number | undefined = context.rangeEnd;
      const cacheKey = buildCacheKey(url, rangeStart, rangeEnd);

      this.prefetchUpcomingFragments(context);

      // 1. Immediate memory cache hit
      if (segmentCache.has(cacheKey)) {
        const cached = segmentCache.get(cacheKey)!;
        segmentCache.delete(cacheKey);

        const now = performance.now();
        const syntheticStart = Math.max(0, now - cached.durationMs);
        populateStats(
          this.stats,
          cached.data.byteLength,
          syntheticStart,
          syntheticStart + Math.min(10, cached.durationMs * 0.2),
          now,
        );

        callbacks.onSuccess(
          { url, data: cached.data },
          this.stats,
          context,
          null,
        );
        return;
      }

      // 2. Join in-flight background prefetch
      if (pendingPrefetches.has(cacheKey)) {
        const pending = pendingPrefetches.get(cacheKey)!;
        const timeoutMs = resolveLoaderTimeoutMs(config);
        let timedOut = false;

        this.clearLoadTimeout();
        this.timeoutId = setTimeout(() => {
          timedOut = true;
          this.timeoutId = null;
          if (typeof callbacks.onTimeout === "function") {
            callbacks.onTimeout(this.stats, context, null);
          } else {
            callbacks.onError(
              { code: 0, text: "Segment load timeout" },
              context,
              null,
              this.stats,
            );
          }
        }, timeoutMs);

        pending.then((result) => {
          this.clearLoadTimeout();
          if (timedOut || this.stats.aborted) return;
          if (result && result.data) {
            segmentCache.delete(cacheKey);
            const now = performance.now();
            const syntheticStart = Math.max(0, now - result.durationMs);
            populateStats(
              this.stats,
              result.data.byteLength,
              syntheticStart,
              syntheticStart + Math.min(10, result.durationMs * 0.2),
              now,
            );

            callbacks.onSuccess(
              { url, data: result.data },
              this.stats,
              context,
              null,
            );
          } else {
            this.executeNormalFetch(url, rangeStart, rangeEnd, context, config, callbacks);
          }
        });
        return;
      }

      // 3. Direct fetch with concurrent prefetching already triggered
      this.executeNormalFetch(url, rangeStart, rangeEnd, context, config, callbacks);
    }

    private prefetchUpcomingFragments(context: any) {
      try {
        const frag: HlsFragmentLike | undefined = context?.frag;
        if (!frag || typeof frag.sn !== "number") return;
        const isOkRu = isOkRuProxiedUrl(String(context?.url ?? ""));
        if (isOkRu && !hasLoadedFirstFragment) {
          return;
        }
        const isMainTrack = !frag.type || frag.type === "main";
        const levelIdx = typeof frag.level === "number" ? frag.level : 0;
        const fragments =
          frag.levelDetails?.fragments ||
          (isMainTrack ? levelFragmentsMap.get(levelIdx) : undefined);
        const aheadCount = isOkRu ? OKRU_PREFETCH_AHEAD_COUNT : PREFETCH_AHEAD_COUNT;
        prefetchNextFromList(fragments, frag.sn, aheadCount);
      } catch {}
    }

    private clearLoadTimeout() {
      if (this.timeoutId !== null) {
        clearTimeout(this.timeoutId);
        this.timeoutId = null;
      }
    }

    private executeNormalFetch(
      url: string,
      rangeStart: number | undefined,
      rangeEnd: number | undefined,
      context: any,
      config: unknown,
      callbacks: any,
    ) {
      const trequest = performance.now();
      this.stats.loading.start = trequest;
      this.stats.trequest = trequest;
      this.abortController = new AbortController();
      const headers = buildRangeHeader(rangeStart, rangeEnd);
      const timeoutMs = resolveLoaderTimeoutMs(config);
      let timedOut = false;

      this.clearLoadTimeout();
      this.timeoutId = setTimeout(() => {
        timedOut = true;
        this.timeoutId = null;
        if (this.abortController) {
          this.abortController.abort();
          this.abortController = null;
        }
        if (typeof callbacks.onTimeout === "function") {
          callbacks.onTimeout(this.stats, context, null);
        } else {
          callbacks.onError(
            { code: 0, text: "Segment load timeout" },
            context,
            null,
            this.stats,
          );
        }
      }, timeoutMs);

      const attemptFetchWithVariantFallback = async () => {
        const signal = this.abortController?.signal;
        const primaryUrl = url;
        const frag: HlsFragmentLike | undefined = context?.frag;
        const alternateUrls =
          frag && typeof frag.level === "number" && typeof frag.sn === "number"
            ? findAlternateVariantFragmentUrls(frag.level, frag.sn).filter(
                (alt) => alt !== primaryUrl,
              )
            : [];
        const candidateUrls = [primaryUrl, ...alternateUrls];

        let lastError: { code: number; text: string } = {
          code: 0,
          text: "Network error",
        };
        let lastResponse: Response | null = null;

        for (const candidateUrl of candidateUrls) {
          if (timedOut || this.stats.aborted) return;
          try {
            const res = await fetchSegmentWithFallback(candidateUrl, headers, signal);
            if (timedOut || this.stats.aborted) return;
            if (!res.ok && res.status !== 206) {
              lastError = { code: res.status, text: res.statusText };
              lastResponse = res;
              continue;
            }

            const tfirst = performance.now();
            const data = await res.arrayBuffer();
            if (timedOut || this.stats.aborted) return;

            if (!isCompleteSegmentResponse(res, data.byteLength)) {
              lastError = { code: res.status || 0, text: "Incomplete segment response" };
              lastResponse = res;
              continue;
            }

            this.clearLoadTimeout();
            hasLoadedFirstFragment = true;
            const tload = performance.now();
            populateStats(this.stats, data.byteLength, trequest, tfirst, tload);
            callbacks.onSuccess({ url: candidateUrl, data }, this.stats, context, res);
            return;
          } catch (err: any) {
            if (timedOut || err?.name === "AbortError" || this.stats.aborted) {
              return;
            }
            lastError = { code: 0, text: err?.message || "Network error" };
            lastResponse = null;
          }
        }

        this.clearLoadTimeout();
        if (!timedOut && !this.stats.aborted) {
          callbacks.onError(lastError, context, lastResponse, this.stats);
        }
      };

      void attemptFetchWithVariantFallback();
    }

    abort() {
      this.stats.aborted = true;
      this.clearLoadTimeout();
      if (this.abortController) {
        this.abortController.abort();
        this.abortController = null;
      }
    }

    destroy() {
      this.abort();
      this.context = null;
    }

    getCacheAge(): number | null {
      return null;
    }

    getResponseHeader(_name: string): string | null {
      return null;
    }
  };
}
