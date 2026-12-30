import { isDeadCdn } from "./dean-edwards";
import { extractIframeSrc } from "./okru.extractor";
import type { HosterExtractOptions, HosterExtractor } from "./types";

export const MEDIAFIRE_REFERER = "https://www.mediafire.com/";
const MEDIAFIRE_TIMEOUT_MS = 8_000;
const MEDIAFIRE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const QUICK_KEY_REGEX = /^[a-z0-9]{10,32}$/i;
const DOWNLOAD_HOST_REGEX = /^download\d*\.mediafire\.com$/i;
const MAIN_HOST_REGEX = /^(?:www\.)?mediafire\.com$/i;

const CHALLENGE_REGEX =
  /cf-challenge|challenge-platform|just a moment|confirm you(?:'|&#0*39;)?re human/i;

export interface MediaFireMetadata {
  quickKey: string;
  fileUrl: string;
  downloadUrl: string;
  fileName: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export function normalizeMediaFireUrl(
  rawInput: string,
): { quickKey: string; fileUrl: string } | null {
  const candidate = extractIframeSrc(rawInput);
  if (!candidate) return null;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  // Temporary direct download links: https://download947.mediafire.com/<token>/<quickKey>/<filename>
  if (DOWNLOAD_HOST_REGEX.test(hostname)) {
    if (segments.length >= 2 && QUICK_KEY_REGEX.test(segments[1])) {
      const quickKey = segments[1];
      return {
        quickKey,
        fileUrl: `https://www.mediafire.com/file/${quickKey}`,
      };
    }
    return null;
  }

  if (!MAIN_HOST_REGEX.test(hostname)) {
    return null;
  }

  // Standard links: /file/<quickKey>/..., /file_premium/<quickKey>/..., /download/<quickKey>, /view/<quickKey>
  if (
    segments.length >= 2 &&
    /^(?:file|file_premium|download|view)$/i.test(segments[0]) &&
    QUICK_KEY_REGEX.test(segments[1])
  ) {
    const quickKey = segments[1];
    return {
      quickKey,
      fileUrl: `https://www.mediafire.com/file/${quickKey}`,
    };
  }

  // Short query link: https://www.mediafire.com/?<quickKey>
  if (segments.length === 0 && parsed.search.length > 1) {
    const rawQueryKey = parsed.search.slice(1).split("&")[0]?.split("=")[0] ?? "";
    if (QUICK_KEY_REGEX.test(rawQueryKey)) {
      return {
        quickKey: rawQueryKey,
        fileUrl: `https://www.mediafire.com/file/${rawQueryKey}`,
      };
    }
  }

  return null;
}

function isValidMediaFireDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    return DOWNLOAD_HOST_REGEX.test(parsed.hostname) && !isDeadCdn(rawUrl);
  } catch {
    return false;
  }
}

export function parseMediaFireMetadataFromHtml(
  html: string,
  quickKey = "",
  fileUrl = "",
): MediaFireMetadata | null {
  if (!html || CHALLENGE_REGEX.test(html)) return null;

  let downloadUrl = "";

  const directHrefMatch = html.match(
    /href=["'](https?:\/\/download\d*\.mediafire\.com\/[^"']+)["']/i,
  );
  if (directHrefMatch?.[1]) {
    const decoded = decodeHtmlEntities(directHrefMatch[1]).trim();
    if (isValidMediaFireDownloadUrl(decoded)) {
      downloadUrl = decoded;
    }
  }

  if (!downloadUrl) {
    const scrambledMatch = html.match(/data-scrambled-url=["']([^"']+)["']/i);
    if (scrambledMatch?.[1]) {
      try {
        const decoded = Buffer.from(scrambledMatch[1].trim(), "base64")
          .toString("utf8")
          .trim();
        if (isValidMediaFireDownloadUrl(decoded)) {
          downloadUrl = decoded;
        }
      } catch {
        // Ignore malformed base64
      }
    }
  }

  if (!downloadUrl) return null;

  const fileNameMatch =
    html.match(/<div\s+class=["'][^"']*filename[^"']*["'][^>]*>([^<]+)<\/div>/i) ??
    html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i);
  const fileName = fileNameMatch?.[1]
    ? decodeHtmlEntities(fileNameMatch[1]).trim()
    : "";

  return {
    quickKey,
    fileUrl,
    downloadUrl,
    fileName,
  };
}

export async function fetchMediaFireMetadata(
  rawUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<MediaFireMetadata | null> {
  const normalized = normalizeMediaFireUrl(rawUrl);
  if (!normalized) return null;

  try {
    const res = await fetchFn(normalized.fileUrl, {
      headers: {
        "User-Agent": MEDIAFIRE_USER_AGENT,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
        "Accept-Language": "es-419,es;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(MEDIAFIRE_TIMEOUT_MS),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return null;
    }
    const html = await res.text();
    return parseMediaFireMetadataFromHtml(
      html,
      normalized.quickKey,
      normalized.fileUrl,
    );
  } catch (err) {
    console.warn(`[MediaFireExtractor] Failed for ${normalized.fileUrl}:`, err);
    return null;
  }
}

export class MediaFireExtractor implements HosterExtractor {
  readonly name = "mediafire";
  readonly priority = 16;
  readonly mediaType = "mp4" as const;

  canHandle(serverName: string, embedUrl = ""): boolean {
    if (serverName.toLowerCase().includes("mediafire")) {
      return true;
    }
    return normalizeMediaFireUrl(embedUrl) !== null;
  }

  async extract(
    embedUrl: string,
    options?: HosterExtractOptions,
  ): Promise<string | null> {
    const meta = await fetchMediaFireMetadata(
      embedUrl,
      options?.fetchFn ?? fetch,
    );
    return meta?.downloadUrl ?? null;
  }
}
