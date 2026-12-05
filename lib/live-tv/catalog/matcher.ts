import { repairMojibake } from "@/lib/live-tv/encoding";
import { evaluateLatinoFilter } from "@/lib/live-tv/catalog/language-filter";
import type { CatalogChannelDef, LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import type { RawM3uEntry } from "@/lib/live-tv/types";

export interface CatalogMatchResult {
  channel: CatalogChannelDef;
  affinityScore: number;
  matchedAlias: string;
}

const LEADING_BOX_TAG_PATTERN = /^\s*[|┃│¦]\s*[a-z]{2,4}\s*[|┃│¦]\s*/i;
const LEADING_CHANNEL_NUMBER_PATTERN = /^\s*\d{1,4}\s*[|:\-.]\s*/;
const BRACKET_TAG_PATTERN = /\[[^\]]*\]|\([^)]*\)/g;
const QUALITY_TOKEN_PATTERN =
  /\b(?:4k|uhd|fhd|full\s*hd|hd|sd|hq|lq|hevc|h\.?265|h\.?264|60fps|50fps|2160p|1080p|720p|576p|480p|360p|240p|opt\s*\d+|backup\s*\d*|alt\s*\d*)\b/gi;
const NON_ALNUM_PATTERN = /[^a-z0-9+&]+/g;

const VARIANT_DISCRIMINATOR_TOKENS = new Set<string>([
  "plus",
  "premium",
  "deportes",
  "series",
  "family",
  "signature",
  "mundi",
  "pop",
  "xtreme",
  "extreme",
  "edge",
  "premier",
  "premiere",
  "jr",
  "junior",
  "kids",
  "sports",
  "sport",
  "novelas",
  "cinema",
  "action",
  "theater",
  "turbo",
  "science",
  "id",
  "hh",
  "home",
  "health",
  "laliga",
  "liga",
  "f1",
  "news",
  "noticias",
  "xtra",
  "movies",
  "comedy",
  "anime",
  "music",
  "hits",
  "classic",
  "clasico",
  "+",
  "+1",
  "+2",
  "football",
  "arena",
  "world",
  "extra",
  "caribbean",
  "uk",
]);

export function normalizeChannelName(raw: string): string {
  const repaired = repairMojibake(raw);
  const folded = repaired
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  return folded
    .replace(LEADING_BOX_TAG_PATTERN, "")
    .replace(LEADING_CHANNEL_NUMBER_PATTERN, "")
    .replace(BRACKET_TAG_PATTERN, " ")
    .replace(QUALITY_TOKEN_PATTERN, " ")
    .replace(/\s*&\s*/g, "&")
    .replace(/\s+\+(?=\s|$)/g, "+")
    .replace(NON_ALNUM_PATTERN, " ")
    .replace(/\s+/g, " ")
    .trim();
}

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
  if (VARIANT_DISCRIMINATOR_TOKENS.has(nextToken)) {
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
      const candTokens = tokenize(candidate);
      if (isTokenPrefixMatch(candTokens, excludedTokens)) return true;
    }
  }
  return false;
}

export function matchCatalogChannel(
  entry: RawM3uEntry,
  catalog: LiveCatalogConfig,
): CatalogMatchResult | null {
  const candidateNames = [normalizeChannelName(entry.name)];
  if (entry.tvgName) {
    const normTvg = normalizeChannelName(entry.tvgName);
    if (normTvg && !candidateNames.includes(normTvg)) {
      candidateNames.push(normTvg);
    }
  }

  let bestMatch: {
    channel: CatalogChannelDef;
    alias: string;
    exact: boolean;
    tokenCount: number;
    aliasLength: number;
  } | null = null;

  for (const channel of catalog.channels) {
    if (matchesExcludedAlias(candidateNames, channel.excludeAliases)) {
      continue;
    }

    for (const rawAlias of channel.aliases) {
      const normalizedAlias = normalizeChannelName(rawAlias);
      const aliasTokens = tokenize(normalizedAlias);
      if (aliasTokens.length === 0) continue;

      for (const candidate of candidateNames) {
        if (!candidate) continue;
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
            alias: rawAlias,
            exact,
            tokenCount: aliasTokens.length,
            aliasLength: normalizedAlias.length,
          };
        }
      }
    }
  }

  if (!bestMatch) {
    return null;
  }

  const filter = evaluateLatinoFilter(entry, catalog.globalExcludePatterns, {
    allowSpain: bestMatch.channel.allowSpain,
    allowForeignTld: bestMatch.channel.allowForeignTld,
    requireCountry: bestMatch.channel.requireCountry,
  });
  if (!filter.allowed) {
    return null;
  }

  return {
    channel: bestMatch.channel,
    affinityScore: filter.affinityScore,
    matchedAlias: bestMatch.alias,
  };
}
