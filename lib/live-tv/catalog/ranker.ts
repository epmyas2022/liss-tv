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

export function selectBestCandidate(
  candidates: ProbedCatalogCandidate[],
): RankedWinner | null {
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

  if (scored.length === 0) {
    return null;
  }

  scored.sort((a, b) => {
    const affinityDiff = b.candidate.affinityScore - a.candidate.affinityScore;
    if (affinityDiff !== 0) return affinityDiff;

    const tierDiff = qualityTierRank(b.tier) - qualityTierRank(a.tier);
    if (tierDiff !== 0) return tierDiff;

    const heightDiff = (b.effectiveHeight ?? 0) - (a.effectiveHeight ?? 0);
    if (heightDiff !== 0) return heightDiff;

    const aIsHls = a.candidate.probe.format === "hls" ? 1 : 0;
    const bIsHls = b.candidate.probe.format === "hls" ? 1 : 0;
    if (aIsHls !== bIsHls) return bIsHls - aIsHls;

    return a.candidate.probe.durationMs - b.candidate.probe.durationMs;
  });

  return scored[0];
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
    tvgId: sourceEntry.tvgId ?? channel.id,
    tvgName: channel.name,
    headers: { ...sourceEntry.headers },
    rawExtinfAttributes: { ...sourceEntry.rawExtinfAttributes },
    rawVlcOpts: [...sourceEntry.rawVlcOpts],
  };
}
