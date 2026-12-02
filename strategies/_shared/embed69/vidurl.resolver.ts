import crypto from "crypto";
import type { Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  findHosterExtractor,
  getHosterPriority,
  isDeadCdn,
} from "../extractors/index";
import type {
  Embed69LanguageGroup,
  ParsedVidurlPayload,
  ResolveVidurlOptions,
  VidurlResolverErrorCode,
} from "./types";

const AES_ALGORITHM = "aes-256-cbc";
const AES_IV_LENGTH = 16;
const MANIFEST_HEALTH_TIMEOUT_MS = 4_000;
const MAX_RESOLVED_STREAMS = 2;
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function verifyHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    const headers: Record<string, string> = {
      "User-Agent": DESKTOP_USER_AGENT,
      ...(referer ? { Referer: referer } : {}),
    };
    const res = await fetchFn(m3u8Url, {
      headers,
      signal: AbortSignal.timeout(MANIFEST_HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) return false;

    const body = await res.text();
    if (!body || body.includes("aviso.mp4")) return false;
    return body.includes("#EXTM3U") || body.includes("#EXT-X-");
  } catch {
    return false;
  }
}

export class VidurlResolverError extends Error {
  readonly code: VidurlResolverErrorCode;

  constructor(message: string, code: VidurlResolverErrorCode) {
    super(message);
    this.name = "VidurlResolverError";
    this.code = code;
  }
}

export function decryptAesLink(
  encryptedBase64: string,
  challenge: string,
  salt: string,
): string {
  const rawKey = crypto.createHash("sha256").update(challenge + salt).digest();
  const raw = Buffer.from(encryptedBase64, "base64");
  const iv = raw.subarray(0, AES_IV_LENGTH);
  const ciphertext = raw.subarray(AES_IV_LENGTH);
  const decipher = crypto.createDecipheriv(AES_ALGORITHM, rawKey, iv);
  let decrypted = decipher.update(ciphertext, undefined, "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

export function parseVidurlPayload(
  html: string,
  sourceLabel = "player endpoint",
  logPrefix = "[Embed69]",
): ParsedVidurlPayload {
  const challenge = html.match(/LINK_CHALLENGE\s*=\s*['"]([^'"]+)['"]/)?.[1];
  const salt = html.match(/LINK_SALT\s*=\s*['"]([^'"]+)['"]/)?.[1];

  if (!challenge || !salt) {
    throw new VidurlResolverError(
      `${logPrefix} Missing cryptographic keys in player endpoint: ${sourceLabel}`,
      "MISSING_KEYS",
    );
  }

  const dataMatch = html.match(/dataLink\s*=\s*(\[\s*\{[\s\S]*?\}\s*\]);/);
  if (!dataMatch) {
    throw new VidurlResolverError(
      `${logPrefix} No dataLink array found in ${sourceLabel}`,
      "MISSING_DATALINK",
    );
  }

  let groups: Embed69LanguageGroup[] = [];
  try {
    groups = JSON.parse(dataMatch[1]) as Embed69LanguageGroup[];
  } catch {
    try {
      const parseFn = new Function(`return ${dataMatch[1]}`);
      groups = parseFn() as Embed69LanguageGroup[];
    } catch {
      throw new VidurlResolverError(
        `${logPrefix} Failed to parse dataLink array in ${sourceLabel}`,
        "PARSE_ERROR",
      );
    }
  }

  return { challenge, salt, groups };
}

export function formatM3u8ProxyUrl(rawUrl: string, hosterReferer: string): string {
  const manifestParam = rawUrl.includes(".m3u8") ? "" : "&manifest=true";
  return `/api/video/m3u8?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(
    hosterReferer,
  )}${manifestParam}`;
}

function scoreLanguageGroup(language: string | undefined, preferredLang: string): number {
  const upper = (language ?? "").toUpperCase();
  if (upper.includes(preferredLang)) return 3;
  if (upper.includes("LAT")) return 2;
  return 1;
}

function resolveOriginReferer(decryptedUrl: string, fallbackReferer: string): string {
  try {
    return `${new URL(decryptedUrl).origin}/`;
  } catch {
    return fallbackReferer;
  }
}

interface ResolvedStream {
  m3u8Url: string;
  hosterReferer: string;
}

export async function resolveVidurlStreams(
  html: string,
  options: ResolveVidurlOptions,
): Promise<Url> {
  const logPrefix = options.logPrefix ?? "[Embed69]";
  const sourceLabel = options.sourceLabel ?? "player endpoint";
  const extractors = options.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
  const preferredLang = (options.preferredLanguage ?? "LAT").toUpperCase();

  const { challenge, salt, groups } = parseVidurlPayload(html, sourceLabel, logPrefix);

  const sortedGroups = [...groups].sort(
    (a, b) =>
      scoreLanguageGroup(b.video_language, preferredLang) -
      scoreLanguageGroup(a.video_language, preferredLang),
  );

  const resolvedStreams: ResolvedStream[] = [];

  for (const group of sortedGroups) {
    if (!group?.sortedEmbeds?.length) continue;

    const prioritizedEmbeds = [...group.sortedEmbeds].sort(
      (a, b) =>
        getHosterPriority(a.servername || "", "", extractors) -
        getHosterPriority(b.servername || "", "", extractors),
    );

    for (const embed of prioritizedEmbeds) {
      try {
        const decryptedUrl = decryptAesLink(embed.link, challenge, salt);
        if (!decryptedUrl || isDeadCdn(decryptedUrl)) continue;

        const extractor = findHosterExtractor(
          embed.servername || "",
          decryptedUrl,
          extractors,
        );
        if (!extractor) continue;

        const hosterReferer = resolveOriginReferer(decryptedUrl, options.defaultReferer);
        const m3u8Url = await extractor.extract(decryptedUrl, {
          referer: options.defaultReferer,
          fetchFn: options.fetchFn,
        });

        if (m3u8Url && !isDeadCdn(m3u8Url)) {
          const isHealthy = options.validateStream
            ? await options.validateStream(m3u8Url, hosterReferer)
            : true;
          if (isHealthy) {
            resolvedStreams.push({ m3u8Url, hosterReferer });
            if (resolvedStreams.length >= MAX_RESOLVED_STREAMS) {
              break;
            }
          } else {
            console.warn(
              `${logPrefix} Skipping unhealthy stream from server '${embed.servername}' (${m3u8Url})`,
            );
          }
        } else {
          console.warn(
            `${logPrefix} Could not extract valid stream from server '${embed.servername}' (${decryptedUrl})`,
          );
        }
      } catch (err) {
        console.warn(`${logPrefix} Error extracting from server '${embed.servername}':`, err);
      }
    }

    if (resolvedStreams.length > 0) {
      break;
    }
  }

  if (resolvedStreams.length === 0) {
    throw new VidurlResolverError(
      `${logPrefix} Could not extract any playable HLS stream for ${sourceLabel}`,
      "NO_STREAMS",
    );
  }

  const primary = resolvedStreams[0];
  const secondary = resolvedStreams[1];

  return {
    url: formatM3u8ProxyUrl(primary.m3u8Url, primary.hosterReferer),
    fallbackUrl: secondary
      ? formatM3u8ProxyUrl(secondary.m3u8Url, secondary.hosterReferer)
      : undefined,
    directSegments: false,
    headers: {
      Referer: primary.hosterReferer,
    },
  };
}
