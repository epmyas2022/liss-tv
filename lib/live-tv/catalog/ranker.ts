import {
  classifyQualityTier,
  qualityTierRank,
  resolveEffectiveHeight,
  type QualityTier,
} from "@/lib/live-tv/catalog/quality";
import type { CatalogChannelDef } from "@/lib/live-tv/catalog/schema";
import type { ChannelProbeResult, RawM3uEntry } from "@/lib/live-tv/types";

export interface ProbedCatalogCandidate {
  probe: ChannelProbeResult;
  affinityScore: number;
  fromSeed: boolean;
}

export interface RankedWinner {
  candidate: ProbedCatalogCandidate;
  effectiveHeight?: number;
  tier: QualityTier;
}

export const DEFAULT_MAX_SOURCES_PER_CHANNEL = 3;
export const SPORTS_MAX_SOURCES_PER_CHANNEL = 5;

const SPORTS_GROUP_KEY = "deportes";
const HEALTHY_LATENCY_THRESHOLD_MS = 2_500;
const MAX_LATENCY_BONUS = 30;
const BASE_SLOW_LATENCY_PENALTY = 15;
const MAX_EXTRA_SLOW_LATENCY_PENALTY = 35;
const SLOW_LATENCY_PENALTY_PER_SECOND = 10;
const THROUGHPUT_CAP_KBPS = 5_000;
const LOW_THROUGHPUT_THRESHOLD_KBPS = 1_500;
const MAX_THROUGHPUT_BONUS = 35;
const MIN_LOW_THROUGHPUT_PENALTY = 10;
const MAX_EXTRA_LOW_THROUGHPUT_PENALTY = 20;
const HLS_FORMAT_BONUS = 15;
const AFFINITY_SCORE_WEIGHT = 5;
const QUALITY_TIER_BONUS_WEIGHT = 8;
const HTTPS_DOMAIN_CDN_BONUS = 18;
const RAW_IP_HOST_PENALTY = 18;
const XTREAM_CREDENTIALS_PENALTY = 15;
const DEAD_CANDIDATE_SCORE = -10_000;

const IPV4_HOST_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const XTREAM_PATH_PATTERN = /^\/(?:live|movie|series)\/[^/]+\/[^/]+\/\d+/i;

export function resolveMaxSourcesForChannel(
  channelGroup: string,
  override?: number,
): number {
  if (override !== undefined) {
    return Math.max(1, override);
  }
  if (channelGroup.trim().toLowerCase() === SPORTS_GROUP_KEY) {
    return SPORTS_MAX_SOURCES_PER_CHANNEL;
  }
  return DEFAULT_MAX_SOURCES_PER_CHANNEL;
}

function isRawIpHostname(hostname: string): boolean {
  if (IPV4_HOST_PATTERN.test(hostname)) {
    return true;
  }
  return hostname.includes(":");
}

/**
 * Scores upstream host stability to prefer HTTPS domain CDNs over raw-IP servers
 * and shared public Xtream credential URLs that saturate quickly during live sports.
 */
export function computeHostStabilityPoints(url: string): number {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 0;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isRawIp = isRawIpHostname(hostname);
  const isXtream = XTREAM_PATH_PATTERN.test(parsed.pathname);

  let points = 0;
  if (isRawIp) {
    points -= RAW_IP_HOST_PENALTY;
  }
  if (isXtream) {
    points -= XTREAM_CREDENTIALS_PENALTY;
  }
  if (parsed.protocol === "https:" && !isRawIp && !isXtream) {
    points += HTTPS_DOMAIN_CDN_BONUS;
  }

  return points;
}

function extractHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function computeLatencyPoints(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return 0;
  }
  if (durationMs <= HEALTHY_LATENCY_THRESHOLD_MS) {
    return MAX_LATENCY_BONUS * (1 - durationMs / HEALTHY_LATENCY_THRESHOLD_MS);
  }
  const excessSeconds = (durationMs - HEALTHY_LATENCY_THRESHOLD_MS) / 1_000;
  return -(
    BASE_SLOW_LATENCY_PENALTY +
    Math.min(MAX_EXTRA_SLOW_LATENCY_PENALTY, excessSeconds * SLOW_LATENCY_PENALTY_PER_SECOND)
  );
}

function computeThroughputPoints(throughputKbps?: number): number {
  if (throughputKbps === undefined || !Number.isFinite(throughputKbps) || throughputKbps < 0) {
    return 0;
  }
  if (throughputKbps < LOW_THROUGHPUT_THRESHOLD_KBPS) {
    const deficitRatio =
      (LOW_THROUGHPUT_THRESHOLD_KBPS - throughputKbps) / LOW_THROUGHPUT_THRESHOLD_KBPS;
    return -(MIN_LOW_THROUGHPUT_PENALTY + deficitRatio * MAX_EXTRA_LOW_THROUGHPUT_PENALTY);
  }
  const cappedThroughput = Math.min(THROUGHPUT_CAP_KBPS, throughputKbps);
  return (cappedThroughput / THROUGHPUT_CAP_KBPS) * MAX_THROUGHPUT_BONUS;
}

/**
 * Scores an alive stream candidate prioritizing playback fluidity (low latency
 * and healthy measured throughput) while retaining quality tier, HLS, and affinity signals.
 */
export function computeFluidityScore(candidate: ProbedCatalogCandidate): number {
  if (!candidate.probe.alive) {
    return DEAD_CANDIDATE_SCORE;
  }

  const effectiveHeight = resolveEffectiveHeight(
    candidate.probe.entry,
    candidate.probe.resolutionHeight,
  );
  const tier = classifyQualityTier(effectiveHeight);

  const latencyPoints = computeLatencyPoints(candidate.probe.durationMs);
  const throughputPoints = computeThroughputPoints(candidate.probe.throughputKbps);
  const formatBonus = candidate.probe.format === "hls" ? HLS_FORMAT_BONUS : 0;
  const affinityBonus = candidate.affinityScore * AFFINITY_SCORE_WEIGHT;
  const qualityBonus = qualityTierRank(tier) * QUALITY_TIER_BONUS_WEIGHT;
  const hostStabilityPoints = computeHostStabilityPoints(candidate.probe.entry.url);

  return (
    latencyPoints +
    throughputPoints +
    formatBonus +
    affinityBonus +
    qualityBonus +
    hostStabilityPoints
  );
}

interface ScoredWinner extends RankedWinner {
  fluidityScore: number;
}

export function rankCandidates(
  candidates: ProbedCatalogCandidate[],
): RankedWinner[] {
  const scored: ScoredWinner[] = [];

  for (const candidate of candidates) {
    if (!candidate.probe.alive) continue;
    const effectiveHeight = resolveEffectiveHeight(
      candidate.probe.entry,
      candidate.probe.resolutionHeight,
    );
    const tier = classifyQualityTier(effectiveHeight);
    const fluidityScore = computeFluidityScore(candidate);
    scored.push({ candidate, effectiveHeight, tier, fluidityScore });
  }

  scored.sort((a, b) => {
    const scoreDiff = b.fluidityScore - a.fluidityScore;
    if (scoreDiff !== 0) return scoreDiff;

    const tierDiff = qualityTierRank(b.tier) - qualityTierRank(a.tier);
    if (tierDiff !== 0) return tierDiff;

    const heightDiff = (b.effectiveHeight ?? 0) - (a.effectiveHeight ?? 0);
    if (heightDiff !== 0) return heightDiff;

    const affinityDiff = b.candidate.affinityScore - a.candidate.affinityScore;
    if (affinityDiff !== 0) return affinityDiff;

    return a.candidate.probe.durationMs - b.candidate.probe.durationMs;
  });

  return scored.map(({ candidate, effectiveHeight, tier }) => ({
    candidate,
    effectiveHeight,
    tier,
  }));
}

export function selectTopCandidates(
  candidates: ProbedCatalogCandidate[],
  maxSources: number = DEFAULT_MAX_SOURCES_PER_CHANNEL,
): RankedWinner[] {
  const limit = Math.max(1, maxSources);
  const ranked = rankCandidates(candidates);
  if (ranked.length === 0) {
    return [];
  }

  const selected: RankedWinner[] = [];
  const usedUrls = new Set<string>();
  const usedHosts = new Set<string>();
  const deferredSameHost: RankedWinner[] = [];

  for (const winner of ranked) {
    const url = winner.candidate.probe.entry.url;
    if (usedUrls.has(url)) continue;

    const host = extractHostname(url);
    if (host && usedHosts.has(host)) {
      deferredSameHost.push(winner);
      continue;
    }

    selected.push(winner);
    usedUrls.add(url);
    if (host) {
      usedHosts.add(host);
    }

    if (selected.length >= limit) {
      return selected;
    }
  }

  for (const winner of deferredSameHost) {
    const url = winner.candidate.probe.entry.url;
    if (usedUrls.has(url)) continue;
    selected.push(winner);
    usedUrls.add(url);
    if (selected.length >= limit) {
      break;
    }
  }

  return selected;
}

export function selectBestCandidate(
  candidates: ProbedCatalogCandidate[],
): RankedWinner | null {
  return selectTopCandidates(candidates, 1)[0] ?? null;
}

export function buildCanonicalOutputEntry(
  channel: CatalogChannelDef,
  winner: RankedWinner,
): RawM3uEntry {
  const sourceEntry = winner.candidate.probe.entry;
  return {
    name: channel.name,
    url: sourceEntry.url,
    group: channel.group,
    logo: channel.logo ?? sourceEntry.logo,
    tvgId: channel.id,
    tvgName: channel.name,
    headers: { ...sourceEntry.headers },
    rawExtinfAttributes: { ...sourceEntry.rawExtinfAttributes },
    rawVlcOpts: [...sourceEntry.rawVlcOpts],
  };
}
