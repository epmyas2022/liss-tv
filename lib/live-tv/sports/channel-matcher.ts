import { normalizeChannelName } from "@/lib/live-tv/catalog/matcher";
import type { CatalogChannelDef, LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import type { SportsSourceRef } from "@/lib/live-tv/sports/types";

const SPORTS_CATALOG_GROUP = "Deportes";

const SPORTS_VARIANT_DISCRIMINATOR_TOKENS = new Set<string>([
  "plus",
  "premium",
  "deportes",
  "sports",
  "sport",
  "laliga",
  "liga",
  "f1",
  "hypermotion",
  "bar",
  "extra",
  "xtra",
  "internacional",
  "news",
  "noticias",
  "football",
  "arena",
  "world",
  "+",
  "+1",
  "+2",
]);

function tokenize(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean);
}

function isTokenPrefixMatch(nameTokens: string[], aliasTokens: string[]): boolean {
  if (aliasTokens.length === 0 || nameTokens.length < aliasTokens.length) {
    return false;
  }

  for (let i = 0; i < aliasTokens.length; i += 1) {
    if (nameTokens[i] !== aliasTokens[i]) {
      return false;
    }
  }

  if (nameTokens.length === aliasTokens.length) {
    return true;
  }

  const nextToken = nameTokens[aliasTokens.length];
  if (/^\d+$/.test(nextToken)) {
    return false;
  }
  if (SPORTS_VARIANT_DISCRIMINATOR_TOKENS.has(nextToken)) {
    return false;
  }

  return true;
}

function matchesExcludedAlias(
  candidateNames: string[],
  excludeAliases: string[] | undefined,
): boolean {
  if (!excludeAliases || excludeAliases.length === 0) return false;

  for (const rawExcluded of excludeAliases) {
    const normalizedExcluded = normalizeChannelName(rawExcluded);
    const excludedTokens = tokenize(normalizedExcluded);
    if (excludedTokens.length === 0) continue;

    for (const candidate of candidateNames) {
      if (candidate === normalizedExcluded) return true;
      if (isTokenPrefixMatch(tokenize(candidate), excludedTokens)) return true;
    }
  }

  return false;
}

function collectCandidateNames(source: SportsSourceRef): string[] {
  const candidates: string[] = [];
  for (const raw of [source.channelHint, source.label]) {
    if (!raw) continue;
    const normalized = normalizeChannelName(raw);
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  }
  return candidates;
}

export function matchSportsSourceToCatalogChannel(
  source: SportsSourceRef,
  catalog: LiveCatalogConfig,
): CatalogChannelDef | null {
  const candidateNames = collectCandidateNames(source);
  if (candidateNames.length === 0) {
    return null;
  }

  let bestMatch: {
    channel: CatalogChannelDef;
    exact: boolean;
    tokenCount: number;
    aliasLength: number;
  } | null = null;

  for (const channel of catalog.channels) {
    if (channel.group !== SPORTS_CATALOG_GROUP) {
      continue;
    }
    if (matchesExcludedAlias(candidateNames, channel.excludeAliases)) {
      continue;
    }

    for (const rawAlias of channel.aliases) {
      const normalizedAlias = normalizeChannelName(rawAlias);
      const aliasTokens = tokenize(normalizedAlias);
      if (aliasTokens.length === 0) continue;

      for (const candidate of candidateNames) {
        const exact = candidate === normalizedAlias;
        const matched = exact || isTokenPrefixMatch(tokenize(candidate), aliasTokens);
        if (!matched) continue;

        const isBetter =
          !bestMatch ||
          (exact && !bestMatch.exact) ||
          (exact === bestMatch.exact && aliasTokens.length > bestMatch.tokenCount) ||
          (exact === bestMatch.exact &&
            aliasTokens.length === bestMatch.tokenCount &&
            normalizedAlias.length > bestMatch.aliasLength);

        if (isBetter) {
          bestMatch = {
            channel,
            exact,
            tokenCount: aliasTokens.length,
            aliasLength: normalizedAlias.length,
          };
        }
      }
    }
  }

  return bestMatch?.channel ?? null;
}
