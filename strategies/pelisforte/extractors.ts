import {
  extractM3u8CandidatesFromUnpacked,
  isDeadCdn,
  unpackDeanEdwards,
} from "@/strategies/_shared/extractors/index";
import { PELISFORTE_USER_AGENT } from "./client";

const EXTRACTOR_TIMEOUT_MS = 7_000;
const VIDARA_API_URL = "https://vidara.to/api/stream";

export interface PelisforteExtractedStream {
  url: string;
  referer: string;
  hoster: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseOkRuHlsFromHtml(html: string): string | null {
  const optionsMatch = html.match(/data-options="([^"]+)"/i);
  if (!optionsMatch) return null;

  try {
    const outer = JSON.parse(decodeHtmlEntities(optionsMatch[1])) as {
      flashvars?: { metadata?: unknown };
    };
    const rawMeta = outer.flashvars?.metadata;
    const meta = (
      typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta
    ) as { hlsManifestUrl?: unknown } | null;

    const hlsUrl = meta?.hlsManifestUrl;
    if (typeof hlsUrl === "string" && /^https?:\/\//i.test(hlsUrl)) {
      return hlsUrl;
    }
  } catch {
    // Malformed OK.ru embed metadata
  }

  return null;
}

export async function extractOkRuM3u8(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<PelisforteExtractedStream | null> {
  try {
    const res = await fetchFn(embedUrl, {
      headers: {
        "User-Agent": PELISFORTE_USER_AGENT,
        Referer: "https://mp4.nu/",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const hlsUrl = parseOkRuHlsFromHtml(html);
    if (!hlsUrl || isDeadCdn(hlsUrl)) return null;

    return {
      url: hlsUrl,
      referer: "https://ok.ru/",
      hoster: "okru",
    };
  } catch (err) {
    console.warn(`[PelisForte] OK.ru extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export async function extractVidaraM3u8(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<PelisforteExtractedStream | null> {
  let filecode: string | undefined;
  let origin = "https://vidara.to";
  try {
    const parsed = new URL(embedUrl);
    origin = parsed.origin;
    filecode = parsed.pathname.split("/").filter(Boolean).pop();
  } catch {
    return null;
  }

  if (!filecode) return null;

  try {
    const res = await fetchFn(VIDARA_API_URL, {
      method: "POST",
      headers: {
        "User-Agent": PELISFORTE_USER_AGENT,
        "Content-Type": "application/json",
        Referer: embedUrl,
        Origin: origin,
      },
      body: JSON.stringify({ filecode, device: "web" }),
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const payload = (await res.json()) as {
      streaming_url?: unknown;
      url?: unknown;
    };
    const streamUrl =
      typeof payload.streaming_url === "string"
        ? payload.streaming_url
        : typeof payload.url === "string"
          ? payload.url
          : null;

    if (!streamUrl || !/^https?:\/\//i.test(streamUrl) || isDeadCdn(streamUrl)) {
      return null;
    }

    return {
      url: streamUrl,
      referer: `${origin}/`,
      hoster: "vidara",
    };
  } catch (err) {
    console.warn(`[PelisForte] Vidara extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export async function extractOkhdM3u8(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<PelisforteExtractedStream | null> {
  try {
    const res = await fetchFn(embedUrl, {
      headers: {
        "User-Agent": PELISFORTE_USER_AGENT,
        Referer: "https://mp4.nu/",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(EXTRACTOR_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const html = await res.text();
    const packedMatch = html.match(
      /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[a-zA-Z0-9_]+[\s\S]*?\.split\(['"]\|['"]\)[\s\S]*?\)\)/,
    );
    const candidates = packedMatch
      ? extractM3u8CandidatesFromUnpacked(
          unpackDeanEdwards(packedMatch[0]) ?? html,
          embedUrl,
        )
      : extractM3u8CandidatesFromUnpacked(html, embedUrl);

    const streamUrl = candidates.find((url) => !isDeadCdn(url));
    if (!streamUrl) return null;

    let referer = "https://okhd.nu/";
    try {
      referer = `${new URL(embedUrl).origin}/`;
    } catch {
      // Keep default referer
    }

    return {
      url: streamUrl,
      referer,
      hoster: "okhd",
    };
  } catch (err) {
    console.warn(`[PelisForte] OkHD extraction failed for ${embedUrl}:`, err);
    return null;
  }
}

export function getPelisforteServerPriority(serverOrUrl: string): number {
  const lower = serverOrUrl.toLowerCase();
  if (lower.includes("okhd")) return 2;
  if (lower.includes("ok.ru") || lower.includes("okru") || /\bok\b/.test(lower)) return 0;
  if (lower.includes("vidara") || lower.includes("vjobaio")) return 1;
  if (lower.includes("streamwish") || lower.includes("dood")) return 3;
  return 99;
}

export async function extractPelisforteEmbed(
  embedUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<PelisforteExtractedStream | null> {
  const lower = embedUrl.toLowerCase();
  if (lower.includes("ok.ru/")) {
    return extractOkRuM3u8(embedUrl, fetchFn);
  }
  if (lower.includes("vidara.") || lower.includes("vjobaio.")) {
    return extractVidaraM3u8(embedUrl, fetchFn);
  }
  if (lower.includes("okhd.")) {
    return extractOkhdM3u8(embedUrl, fetchFn);
  }
  return null;
}
