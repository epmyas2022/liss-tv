import { repairMojibake } from "@/lib/live-tv/encoding";
import type { RawM3uEntry } from "@/lib/live-tv/types";

export interface LatinoFilterResult {
  allowed: boolean;
  affinityScore: number;
  reason?: string;
}

export interface LatinoFilterOptions {
  allowSpain?: boolean;
  allowForeignTld?: boolean;
  requireCountry?: string;
}

const NON_LATINO_TVG_TLDS = new Set<string>([
  "br",
  "pt",
  "de",
  "uk",
  "gb",
  "fr",
  "it",
  "mk",
  "au",
  "nz",
  "pl",
  "ru",
  "tr",
  "in",
  "jp",
  "kr",
  "cn",
  "nl",
  "ro",
  "gr",
  "se",
  "no",
  "dk",
  "fi",
  "cz",
  "sk",
  "hu",
  "bg",
  "hr",
  "rs",
  "al",
  "ua",
  "za",
  "ae",
  "sa",
  "eg",
  "il",
  "id",
  "th",
  "vn",
  "ph",
]);

const LATAM_TVG_TLDS = new Set<string>([
  "mx",
  "co",
  "ar",
  "cl",
  "pe",
  "gt",
  "hn",
  "cr",
  "pa",
  "ni",
  "ec",
  "ve",
  "uy",
  "py",
  "bo",
  "do",
  "pr",
  "cu",
]);

const FOREIGN_PREFIX_PATTERN =
  /(?:^|[\s|[(-])(DE|UK|FR|IT|BR|PT|PL|RU|TR|NL|RO|GR|AU|NZ|MK)\s*[:|\-]/;
const SPAIN_PREFIX_PATTERN = /(?:^|[\s|[(-])ES\s*[:|\-]/;
const SPAIN_TVG_TLD_PATTERN = /\.es(?:@|$)/i;
const TVG_TLD_PATTERN = /\.([a-z]{2})(?:@|$)/i;

const EL_SALVADOR_HINT_PATTERN =
  /(?:\.sv(?:@|$)|\bel\s+salvador\b|\bsalvador\b|\btcs\b|\bmegavision\b|\bteleprensa\b)/i;
const LATAM_HINT_PATTERN =
  /(?:latinamerica|latam|panregional|\blatino(?:america)?\b|\bespanol\b|\bspanish\b|\bmexico\b|\bcolombia\b|\bargentina\b|\bchile\b|\bperu\b|andes|\bguatemala\b|\bhonduras\b|\bcosta\s+rica\b|\bpanama\b|\bsur\b|\bnorte\b|\bdeportes\b|telemundo|univision|unimas|galavision|estrellas|azteca)/i;
const SPAIN_URL_HOST_PATTERN = /^https?:\/\/[^/]*\.es(?:\/|:|$)/i;
const ENGLISH_URL_HINT_PATTERN =
  /(?:\/usa[_-]|content_language=en\b|appname=xumo|xumo_web|duckhunting|goldenboy|cricket)/i;
const FOREIGN_AT_REGION_PATTERN =
  /@(?:czech|poland|hungary|romania|bulgaria|germany|france|italy|uk|australia|canada|asia|india|africa|middleeast|turkey|russia|brazil|portugal)/i;
const US_TVG_TLD_PATTERN = /\.us\d*(?:@|$)/i;

function foldText(value: string): string {
  return repairMojibake(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsTokenPattern(haystack: string, rawPattern: string): boolean {
  const folded = foldText(rawPattern).trim();
  if (!folded) return false;
  const regex = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(folded)}(?:$|[^a-z0-9])`, "i");
  return regex.test(haystack);
}

export function evaluateLatinoFilter(
  entry: RawM3uEntry,
  globalExcludePatterns: string[],
  options: LatinoFilterOptions = {},
): LatinoFilterResult {
  const allowSpain = options.allowSpain ?? false;
  const allowForeignTld = options.allowForeignTld ?? false;
  const requireCountry = options.requireCountry?.toLowerCase();
  const tvgId = (entry.tvgId ?? "").trim();
  const combinedText = foldText(
    [entry.name, entry.tvgName ?? "", entry.group, tvgId].filter(Boolean).join(" "),
  );

  if (requireCountry === "sv") {
    const tldMatch = tvgId.match(TVG_TLD_PATTERN);
    const tld = tldMatch?.[1]?.toLowerCase();
    if (tld && tld !== "sv") {
      return {
        allowed: false,
        affinityScore: 0,
        reason: `Excluded non-SV tvg-id country (.${tld}) for El Salvador channel`,
      };
    }
    const hasSvSignal =
      /\.sv(?:@|$)/i.test(tvgId) || EL_SALVADOR_HINT_PATTERN.test(combinedText);
    if (!hasSvSignal) {
      return {
        allowed: false,
        affinityScore: 0,
        reason: "Missing required El Salvador (.sv) country signal",
      };
    }
  }

  if (tvgId) {
    if (!allowSpain && SPAIN_TVG_TLD_PATTERN.test(tvgId)) {
      return { allowed: false, affinityScore: 0, reason: `Excluded Spain tvg-id (${tvgId})` };
    }
    if (!allowForeignTld && FOREIGN_AT_REGION_PATTERN.test(tvgId)) {
      return {
        allowed: false,
        affinityScore: 0,
        reason: `Excluded foreign region suffix in tvg-id (${tvgId})`,
      };
    }
    const tldMatch = tvgId.match(TVG_TLD_PATTERN);
    const tld = tldMatch?.[1]?.toLowerCase();
    if (tld && NON_LATINO_TVG_TLDS.has(tld) && !allowForeignTld) {
      return {
        allowed: false,
        affinityScore: 0,
        reason: `Excluded non-Latino tvg-id country (.${tld})`,
      };
    }
    if (
      US_TVG_TLD_PATTERN.test(tvgId) &&
      !LATAM_HINT_PATTERN.test(combinedText) &&
      !EL_SALVADOR_HINT_PATTERN.test(combinedText)
    ) {
      return {
        allowed: false,
        affinityScore: 0,
        reason: `Excluded non-Latino US tvg-id (${tvgId})`,
      };
    }
  }

  if (
    ENGLISH_URL_HINT_PATTERN.test(entry.url) &&
    !LATAM_HINT_PATTERN.test(combinedText) &&
    !EL_SALVADOR_HINT_PATTERN.test(combinedText)
  ) {
    return { allowed: false, affinityScore: 0, reason: "Excluded English/US stream URL" };
  }

  if (!allowSpain && SPAIN_URL_HOST_PATTERN.test(entry.url)) {
    return { allowed: false, affinityScore: 0, reason: "Excluded Spain (.es) stream host" };
  }

  if (
    !allowForeignTld &&
    (FOREIGN_PREFIX_PATTERN.test(entry.name) || FOREIGN_PREFIX_PATTERN.test(entry.group))
  ) {
    return { allowed: false, affinityScore: 0, reason: "Excluded non-Spanish region prefix" };
  }

  if (
    !allowSpain &&
    (SPAIN_PREFIX_PATTERN.test(entry.name) || SPAIN_PREFIX_PATTERN.test(entry.group))
  ) {
    return { allowed: false, affinityScore: 0, reason: "Excluded Spain (ES) prefix" };
  }

  for (const pattern of globalExcludePatterns) {
    const foldedPattern = foldText(pattern);
    if (
      allowSpain &&
      (foldedPattern === "espana" || foldedPattern === "spain" || foldedPattern === "movistar")
    ) {
      continue;
    }
    if (
      allowForeignTld &&
      (foldedPattern === "france" || foldedPattern === "germany" || foldedPattern === "deutsch")
    ) {
      continue;
    }
    if (containsTokenPattern(combinedText, foldedPattern)) {
      return {
        allowed: false,
        affinityScore: 0,
        reason: `Excluded by global pattern "${pattern}"`,
      };
    }
  }

  if (EL_SALVADOR_HINT_PATTERN.test(combinedText)) {
    return { allowed: true, affinityScore: 3 };
  }

  const tldMatch = tvgId.match(TVG_TLD_PATTERN);
  const tld = tldMatch?.[1]?.toLowerCase();
  if ((tld && LATAM_TVG_TLDS.has(tld)) || LATAM_HINT_PATTERN.test(combinedText)) {
    return { allowed: true, affinityScore: 2 };
  }

  return { allowed: true, affinityScore: 1 };
}
