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

function extractHostname(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function rankCandidates(
  candidates: ProbedCatalogCandidate[],
): RankedWinner[] {
  const scored: RankedWinner[] = [];

  for (const candidate of candidates) {
    if (!candidate.probe.alive) continue;
    const effectiveHeight = resolveEffectiveHeight(
      candidate.probe.entry,
      candidate.probe.resolutionHeight,
    );
    const tier = classifyQualityTier(effectiveHeight);
    scored.push({ candidate, effectiveHeight, tier });
  }

  scored.sort((a, b) => {
    const tierDiff = qualityTierRank(b.tier) - qualityTierRank(a.tier);
    if (tierDiff !== 0) return tierDiff;

    const heightDiff = (b.effectiveHeight ?? 0) - (a.effectiveHeight ?? 0);
    if (heightDiff !== 0) return heightDiff;

    const affinityDiff = b.candidate.affinityScore - a.candidate.affinityScore;
    if (affinityDiff !== 0) return affinityDiff;

    const aIsHls = a.candidate.probe.format === "hls" ? 1 : 0;
    const bIsHls = b.candidate.probe.format === "hls" ? 1 : 0;
    if (aIsHls !== bIsHls) return bIsHls - aIsHls;

    return a.candidate.probe.durationMs - b.candidate.probe.durationMs;
  });

  return scored;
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
