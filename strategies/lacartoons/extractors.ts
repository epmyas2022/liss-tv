import * as cheerio from "cheerio";
import { isDeadCdn } from "@/strategies/_shared/extractors/index";
import { LACARTOONS_USER_AGENT } from "./client";
import {
  LACARTOONS_BASE_URL,
  type LacartoonsExtractedCandidate,
} from "./types";

const EXTRACTOR_TIMEOUT_MS = 8_000;
const DAY_MS = 86_400_000;
const AES_KEY_HEX_LEN = 32;

// Key/IV seed characters used by turboembed.com's Web Crypto AES-128-CBC tracking token
const TURBO_KEY_CHARS = ["𝕊", "𝔼", "𝕮", "𝚁", "𝔼", "𝚃", "𝓚", "𝓔", "𝓨", "𝟙", "𝟚", "𝟛"] as const;
const TURBO_SALT_CHARS = ["🔐", "🗝️", "🔑", "🚪", "🛡️", "⚡"] as const;

function hexToUint8Array(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function arrayBufferToHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function buildTurboembedAesKeyHex(nowMs: number = Date.now()): string {
  let hex = "";
  for (const ch of TURBO_KEY_CHARS) {
    hex += (ch.codePointAt(0) ?? 0).toString(16);
  }
  const dayNumber = Math.floor(nowMs / DAY_MS);
  hex += dayNumber.toString(16);
  return hex.slice(0, AES_KEY_HEX_LEN).padEnd(AES_KEY_HEX_LEN, "0");
}

export function buildTurboembedAesIvHex(hostname: string): string {
  let hex = "";
  for (const ch of TURBO_SALT_CHARS) {
    hex += (ch.codePointAt(0) ?? 0).toString(16);
  }
  if (hostname) {
    const encoded = new TextEncoder().encode(hostname);
    hex += Array.from(encoded)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return hex.length > AES_KEY_HEX_LEN
    ? hex.slice(0, AES_KEY_HEX_LEN)
    : hex.padEnd(AES_KEY_HEX_LEN, "0");
}

export async function encryptTurboembedSlug(
  slug: string,
  hostname: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const keyBytes = hexToUint8Array(buildTurboembedAesKeyHex(nowMs));
  const ivBytes = hexToUint8Array(buildTurboembedAesIvHex(hostname));
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes.buffer as ArrayBuffer,
    { name: "AES-CBC" },
    false,
    ["encrypt"],
  );
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: ivBytes.buffer as ArrayBuffer },
    cryptoKey,
    new TextEncoder().encode(slug),
  );
  return arrayBufferToHex(encrypted);
}

export async function decryptTurboembedTracking(
  hexCiphertext: string,
  hostname: string,
  nowMs: number = Date.now(),
): Promise<string> {
  const keyBytes = hexToUint8Array(buildTurboembedAesKeyHex(nowMs));
  const ivBytes = hexToUint8Array(buildTurboembedAesIvHex(hostname));
  const cipherBytes = hexToUint8Array(hexCiphertext);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes.buffer as ArrayBuffer,
    { name: "AES-CBC" },
    false,
    ["decrypt"],
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: ivBytes.buffer as ArrayBuffer },
    cryptoKey,
    cipherBytes.buffer as ArrayBuffer,
  );
  return new TextDecoder().decode(decrypted);
}

interface TurboembedStreamPayload {
  stream?: {
    hls?: string;
    tiktok?: string;
    tiktok_alt?: string;
  };
}

export async function extractTurboembedCandidates(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<LacartoonsExtractedCandidate[]> {
  let parsed: URL;
  try {
    parsed = new URL(embedUrl);
  } catch {
    return [];
  }

  let turboUrl = embedUrl;
  // Resolve rpmvid/cubeembed hash redirect (e.g. https://cubeembed.rpmvid.com/#bfjeqt)
  if (/rpmvid|cubeembed/i.test(parsed.hostname)) {
    const file1 = parsed.hash.replace(/^#/, "").trim();
    if (!file1) return [];

    const qs = new URLSearchParams({ file1, host: parsed.hostname });
    const resolveUrl = `${parsed.origin}/api/public/resolve?${qs.toString()}`;
    try {
      const res = await fetchFn(resolveUrl, {
        headers: {
          "User-Agent": LACARTOONS_USER_AGENT,
          Referer: `${parsed.origin}/`,
          "X-Forwarded-Host": parsed.hostname,
        },
        signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { url?: string };
      if (!data.url || !/^https?:\/\//i.test(data.url)) return [];
      turboUrl = data.url;
    } catch {
      return [];
    }
  }

  let target: URL;
  try {
    target = new URL(turboUrl);
  } catch {
    return [];
  }

  if (!/turboembed|turbovio/i.test(target.hostname)) {
    return [];
  }

  const slug = target.pathname.split("/").filter(Boolean).pop() ?? "";
  if (!slug) return [];

  try {
    const encryptedSlug = await encryptTurboembedSlug(slug, target.hostname, nowMs);
    const pv = target.searchParams.get("pv");
    const trackingUrl = `${target.origin}/api/stream/tracking?c=${encryptedSlug}${
      pv ? `&pv=${encodeURIComponent(pv)}` : ""
    }`;

    const res = await fetchFn(trackingUrl, {
      headers: {
        "User-Agent": LACARTOONS_USER_AGENT,
        Referer: target.href,
        Origin: target.origin,
      },
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });

    if (!res.ok && res.status !== 204) return [];

    let token = res.headers.get("x-tracking")?.trim() ?? "";
    if (!token) {
      const rawBody = await res.text();
      if (rawBody) {
        const parsedBody = JSON.parse(rawBody) as { tracking?: string };
        token = parsedBody.tracking?.trim() ?? "";
      }
    }
    if (!token) return [];

    const decryptedText = await decryptTurboembedTracking(token, target.hostname, nowMs);
    const payload = JSON.parse(decryptedText) as TurboembedStreamPayload;
    const streamObj = payload.stream;
    if (!streamObj) return [];

    // Prefer dedicated HLS origin first, then fall back to tiktok variants
    const orderedUrls = [streamObj.hls, streamObj.tiktok, streamObj.tiktok_alt].filter(
      (u): u is string => Boolean(u && /^https?:\/\//i.test(u) && !isDeadCdn(u)),
    );

    const referer = `${target.origin}/`;
    const seen = new Set<string>();
    const candidates: LacartoonsExtractedCandidate[] = [];
    for (const url of orderedUrls) {
      if (seen.has(url)) continue;
      seen.add(url);
      candidates.push({ url, referer, mediaType: "hls" });
    }
    return candidates;
  } catch (err) {
    console.warn(`[LACartoons] Turboembed extraction failed for ${embedUrl}:`, err);
    return [];
  }
}

interface EmbedOriginPlayState {
  data?: {
    ad?: string;
    view?: string;
    hls?: string;
    mp4?: string;
  };
  error?: string;
}

export function parseEmbedOriginPlayState(html: string): EmbedOriginPlayState | null {
  const $ = cheerio.load(html);
  const raw = $("#so-play").text().trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw) as EmbedOriginPlayState;
  } catch {
    return null;
  }
}

export async function extractEmbedOriginCandidates(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<LacartoonsExtractedCandidate[]> {
  let parsed: URL;
  try {
    parsed = new URL(embedUrl);
  } catch {
    return [];
  }

  if (!/embedorigin|streamorigin/i.test(parsed.hostname)) {
    return [];
  }

  const codeMatch = parsed.pathname.match(/\/e\/([^/?#]+)/i);
  const code = codeMatch?.[1];
  if (!code) return [];

  const embedOrigin = parsed.origin;
  const referer = `${embedOrigin}/`;

  try {
    const firstRes = await fetchFn(embedUrl, {
      headers: {
        "User-Agent": LACARTOONS_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        Referer: `${LACARTOONS_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!firstRes.ok) return [];

    let state = parseEmbedOriginPlayState(await firstRes.text());
    if (!state?.data) return [];

    // EmbedOrigin gates the final HLS/MP4 URL behind a 2nd request carrying the issued ad/view tokens
    if (!state.data.hls && !state.data.mp4 && state.data.ad) {
      if (state.data.view) {
        await fetchFn(`${embedOrigin}/app/v1/play/${encodeURIComponent(code)}/beat`, {
          method: "POST",
          headers: {
            "User-Agent": LACARTOONS_USER_AGENT,
            "Content-Type": "application/json",
            Referer: embedUrl,
            Origin: embedOrigin,
          },
          body: JSON.stringify({
            session: `lc${Date.now().toString(36)}`,
            watched_sec: 0,
            adblock: false,
            ref: `${LACARTOONS_BASE_URL}/`,
            pos: 0,
            len: 0,
            view: state.data.view,
          }),
          signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
        }).catch(() => undefined);
      }

      const qs = new URLSearchParams({ ad: state.data.ad });
      if (state.data.view) qs.set("view", state.data.view);
      const secondRes = await fetchFn(
        `${embedOrigin}/e/${encodeURIComponent(code)}?${qs.toString()}`,
        {
          headers: {
            "User-Agent": LACARTOONS_USER_AGENT,
            Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
            Referer: embedUrl,
          },
          redirect: "follow",
          signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
        },
      );
      if (!secondRes.ok) return [];
      state = parseEmbedOriginPlayState(await secondRes.text());
    }

    const candidates: LacartoonsExtractedCandidate[] = [];
    const hls = state?.data?.hls?.trim();
    const mp4 = state?.data?.mp4?.trim();

    if (hls && /^https?:\/\//i.test(hls) && !isDeadCdn(hls)) {
      candidates.push({ url: hls, referer, mediaType: "hls" });
    }
    if (mp4 && /^https?:\/\//i.test(mp4) && !isDeadCdn(mp4)) {
      candidates.push({ url: mp4, referer, mediaType: "mp4" });
    }

    return candidates;
  } catch (err) {
    console.warn(`[LACartoons] EmbedOrigin extraction failed for ${embedUrl}:`, err);
    return [];
  }
}

const OKRU_REFERER = "https://ok.ru/";
const OKRU_QUALITY_RANK: Readonly<Record<string, number>> = {
  mobile: 1,
  lowest: 2,
  low: 3,
  sd: 4,
  hd: 5,
  full: 6,
  quad: 7,
  ultra: 8,
};

interface OkRuVideoEntry {
  name?: unknown;
  url?: unknown;
}

interface OkRuMetadata {
  hlsManifestUrl?: unknown;
  ondemandHls?: unknown;
  hlsMasterPlaylistUrl?: unknown;
  videos?: unknown;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function pickBestOkRuMp4Url(videos: unknown): string | null {
  if (!Array.isArray(videos) || videos.length === 0) return null;

  let bestUrl: string | null = null;
  let bestRank = -1;

  for (let i = 0; i < videos.length; i++) {
    const entry = videos[i] as OkRuVideoEntry | null;
    const rawUrl = typeof entry?.url === "string" ? entry.url.trim() : "";
    if (!/^https?:\/\//i.test(rawUrl) || isDeadCdn(rawUrl)) continue;

    const qualityName = typeof entry?.name === "string" ? entry.name.toLowerCase() : "";
    const rank = (OKRU_QUALITY_RANK[qualityName] ?? 0) * 100 + i;
    if (rank >= bestRank) {
      bestRank = rank;
      bestUrl = rawUrl;
    }
  }

  return bestUrl;
}

export function parseOkRuCandidatesFromHtml(html: string): LacartoonsExtractedCandidate[] {
  const optionsMatch =
    html.match(/data-options="([^"]+)"/i) ?? html.match(/data-options='([^']+)'/i);
  if (!optionsMatch) return [];

  try {
    const outer = JSON.parse(decodeHtmlEntities(optionsMatch[1])) as {
      flashvars?: { metadata?: unknown };
    };
    const rawMeta = outer.flashvars?.metadata;
    const meta = (
      typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta
    ) as OkRuMetadata | null;
    if (!meta) return [];

    const candidates: LacartoonsExtractedCandidate[] = [];
    const seen = new Set<string>();

    const hlsUrls = [meta.hlsManifestUrl, meta.ondemandHls, meta.hlsMasterPlaylistUrl];
    for (const rawHls of hlsUrls) {
      const url = typeof rawHls === "string" ? rawHls.trim() : "";
      if (!/^https?:\/\//i.test(url) || isDeadCdn(url) || seen.has(url)) continue;
      seen.add(url);
      candidates.push({ url, referer: OKRU_REFERER, mediaType: "hls" });
    }

    const bestMp4 = pickBestOkRuMp4Url(meta.videos);
    if (bestMp4 && !seen.has(bestMp4)) {
      seen.add(bestMp4);
      candidates.push({ url: bestMp4, referer: OKRU_REFERER, mediaType: "mp4" });
    }

    return candidates;
  } catch {
    return [];
  }
}

export async function extractOkRuCandidates(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<LacartoonsExtractedCandidate[]> {
  let parsed: URL;
  try {
    parsed = new URL(embedUrl);
  } catch {
    return [];
  }

  if (!/(?:^|\.)(?:ok\.ru|odnoklassniki\.ru)$/i.test(parsed.hostname)) {
    return [];
  }

  try {
    const res = await fetchFn(embedUrl, {
      headers: {
        "User-Agent": LACARTOONS_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        Referer: `${LACARTOONS_BASE_URL}/`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!res.ok) return [];

    return parseOkRuCandidatesFromHtml(await res.text());
  } catch (err) {
    console.warn(`[LACartoons] OK.ru extraction failed for ${embedUrl}:`, err);
    return [];
  }
}
