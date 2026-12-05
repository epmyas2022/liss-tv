import type { RawM3uEntry } from "@/lib/live-tv/types";

export type QualityTier = "4k" | "fhd" | "hd" | "unknown" | "sd";

const UHD_PATTERN = /\b(?:2160p|4k|uhd)\b|@4k|@uhd/i;
const FHD_PATTERN = /\b(?:1080p|fhd|full\s*hd)\b|@fhd/i;
const HD_PATTERN = /\b(?:720p|hd)\b|@hd/i;
const SD_PATTERN = /\b(?:576p|480p|sd)\b|@sd/i;
const LOW_SD_PATTERN = /\b(?:360p|240p)\b/i;

const TIER_RANK: Record<QualityTier, number> = {
  "4k": 4,
  fhd: 3,
  hd: 2,
  unknown: 1,
  sd: 0,
};

export function inferNameResolutionHeight(entry: RawM3uEntry): number | undefined {
  const haystack = `${entry.name} ${entry.tvgName ?? ""} ${entry.tvgId ?? ""}`;
  if (UHD_PATTERN.test(haystack)) return 2160;
  if (FHD_PATTERN.test(haystack)) return 1080;
  if (HD_PATTERN.test(haystack)) return 720;
  if (SD_PATTERN.test(haystack)) return 480;
  if (LOW_SD_PATTERN.test(haystack)) return 360;
  return undefined;
}

export function resolveEffectiveHeight(
  entry: RawM3uEntry,
  probedHeight?: number,
): number | undefined {
  if (probedHeight !== undefined && Number.isFinite(probedHeight) && probedHeight > 0) {
    return probedHeight;
  }
  return inferNameResolutionHeight(entry);
}

export function classifyQualityTier(height?: number): QualityTier {
  if (height === undefined || !Number.isFinite(height) || height <= 0) {
    return "unknown";
  }
  if (height >= 2160) return "4k";
  if (height >= 1080) return "fhd";
  if (height >= 720) return "hd";
  return "sd";
}

export function qualityTierRank(tier: QualityTier): number {
  return TIER_RANK[tier];
}

export function isHdTier(tier: QualityTier): boolean {
  return tier === "4k" || tier === "fhd" || tier === "hd";
}
