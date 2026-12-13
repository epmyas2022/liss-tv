import {
  SportsDrmUnsupportedError,
  SportsStreamNotFoundError,
  type ResolvedSportsStream,
} from "@/lib/live-tv/sports/types";
import {
  decodeVipboxEncodedField,
  extractEmbedAttributes,
  extractSecKeyConfig,
  extractSiteConfig,
  extractStreamPageUrls,
  isDashDrmEmbedHtml,
  parseSlotFromTargetUrl,
} from "@/lib/live-tv/sports/providers/vipbox/parser";
import {
  VIPBOX_BASE_URL,
  VIPBOX_FOOTBALL_LIST_PATH,
  VIPBOX_PROVIDER_ID,
  type VipboxAuthResponse,
  type VipboxEmbedAttributes,
  type VipboxSecKeyConfig,
  type VipboxSiteConfig,
} from "@/lib/live-tv/sports/providers/vipbox/types";
import { BROWSER_UA } from "@/utils/browser";

const PAGE_FETCH_TIMEOUT_MS = 8_000;
const EMBED_POST_TIMEOUT_MS = 8_000;
const AUTH_FETCH_TIMEOUT_MS = 6_000;
const MANIFEST_PROBE_TIMEOUT_MS = 5_000;
const MAX_STREAM_PAGES_TO_TRY = 12;
const DEFAULT_SESSION_TTL_MS = 4 * 60 * 1000;
const MIN_SESSION_TTL_MS = 2 * 60 * 1000;
const MAX_SESSION_TTL_MS = 5 * 60 * 1000;
const EXPIRY_SAFETY_MARGIN_MS = 45_000;

export interface VipboxResolverDeps {
  fetchFn?: typeof fetch;
  baseUrl?: string;
  userAgent?: string;
  nowFn?: () => number;
}

type EmbedAttemptOutcome =
  | { kind: "hls"; stream: ResolvedSportsStream }
  | { kind: "drm" }
  | { kind: "unavailable" };

function buildTimedSignal(timeoutMs: number, parentSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!parentSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([parentSignal, timeoutSignal]);
}

function buildEmbedPayloadBase64(
  siteConfig: VipboxSiteConfig,
  embedAttrs: VipboxEmbedAttributes,
): string {
  const payload = {
    pid: embedAttrs.pid,
    vimg: embedAttrs.play,
    player: embedAttrs.player,
    csrf: siteConfig.csrf,
    csrf_ip: siteConfig.csrf_ip,
    expires: siteConfig.sec_expires,
    sec_hash: siteConfig.sec_hash,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
}

function computeSessionExpiryMs(auth: VipboxAuthResponse | null, nowMs: number): number {
  const validUntilSec = auth?.valid_until;
  if (typeof validUntilSec === "number" && Number.isFinite(validUntilSec)) {
    const rawTtl = validUntilSec * 1000 - nowMs - EXPIRY_SAFETY_MARGIN_MS;
    const clampedTtl = Math.min(
      MAX_SESSION_TTL_MS,
      Math.max(MIN_SESSION_TTL_MS, rawTtl),
    );
    return nowMs + clampedTtl;
  }
  return nowMs + DEFAULT_SESSION_TTL_MS;
}

async function fetchHtmlText(
  fetchFn: typeof fetch,
  url: string,
  referer: string,
  userAgent: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const res = await fetchFn(url, {
      headers: {
        "User-Agent": userAgent,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer,
      },
      redirect: "follow",
      signal: buildTimedSignal(PAGE_FETCH_TIMEOUT_MS, signal),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function postEmbedHost(
  fetchFn: typeof fetch,
  embedHost: string,
  gc: string,
  payloadB64: string,
  baseUrl: string,
  userAgent: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const origin = new URL(baseUrl).origin;
  const postUrl = `https://${embedHost}/vimpl/${encodeURIComponent(gc)}`;
  try {
    const res = await fetchFn(postUrl, {
      method: "POST",
      headers: {
        "User-Agent": userAgent,
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: origin,
        Referer: `${origin}/`,
      },
      body: new URLSearchParams({ payload: payloadB64 }).toString(),
      signal: buildTimedSignal(EMBED_POST_TIMEOUT_MS, signal),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

async function authorizeAndProbeHls(
  fetchFn: typeof fetch,
  cfg: VipboxSecKeyConfig,
  embedHost: string,
  userAgent: string,
  nowFn: () => number,
  signal?: AbortSignal,
): Promise<ResolvedSportsStream | null> {
  const streamUrl = decodeVipboxEncodedField(cfg.urlSource);
  const secTokenBase = decodeVipboxEncodedField(cfg.secTokenUrl);
  if (!streamUrl || !secTokenBase) {
    return null;
  }

  const embedOrigin = `https://${embedHost}`;
  const embedReferer = `${embedOrigin}/`;
  const csrfHeader = cfg.csrf_token
    ? Buffer.from(cfg.csrf_token, "base64").toString("utf8")
    : "";

  const authUrl = new URL(secTokenBase, embedOrigin);
  authUrl.searchParams.set("scode", String(cfg.sCode));
  authUrl.searchParams.set("stream", String(cfg.strUnqId));
  authUrl.searchParams.set("expires", String(cfg.expireTs));
  authUrl.searchParams.set("u_id", String(cfg.device_id));
  authUrl.searchParams.set("session_id", String(cfg.session_id));
  authUrl.searchParams.set("host_id", String(cfg.edgeHostId ?? ""));

  let authJson: VipboxAuthResponse | null = null;
  try {
    const authRes = await fetchFn(authUrl.href, {
      headers: {
        "User-Agent": userAgent,
        Origin: embedOrigin,
        Referer: embedReferer,
        [cfg.tokenName_2 || "Accept"]: cfg.tokenValue_2 || "application/json",
        [cfg.tokenName || "X-CSRF-Auth"]: csrfHeader,
      },
      signal: buildTimedSignal(AUTH_FETCH_TIMEOUT_MS, signal),
    });
    if (!authRes.ok) {
      return null;
    }
    try {
      authJson = (await authRes.json()) as VipboxAuthResponse;
    } catch {
      authJson = null;
    }
  } catch {
    return null;
  }

  try {
    const manifestRes = await fetchFn(streamUrl, {
      headers: {
        "User-Agent": userAgent,
        Origin: embedOrigin,
        Referer: embedReferer,
      },
      signal: buildTimedSignal(MANIFEST_PROBE_TIMEOUT_MS, signal),
    });
    if (!manifestRes.ok) {
      return null;
    }
    const manifestBody = await manifestRes.text();
    if (!manifestBody.includes("#EXTM3U")) {
      return null;
    }
  } catch {
    return null;
  }

  return {
    streamUrl,
    headers: {
      userAgent,
      origin: embedOrigin,
      referer: embedReferer,
    },
    format: "hls",
    expiresAt: computeSessionExpiryMs(authJson, nowFn()),
  };
}

async function resolveFromMatchPageHtml(
  html: string,
  fetchFn: typeof fetch,
  baseUrl: string,
  userAgent: string,
  nowFn: () => number,
  signal?: AbortSignal,
): Promise<EmbedAttemptOutcome> {
  const siteConfig = extractSiteConfig(html);
  const embedAttrs = extractEmbedAttributes(html);
  if (!siteConfig || !embedAttrs) {
    return { kind: "unavailable" };
  }

  const payloadB64 = buildEmbedPayloadBase64(siteConfig, embedAttrs);
  const hosts = [embedAttrs.pldm, ...embedAttrs.fallbackDomains];

  let sawDrm = false;
  for (const host of hosts) {
    const embedHtml = await postEmbedHost(
      fetchFn,
      host,
      embedAttrs.gc,
      payloadB64,
      baseUrl,
      userAgent,
      signal,
    );
    if (!embedHtml) continue;

    if (isDashDrmEmbedHtml(embedHtml)) {
      sawDrm = true;
      return { kind: "drm" };
    }

    const secKeyConfig = extractSecKeyConfig(embedHtml);
    if (!secKeyConfig) continue;

    const resolved = await authorizeAndProbeHls(
      fetchFn,
      secKeyConfig,
      host,
      userAgent,
      nowFn,
      signal,
    );
    if (resolved) {
      return { kind: "hls", stream: resolved };
    }
  }

  return sawDrm ? { kind: "drm" } : { kind: "unavailable" };
}

export async function resolveVipboxStream(
  targetUrl: string,
  deps: VipboxResolverDeps = {},
  signal?: AbortSignal,
): Promise<ResolvedSportsStream> {
  const fetchFn = deps.fetchFn ?? fetch;
  const baseUrl = deps.baseUrl ?? VIPBOX_BASE_URL;
  const userAgent = deps.userAgent ?? BROWSER_UA;
  const nowFn = deps.nowFn ?? Date.now;

  const { pageUrl, slot } = parseSlotFromTargetUrl(targetUrl);
  const listReferer = new URL(VIPBOX_FOOTBALL_LIST_PATH, baseUrl).href;

  const mainHtml = await fetchHtmlText(fetchFn, pageUrl, listReferer, userAgent, signal);
  if (!mainHtml) {
    throw new SportsStreamNotFoundError(
      VIPBOX_PROVIDER_ID,
      `Could not load VIPBox event page: ${pageUrl}`,
    );
  }

  const triedPlays = new Set<string>();
  const workingStreams: ResolvedSportsStream[] = [];
  let sawDrm = false;

  const mainEmbedAttrs = extractEmbedAttributes(mainHtml);
  if (mainEmbedAttrs) {
    triedPlays.add(mainEmbedAttrs.play);
    const mainOutcome = await resolveFromMatchPageHtml(
      mainHtml,
      fetchFn,
      baseUrl,
      userAgent,
      nowFn,
      signal,
    );
    if (mainOutcome.kind === "hls") {
      workingStreams.push(mainOutcome.stream);
      if (workingStreams.length >= slot) {
        return workingStreams[slot - 1];
      }
    } else if (mainOutcome.kind === "drm") {
      sawDrm = true;
    }
  }

  const streamPageUrls = extractStreamPageUrls(mainHtml, baseUrl).slice(
    0,
    MAX_STREAM_PAGES_TO_TRY,
  );

  for (const streamPageUrl of streamPageUrls) {
    if (signal?.aborted) {
      break;
    }

    const streamHtml = await fetchHtmlText(fetchFn, streamPageUrl, pageUrl, userAgent, signal);
    if (!streamHtml) continue;

    const attrs = extractEmbedAttributes(streamHtml);
    if (attrs && triedPlays.has(attrs.play)) {
      continue;
    }
    if (attrs) {
      triedPlays.add(attrs.play);
    }

    const outcome = await resolveFromMatchPageHtml(
      streamHtml,
      fetchFn,
      baseUrl,
      userAgent,
      nowFn,
      signal,
    );
    if (outcome.kind === "hls") {
      workingStreams.push(outcome.stream);
      if (workingStreams.length >= slot) {
        return workingStreams[slot - 1];
      }
    } else if (outcome.kind === "drm") {
      sawDrm = true;
    }
  }

  if (workingStreams.length > 0) {
    return workingStreams[workingStreams.length - 1];
  }

  if (sawDrm) {
    throw new SportsDrmUnsupportedError(
      VIPBOX_PROVIDER_ID,
      `Only DRM-protected streams were found for ${pageUrl}`,
    );
  }

  throw new SportsStreamNotFoundError(
    VIPBOX_PROVIDER_ID,
    `No playable HLS stream found for ${pageUrl}`,
  );
}
