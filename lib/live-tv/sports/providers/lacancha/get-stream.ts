import { chromeImpersonatedFetch } from "@/lib/live-tv/chrome-fetch";
import { load } from "cheerio";
import type { LiveStreamHeaders } from "@/lib/live-tv/types";
import type { MediaUrlExtractor } from "@/lib/live-tv/sports/browser-pool";
import {
  SportsDrmUnsupportedError,
  SportsProviderError,
  SportsStreamNotFoundError,
  type ResolvedSportsStream,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";
import { LACANCHA_PROVIDER_ID } from "@/lib/live-tv/sports/providers/lacancha/mapper";
import { BROWSER_UA } from "@/utils/browser";

const STREAM_TTL_MS = 8 * 60_000;
const HTTP_FETCH_TIMEOUT_MS = 8_000;
const MAX_IFRAME_HOPS = 2;

const M3U8_URL_REGEX = /https?:\/\/[^\s"'<>\\`]+\.m3u8(?:[^\s"'<>\\`]*)?/i;
const MPD_URL_REGEX = /https?:\/\/[^\s"'<>\\`]+\.mpd(?:[^\s"'<>\\`]*)?/i;

const DRM_KEYFORMAT_PATTERNS = [
  /com\.widevine/i,
  /com\.microsoft\.playready/i,
  /org\.w3\.clearkey/i,
  /com\.apple\.streamingkeydelivery/i,
  /urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed/i,
  /urn:uuid:9a04f079-9840-4286-ab92-e65be0885f95/i,
  /urn:uuid:e2719d58-a985-b3c9-781a-b030af78d30e/i,
];

export interface GetLacanchaStreamDeps {
  baseUrl: string;
  fetchFn: typeof fetch;
  browserExtractor: MediaUrlExtractor;
  nowFn: () => number;
}

interface HttpExtractionResult {
  streamUrl: string;
  headers: LiveStreamHeaders;
}

function createFetchSignal(
  externalSignal?: AbortSignal,
  timeoutMs = HTTP_FETCH_TIMEOUT_MS,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([externalSignal, timeoutSignal]);
}

function safeOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function resolveUrl(candidate: string, parentUrl: string): string | null {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith("javascript:") || trimmed.startsWith("about:")) {
    return null;
  }
  try {
    return new URL(trimmed, parentUrl).toString();
  } catch {
    return null;
  }
}

function isMpdUrl(url: string): boolean {
  return /\.mpd(?:$|[?#])/i.test(url);
}

function hasDrmKeyInManifest(manifestText: string): boolean {
  const lines = manifestText.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith("#EXT-X-KEY") && !line.startsWith("#EXT-X-SESSION-KEY")) {
      continue;
    }
    if (DRM_KEYFORMAT_PATTERNS.some((pattern) => pattern.test(line))) {
      return true;
    }
  }
  return false;
}

function extractDirectMediaFromHtml(
  html: string,
  pageUrl: string,
): { m3u8Url?: string; mpdUrl?: string; iframeUrls: string[] } {
  const $ = load(html);

  const videoSrc =
    $("video source[src], video[src], source[src]").first().attr("src") ?? "";
  const resolvedVideoSrc = videoSrc ? resolveUrl(videoSrc, pageUrl) : null;

  if (resolvedVideoSrc && /\.m3u8(?:$|[?#])/i.test(resolvedVideoSrc)) {
    return { m3u8Url: resolvedVideoSrc, iframeUrls: [] };
  }
  if (resolvedVideoSrc && isMpdUrl(resolvedVideoSrc)) {
    return { mpdUrl: resolvedVideoSrc, iframeUrls: [] };
  }

  const m3u8Match = M3U8_URL_REGEX.exec(html);
  if (m3u8Match) {
    return { m3u8Url: m3u8Match[0], iframeUrls: [] };
  }

  const mpdMatch = MPD_URL_REGEX.exec(html);
  if (mpdMatch) {
    return { mpdUrl: mpdMatch[0], iframeUrls: [] };
  }

  const iframeUrls: string[] = [];
  $("iframe[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src) {
      return;
    }
    const resolved = resolveUrl(src, pageUrl);
    if (resolved) {
      iframeUrls.push(resolved);
    }
  });

  return { iframeUrls };
}

async function assertManifestHasNoDrm(
  streamUrl: string,
  headers: LiveStreamHeaders,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<void> {
  if (isMpdUrl(streamUrl)) {
    throw new SportsDrmUnsupportedError(
      LACANCHA_PROVIDER_ID,
      `Encrypted DASH (.mpd) stream is not supported: ${streamUrl}`,
    );
  }

  let response: Response;
  try {
    const effectiveFetch = fetchFn === fetch ? chromeImpersonatedFetch : fetchFn;
    response = await effectiveFetch(streamUrl, {
      method: "GET",
      headers: {
        "user-agent": headers.userAgent ?? BROWSER_UA,
        ...(headers.referer ? { referer: headers.referer } : {}),
        ...(headers.origin ? { origin: headers.origin } : {}),
      },
      signal: createFetchSignal(signal),
    });
  } catch {
    return;
  }

  if (!response.ok) {
    return;
  }

  const manifestText = await response.text();
  if (hasDrmKeyInManifest(manifestText)) {
    throw new SportsDrmUnsupportedError(
      LACANCHA_PROVIDER_ID,
      `HLS manifest uses unsupported DRM encryption: ${streamUrl}`,
    );
  }
}

async function tryHttpExtraction(
  targetUrl: string,
  deps: GetLacanchaStreamDeps,
  signal?: AbortSignal,
): Promise<HttpExtractionResult | null> {
  let currentUrl = targetUrl;
  let currentReferer = deps.baseUrl;
  const visited = new Set<string>();

  for (let hop = 0; hop <= MAX_IFRAME_HOPS; hop += 1) {
    if (visited.has(currentUrl)) {
      return null;
    }
    visited.add(currentUrl);

    let response: Response;
    try {
      response = await deps.fetchFn(currentUrl, {
        method: "GET",
        headers: {
          "user-agent": BROWSER_UA,
          referer: currentReferer,
          accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        signal: createFetchSignal(signal),
      });
    } catch {
      return null;
    }

    if (!response.ok) {
      return null;
    }

    const html = await response.text();
    const extracted = extractDirectMediaFromHtml(html, currentUrl);

    if (extracted.m3u8Url) {
      const origin = safeOrigin(currentUrl);
      const headers: LiveStreamHeaders = {
        userAgent: BROWSER_UA,
        referer: currentUrl,
        ...(origin ? { origin } : {}),
      };
      await assertManifestHasNoDrm(
        extracted.m3u8Url,
        headers,
        deps.fetchFn,
        signal,
      );
      return {
        streamUrl: extracted.m3u8Url,
        headers,
      };
    }

    if (extracted.mpdUrl) {
      throw new SportsDrmUnsupportedError(
        LACANCHA_PROVIDER_ID,
        `Encrypted DASH (.mpd) stream is not supported: ${extracted.mpdUrl}`,
      );
    }

    const nextIframe = extracted.iframeUrls[0];
    if (!nextIframe) {
      return null;
    }

    currentReferer = currentUrl;
    currentUrl = nextIframe;
  }

  return null;
}

export async function getLacanchaStream(
  source: SportsSourceRef,
  deps: GetLacanchaStreamDeps,
  signal?: AbortSignal,
): Promise<ResolvedSportsStream> {
  if (/\.m3u8(?:$|\?)/i.test(source.targetUrl)) {
    const directHeaders: LiveStreamHeaders = {
      userAgent: BROWSER_UA,
      referer: `${deps.baseUrl.replace(/\/+$/, "")}/`,
      origin: new URL(deps.baseUrl).origin,
    };
    await assertManifestHasNoDrm(
      source.targetUrl,
      directHeaders,
      deps.fetchFn,
      signal,
    );
    return {
      streamUrl: source.targetUrl,
      headers: directHeaders,
      format: "hls",
      expiresAt: deps.nowFn() + STREAM_TTL_MS,
    };
  }

  const httpResult = await tryHttpExtraction(source.targetUrl, deps, signal);
  if (httpResult) {
    return {
      streamUrl: httpResult.streamUrl,
      headers: httpResult.headers,
      format: "hls",
      expiresAt: deps.nowFn() + STREAM_TTL_MS,
    };
  }

  if (signal?.aborted) {
    throw new SportsStreamNotFoundError(
      LACANCHA_PROVIDER_ID,
      `Extraction aborted before browser fallback for ${source.targetUrl}`,
      { cause: signal.reason },
    );
  }

  try {
    const browserResult = await deps.browserExtractor(source.targetUrl, {
      signal,
    });

    await assertManifestHasNoDrm(
      browserResult.streamUrl,
      browserResult.headers,
      deps.fetchFn,
      signal,
    );

    return {
      streamUrl: browserResult.streamUrl,
      headers: browserResult.headers,
      format: browserResult.format,
      expiresAt: deps.nowFn() + STREAM_TTL_MS,
    };
  } catch (error: unknown) {
    if (error instanceof SportsDrmUnsupportedError) {
      if (error.providerId === LACANCHA_PROVIDER_ID) {
        throw error;
      }
      throw new SportsDrmUnsupportedError(LACANCHA_PROVIDER_ID, error.message, {
        cause: error,
      });
    }
    if (error instanceof SportsProviderError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SportsStreamNotFoundError(
      LACANCHA_PROVIDER_ID,
      `Could not extract playable stream from ${source.targetUrl}: ${message}`,
      { cause: error },
    );
  }
}
