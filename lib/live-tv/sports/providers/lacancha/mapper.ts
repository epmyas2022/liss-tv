import { createHash } from "node:crypto";
import { load, type Cheerio, type CheerioAPI } from "cheerio";
import type { AnyNode } from "domhandler";
import type {
  LiveSportsEvent,
  SportsSourceRef,
} from "@/lib/live-tv/sports/types";

export const LACANCHA_PROVIDER_ID = "lacancha";

const ID_HASH_LENGTH = 16;
const LIVE_WINDOW_MS = 3 * 60 * 60_000;

const EVENT_CONTAINER_SELECTORS = [
  "article.event-card",
  ".event-card",
  ".match-card",
  ".event-item",
  ".schedule-item",
  "[data-event]",
  "li.event",
  "tr.event",
].join(", ");

const TITLE_SELECTORS = [
  ".event-title",
  ".match-title",
  ".teams",
  "[data-title]",
  "h2",
  "h3",
  "h4",
].join(", ");

const LEAGUE_SELECTORS = ".league, .competition, .category, [data-league]";
const TIME_SELECTORS = "time[datetime], .event-time, .match-time, .time, time";
const LIVE_BADGE_SELECTORS = ".live, .en-vivo, .badge-live, .status-live";

const GENERIC_SOURCE_LABEL_REGEX =
  /^(?:opci[oó]n|option|link|enlace|ver|watch|stream|server|servidor)\s*\d*$/i;
const HH_MM_REGEX = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const LIVE_TEXT_REGEX = /\b(live|en vivo|directo)\b/i;

export interface MapLacanchaOptions {
  baseUrl: string;
  nowMs?: number;
}

function buildDeterministicId(seed: string): string {
  const hash = createHash("sha256")
    .update(seed)
    .digest("hex")
    .slice(0, ID_HASH_LENGTH);
  return `sports:${LACANCHA_PROVIDER_ID}:${hash}`;
}

function normalizeWhitespace(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

function resolveAbsoluteUrl(rawUrl: string | undefined, baseUrl: string): string | null {
  const trimmed = normalizeWhitespace(rawUrl);
  if (!trimmed || trimmed.startsWith("#") || trimmed.toLowerCase().startsWith("javascript:")) {
    return null;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

function parseKickoffIso(rawTime: string | undefined, nowMs: number): string | undefined {
  const trimmed = normalizeWhitespace(rawTime);
  if (!trimmed) {
    return undefined;
  }

  if (/^\d{10}$/.test(trimmed)) {
    return new Date(Number(trimmed) * 1000).toISOString();
  }
  if (/^\d{13}$/.test(trimmed)) {
    return new Date(Number(trimmed)).toISOString();
  }

  const hhmmMatch = HH_MM_REGEX.exec(trimmed);
  if (hhmmMatch) {
    const hours = Number(hhmmMatch[1]);
    const minutes = Number(hhmmMatch[2]);
    const seconds = hhmmMatch[3] ? Number(hhmmMatch[3]) : 0;
    if (hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59 && seconds >= 0 && seconds <= 59) {
      const refDate = new Date(nowMs);
      const utcMs = Date.UTC(
        refDate.getUTCFullYear(),
        refDate.getUTCMonth(),
        refDate.getUTCDate(),
        hours,
        minutes,
        seconds,
      );
      return new Date(utcMs).toISOString();
    }
  }

  const parsedMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedMs)) {
    return new Date(parsedMs).toISOString();
  }

  return undefined;
}

function resolveIsLive(
  explicitLive: boolean,
  startsAtIso: string | undefined,
  nowMs: number,
): boolean {
  if (explicitLive) {
    return true;
  }
  if (!startsAtIso) {
    return false;
  }
  const startsAtMs = Date.parse(startsAtIso);
  if (Number.isNaN(startsAtMs)) {
    return false;
  }
  return startsAtMs <= nowMs && nowMs - startsAtMs <= LIVE_WINDOW_MS;
}

function deriveChannelHint(
  explicitChannel: string | undefined,
  label: string,
): string | undefined {
  const trimmedChannel = normalizeWhitespace(explicitChannel);
  if (trimmedChannel) {
    return trimmedChannel;
  }
  if (label && !GENERIC_SOURCE_LABEL_REGEX.test(label)) {
    return label;
  }
  return undefined;
}

function extractSources(
  $: CheerioAPI,
  container: Cheerio<AnyNode>,
  baseUrl: string,
): SportsSourceRef[] {
  const sources: SportsSourceRef[] = [];
  const seenUrls = new Set<string>();

  container.find("a[href]").each((index, linkNode) => {
    const link = $(linkNode);
    const targetUrl = resolveAbsoluteUrl(link.attr("href"), baseUrl);
    if (!targetUrl || seenUrls.has(targetUrl)) {
      return;
    }
    seenUrls.add(targetUrl);

    const label =
      normalizeWhitespace(link.attr("data-label")) ||
      normalizeWhitespace(link.text()) ||
      normalizeWhitespace(link.attr("title")) ||
      `Opción ${index + 1}`;

    const channelHint = deriveChannelHint(
      link.attr("data-channel") || link.find(".channel-name").first().text(),
      label,
    );

    const id = buildDeterministicId(`source:${targetUrl}:${label.toLowerCase()}`);

    sources.push({
      id,
      providerId: LACANCHA_PROVIDER_ID,
      label,
      targetUrl,
      ...(channelHint ? { channelHint } : {}),
    });
  });

  return sources;
}

function extractEventTitle(container: Cheerio<AnyNode>): string {
  const attrTitle = normalizeWhitespace(container.attr("data-title"));
  if (attrTitle) {
    return attrTitle;
  }
  return normalizeWhitespace(container.find(TITLE_SELECTORS).first().text());
}

function extractEventLeague(container: Cheerio<AnyNode>): string | undefined {
  const attrLeague = normalizeWhitespace(container.attr("data-league"));
  if (attrLeague) {
    return attrLeague;
  }
  const textLeague = normalizeWhitespace(
    container.find(LEAGUE_SELECTORS).first().text(),
  );
  return textLeague || undefined;
}

function extractRawTime(container: Cheerio<AnyNode>): string | undefined {
  const attrTime =
    container.attr("data-time") ||
    container.attr("data-start") ||
    container.attr("data-kickoff");
  if (normalizeWhitespace(attrTime)) {
    return attrTime;
  }

  const timeEl = container.find(TIME_SELECTORS).first();
  if (timeEl.length === 0) {
    return undefined;
  }
  return timeEl.attr("datetime") || timeEl.text();
}

function hasExplicitLiveFlag(container: Cheerio<AnyNode>): boolean {
  const dataLive = normalizeWhitespace(container.attr("data-live")).toLowerCase();
  if (dataLive === "true" || dataLive === "1") {
    return true;
  }
  if (container.find(LIVE_BADGE_SELECTORS).length > 0) {
    return true;
  }
  const badgeText = normalizeWhitespace(
    container.find(".badge, .status, .tag").text(),
  );
  return LIVE_TEXT_REGEX.test(badgeText);
}

export function mapLacanchaHtmlToEvents(
  html: string,
  options: MapLacanchaOptions,
): LiveSportsEvent[] {
  const nowMs = options.nowMs ?? Date.now();
  const $ = load(html);

  let containers = $(EVENT_CONTAINER_SELECTORS);
  if (containers.length === 0) {
    containers = $("article, li, .match").filter((_, el) => $(el).find("a[href]").length > 0);
  }

  const events: LiveSportsEvent[] = [];
  const seenEventIds = new Set<string>();

  containers.each((_, element) => {
    const container = $(element);
    const title = extractEventTitle(container);
    if (!title) {
      return;
    }

    const sources = extractSources($, container, options.baseUrl);
    if (sources.length === 0) {
      return;
    }

    const league = extractEventLeague(container);
    const startsAt = parseKickoffIso(extractRawTime(container), nowMs);
    const isLive = resolveIsLive(hasExplicitLiveFlag(container), startsAt, nowMs);
    const logo = resolveAbsoluteUrl(
      container.find("img[src]").first().attr("src"),
      options.baseUrl,
    );

    const eventId = buildDeterministicId(
      `event:${title.toLowerCase()}:${startsAt ?? ""}:${sources[0].targetUrl}`,
    );
    if (seenEventIds.has(eventId)) {
      return;
    }
    seenEventIds.add(eventId);

    events.push({
      id: eventId,
      providerId: LACANCHA_PROVIDER_ID,
      title,
      ...(league ? { league } : {}),
      ...(startsAt ? { startsAt } : {}),
      isLive,
      logo,
      sources,
    });
  });

  return events;
}
