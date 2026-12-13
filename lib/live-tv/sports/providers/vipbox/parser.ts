import { createHash } from "node:crypto";
import type { LiveSportsEvent, SportsSourceRef } from "@/lib/live-tv/sports/types";
import {
  VIPBOX_BASE_URL,
  VIPBOX_PROVIDER_ID,
  VIPBOX_SLOTS_PER_EVENT,
  type VipboxEmbedAttributes,
  type VipboxSecKeyConfig,
  type VipboxSiteConfig,
} from "@/lib/live-tv/sports/providers/vipbox/types";

const EVENT_ROW_PATTERN =
  /<details[^>]*tv-data-events-row[^>]*>[\s\S]*?<a\s+([^>]+)>([\s\S]*?)<\/a>[\s\S]*?<\/details>/gi;
const HREF_ATTR_PATTERN = /\bhref=["']([^"']+)["']/i;
const TITLE_ATTR_PATTERN = /\btitle=["']([^"']+)["']/i;
const CLASS_ATTR_PATTERN = /\bclass=["']([^"']+)["']/i;
const TIME_CONTENT_PATTERN = /<time[^>]*\bcontent=["']([^"']+)["'][^>]*>/i;
const EVENT_ICON_PATTERN = /\bevent-icon\s+([a-z0-9_-]+)/i;
const SITE_CONFIG_PATTERN = /const\s+siteConfig\s*=\s*(\{[\s\S]*?\});/;
const EMBED_SCRIPT_TAG_PATTERN = /<script[^>]+embedv4\.min\.js[^>]*>/i;
const OPEN_URI_ATTR_PATTERN = /\bdata-openuri=["'](\/[^"']+)["']/gi;
const SEC_KEY_CONFIG_PATTERN =
  /SecKeyPlayerConfig(?:\[[^\]]+\]|\.[A-Za-z0-9_]+)?\s*=\s*(\{[\s\S]*?"kelVal"\s*:\s*"[^"]+"\s*\}+);/;
const STUDY_CONFIG_MARKER = "window.STUDY_CONFIG";
const STREAM_NUMBER_PATH_PATTERN = /^\/[a-z0-9-]+\/\d+\/stream-/i;
const PRINTABLE_ASCII_PATTERN = /^[\x20-\x7E]+$/;
const DIRECT_URL_PREFIX_PATTERN = /^(?:https?:\/\/|\/|\.{1,2}\/)/i;

const REGION_TO_LEAGUE: Record<string, string> = {
  spain: "España / LaLiga",
  england: "Inglaterra / Premier",
  italy: "Italia / Serie A",
  germany: "Alemania / Bundesliga",
  france: "Francia / Ligue 1",
  portugal: "Portugal",
  mexico: "México / Liga MX",
  argentina: "Argentina",
  brazil: "Brasil",
  chile: "Chile",
  colombia: "Colombia",
  peru: "Perú",
  usa: "USA / MLS",
  champions: "Champions League",
  europa: "Europa League",
  football: "Fútbol",
};

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function stableHash(value: string): string {
  return createHash("sha1").update(value).digest("hex").slice(0, 16);
}

function resolveAbsoluteUrl(pathOrUrl: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  return new URL(pathOrUrl, baseUrl).href;
}

function normalizeLeagueLabel(regionCode?: string): string {
  if (!regionCode) {
    return "Fútbol";
  }
  const key = regionCode.trim().toLowerCase();
  return REGION_TO_LEAGUE[key] ?? "Fútbol";
}

function buildEventSources(
  eventUrl: string,
  slotCount: number = VIPBOX_SLOTS_PER_EVENT,
): SportsSourceRef[] {
  const sources: SportsSourceRef[] = [];
  for (let slot = 1; slot <= slotCount; slot += 1) {
    const targetUrl = `${eventUrl}#slot=${slot}`;
    sources.push({
      id: `sports:${VIPBOX_PROVIDER_ID}:${stableHash(targetUrl)}`,
      providerId: VIPBOX_PROVIDER_ID,
      label: `Señal ${slot}`,
      targetUrl,
    });
  }
  return sources;
}

export function parseVipboxEventsHtml(
  html: string,
  baseUrl: string = VIPBOX_BASE_URL,
): LiveSportsEvent[] {
  const events: LiveSportsEvent[] = [];
  const seenUrls = new Set<string>();

  for (const match of html.matchAll(EVENT_ROW_PATTERN)) {
    const anchorAttrs = match[1] ?? "";
    const anchorInner = match[2] ?? "";

    const hrefMatch = anchorAttrs.match(HREF_ATTR_PATTERN);
    if (!hrefMatch) continue;
    const rawHref = hrefMatch[1].trim();
    if (!rawHref || rawHref === "/") continue;

    const eventUrl = resolveAbsoluteUrl(rawHref, baseUrl);
    if (seenUrls.has(eventUrl)) continue;
    seenUrls.add(eventUrl);

    const titleAttr = anchorAttrs.match(TITLE_ATTR_PATTERN)?.[1];
    const fallbackTitle = anchorInner
      .replace(/<time[^>]*>[\s\S]*?<\/time>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    const title = decodeHtmlEntities(titleAttr || fallbackTitle);
    if (!title) continue;

    const classAttr = anchorAttrs.match(CLASS_ATTR_PATTERN)?.[1] ?? "";
    const isLive = /\btext-rose\b/i.test(classAttr);
    const startsAt = anchorInner.match(TIME_CONTENT_PATTERN)?.[1]?.trim();
    const regionCode = anchorInner.match(EVENT_ICON_PATTERN)?.[1];

    events.push({
      id: `${VIPBOX_PROVIDER_ID}:${stableHash(eventUrl)}`,
      providerId: VIPBOX_PROVIDER_ID,
      title,
      league: normalizeLeagueLabel(regionCode),
      startsAt,
      isLive,
      logo: null,
      sources: buildEventSources(eventUrl),
    });
  }

  return events;
}

export function parseSlotFromTargetUrl(targetUrl: string): {
  pageUrl: string;
  slot: number;
} {
  const hashIndex = targetUrl.indexOf("#slot=");
  if (hashIndex < 0) {
    return { pageUrl: targetUrl, slot: 1 };
  }
  const pageUrl = targetUrl.slice(0, hashIndex);
  const rawSlot = Number.parseInt(targetUrl.slice(hashIndex + "#slot=".length), 10);
  const slot = Number.isFinite(rawSlot) && rawSlot >= 1 ? rawSlot : 1;
  return { pageUrl, slot };
}

export function extractSiteConfig(html: string): VipboxSiteConfig | null {
  const match = html.match(SITE_CONFIG_PATTERN);
  if (!match) return null;

  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.csrf !== "string" ||
      typeof obj.csrf_ip !== "string" ||
      typeof obj.sec_hash !== "string" ||
      (typeof obj.sec_expires !== "string" && typeof obj.sec_expires !== "number")
    ) {
      return null;
    }
    return {
      csrf: obj.csrf,
      csrf_ip: obj.csrf_ip,
      sec_expires: String(obj.sec_expires),
      sec_hash: obj.sec_hash,
    };
  } catch {
    return null;
  }
}

function readTagAttribute(tag: string, attrName: string): string | undefined {
  const pattern = new RegExp(`\\b${attrName}=["']([^"']+)["']`, "i");
  return tag.match(pattern)?.[1]?.trim();
}

export function extractEmbedAttributes(html: string): VipboxEmbedAttributes | null {
  const tagMatch = html.match(EMBED_SCRIPT_TAG_PATTERN);
  if (!tagMatch) return null;

  const tag = tagMatch[0];
  const pldm = readTagAttribute(tag, "data-pldm");
  const pid = readTagAttribute(tag, "data-pid");
  const play = readTagAttribute(tag, "data-play");
  if (!pldm || !pid || !play) return null;

  const fallbackRaw = readTagAttribute(tag, "data-fallback-domains") ?? "";
  const fallbackDomains = fallbackRaw
    .split(",")
    .map((domain) => domain.trim())
    .filter((domain) => domain.length > 0 && domain !== pldm);

  return {
    pldm,
    fallbackDomains,
    gc: readTagAttribute(tag, "data-gc") || "sports",
    pid,
    play,
    player: readTagAttribute(tag, "data-player") || "jw",
  };
}

export function extractStreamPageUrls(
  html: string,
  baseUrl: string = VIPBOX_BASE_URL,
): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();

  for (const match of html.matchAll(OPEN_URI_ATTR_PATTERN)) {
    const path = match[1]?.trim();
    if (!path || !STREAM_NUMBER_PATH_PATTERN.test(path)) continue;
    const fullUrl = resolveAbsoluteUrl(path, baseUrl);
    if (seen.has(fullUrl)) continue;
    seen.add(fullUrl);
    urls.push(fullUrl);
  }

  return urls;
}

export function isDashDrmEmbedHtml(html: string): boolean {
  return html.includes(STUDY_CONFIG_MARKER) && html.includes('"clearkey"');
}

export function extractSecKeyConfig(html: string): VipboxSecKeyConfig | null {
  const match = html.match(SEC_KEY_CONFIG_PATTERN);
  if (!match) return null;

  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== "object") return null;
    const root = parsed as Record<string, unknown>;
    const candidate =
      root.urlSource !== undefined
        ? root
        : (Object.values(root).find(
            (val) =>
              val !== null &&
              typeof val === "object" &&
              (val as Record<string, unknown>).urlSource !== undefined,
          ) as Record<string, unknown> | undefined);

    if (!candidate) return null;
    if (
      candidate.urlSource === undefined ||
      candidate.secTokenUrl === undefined ||
      typeof candidate.sCode !== "string" ||
      typeof candidate.strUnqId !== "string" ||
      typeof candidate.device_id !== "string" ||
      typeof candidate.session_id !== "string" ||
      (typeof candidate.expireTs !== "string" && typeof candidate.expireTs !== "number")
    ) {
      return null;
    }

    return candidate as unknown as VipboxSecKeyConfig;
  } catch {
    return null;
  }
}

export function decodeVipboxEncodedField(value: string | number[]): string {
  if (Array.isArray(value)) {
    const ascii = String.fromCharCode(...value);
    return Buffer.from(ascii, "base64").toString("utf8");
  }

  const trimmed = value.trim();
  if (!trimmed || DIRECT_URL_PREFIX_PATTERN.test(trimmed)) {
    return trimmed;
  }

  const decoded = Buffer.from(trimmed, "base64").toString("utf8");
  return PRINTABLE_ASCII_PATTERN.test(decoded) ? decoded : trimmed;
}
