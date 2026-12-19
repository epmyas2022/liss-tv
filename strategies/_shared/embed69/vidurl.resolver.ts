import crypto from "crypto";
import type { Url } from "@/types/movie";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  DEGRADED_STREAM_HOSTS,
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  extractHosterCandidateUrls,
  findHosterExtractor,
  formatDirectVideoProxyUrl,
  formatM3u8ProxyUrl,
  getHosterPriority,
  isDeadCdn,
  isDegradedStreamHost,
  orderResolvedStreamsByReliability,
  verifyHlsManifestHealth,
  type DetailedStreamHealthChecker,
  type HosterMediaType,
} from "../extractors/index";
import type {
  Embed69LanguageGroup,
  ParsedVidurlPayload,
  ResolveVidurlOptions,
  VidurlResolverErrorCode,
} from "./types";

export {
  DEGRADED_STREAM_HOSTS,
  formatM3u8ProxyUrl,
  isDegradedStreamHost,
  orderResolvedStreamsByReliability,
  verifyHlsManifestHealth,
};

const AES_ALGORITHM = "aes-256-cbc";
const AES_IV_LENGTH = 16;
const MAX_RESOLVED_STREAMS = 2;
const DEFAULT_MAX_RESOLUTION_DURATION_MS = 18_000;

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
  mediaType: HosterMediaType;
}

function formatResolvedProxyUrl(stream: ResolvedStream): string {
  if (stream.mediaType === "mp4") {
    return formatDirectVideoProxyUrl(stream.m3u8Url, stream.hosterReferer);
  }
  return formatM3u8ProxyUrl(stream.m3u8Url, stream.hosterReferer);
}

function resolveHealthChecker(options: ResolveVidurlOptions): DetailedStreamHealthChecker {
  if (options.checkStreamHealth) {
    return options.checkStreamHealth;
  }
  if (options.validateStream === verifyHlsManifestHealth) {
    return (m3u8Url, referer) =>
      checkHlsManifestHealth(m3u8Url, referer, options.fetchFn);
  }
  if (options.validateStream) {
    const legacyValidator = options.validateStream;
    return async (m3u8Url, referer) => {
      const ok = await legacyValidator(m3u8Url, referer);
      return ok
        ? { status: "healthy", effectiveReferer: referer }
        : { status: "dead", reason: "custom-validator" };
    };
  }
  return async (_m3u8Url, referer) => ({
    status: "healthy",
    effectiveReferer: referer,
  });
}

export async function resolveVidurlStreams(
  html: string,
  options: ResolveVidurlOptions,
): Promise<Url> {
  const logPrefix = options.logPrefix ?? "[Embed69]";
  const sourceLabel = options.sourceLabel ?? "player endpoint";
  const extractors = options.extractors ?? DEFAULT_HOSTER_EXTRACTORS;
  const preferredLang = (options.preferredLanguage ?? "LAT").toUpperCase();
  const healthChecker = resolveHealthChecker(options);
  const deadline = Date.now() + (options.maxDurationMs ?? DEFAULT_MAX_RESOLUTION_DURATION_MS);

  const { challenge, salt, groups } = parseVidurlPayload(html, sourceLabel, logPrefix);

  const sortedGroups = [...groups].sort(
    (a, b) =>
      scoreLanguageGroup(b.video_language, preferredLang) -
      scoreLanguageGroup(a.video_language, preferredLang),
  );

  const resolvedStreams: ResolvedStream[] = [];
  let unverifiedFallback: ResolvedStream | null = null;
  const diagnostics: string[] = [];
  let budgetExceeded = false;

  for (const group of sortedGroups) {
    if (budgetExceeded || !group?.sortedEmbeds?.length) continue;

    const prioritizedEmbeds = [...group.sortedEmbeds].sort(
      (a, b) =>
        getHosterPriority(a.servername || "", "", extractors) -
        getHosterPriority(b.servername || "", "", extractors),
    );

    for (const embed of prioritizedEmbeds) {
      if (Date.now() >= deadline) {
        budgetExceeded = true;
        diagnostics.push("budget-exceeded");
        break;
      }
      const serverLabel = embed.servername || "unknown";
      try {
        const decryptedUrl = decryptAesLink(embed.link, challenge, salt);
        if (!decryptedUrl || isDeadCdn(decryptedUrl)) {
          diagnostics.push(`${serverLabel}:dead-cdn`);
          continue;
        }

        const extractor = findHosterExtractor(
          embed.servername || "",
          decryptedUrl,
          extractors,
        );
        if (!extractor) {
          diagnostics.push(`${serverLabel}:no-extractor`);
          continue;
        }

        const hosterReferer = resolveOriginReferer(decryptedUrl, options.defaultReferer);
        const candidateUrls = await extractHosterCandidateUrls(extractor, decryptedUrl, {
          referer: options.defaultReferer,
          fetchFn: options.fetchFn,
        });

        if (candidateUrls.length === 0) {
          diagnostics.push(`${serverLabel}:extract-null`);
          console.warn(
            `${logPrefix} Could not extract valid stream from server '${embed.servername}' (${decryptedUrl})`,
          );
          continue;
        }

        const mediaType: HosterMediaType = extractor.mediaType ?? "hls";
        let foundHealthyForServer = false;
        for (let candidateIdx = 0; candidateIdx < candidateUrls.length; candidateIdx++) {
          if (candidateIdx > 0 && Date.now() >= deadline) {
            budgetExceeded = true;
            diagnostics.push("budget-exceeded");
            break;
          }
          const m3u8Url = candidateUrls[candidateIdx];

          const health =
            mediaType === "mp4" && !options.checkStreamHealth && !options.validateStream
              ? await checkDirectVideoHealth(m3u8Url, hosterReferer, options.fetchFn)
              : mediaType === "mp4" && options.validateStream === verifyHlsManifestHealth
                ? await checkDirectVideoHealth(m3u8Url, hosterReferer, options.fetchFn)
                : await healthChecker(m3u8Url, hosterReferer);
          if (health.status === "healthy") {
            const effectiveReferer = health.effectiveReferer ?? hosterReferer;
            diagnostics.push(`${serverLabel}:healthy`);
            resolvedStreams.push({ m3u8Url, hosterReferer: effectiveReferer, mediaType });
            foundHealthyForServer = true;
            break;
          }

          if (health.status === "transient_failure") {
            diagnostics.push(
              `${serverLabel}:transient(${health.reason ?? "unknown"})`,
            );
            if (
              !unverifiedFallback ||
              (isDegradedStreamHost(unverifiedFallback.m3u8Url) &&
                !isDegradedStreamHost(m3u8Url))
            ) {
              unverifiedFallback = { m3u8Url, hosterReferer, mediaType };
            }
            console.warn(
              `${logPrefix} Transient health failure for server '${serverLabel}' (${health.reason ?? "unknown"})`,
            );
          } else {
            diagnostics.push(`${serverLabel}:dead(${health.reason ?? "unknown"})`);
            console.warn(
              `${logPrefix} Skipping unhealthy stream from server '${embed.servername}' (${m3u8Url})`,
            );
          }
        }

        if (foundHealthyForServer) {
          const hasReliableStream = resolvedStreams.some(
            (stream) => !isDegradedStreamHost(stream.m3u8Url),
          );
          if (resolvedStreams.length >= MAX_RESOLVED_STREAMS && hasReliableStream) {
            break;
          }
        }
      } catch (err) {
        diagnostics.push(`${serverLabel}:error`);
        console.warn(`${logPrefix} Error extracting from server '${embed.servername}':`, err);
      }
    }

    if (resolvedStreams.length > 0) {
      break;
    }
  }

  if (resolvedStreams.length === 0 && unverifiedFallback) {
    console.warn(
      `${logPrefix} Using unverified transient fallback stream for ${sourceLabel} (${diagnostics.join(", ")})`,
    );
    resolvedStreams.push(unverifiedFallback);
  }

  if (resolvedStreams.length === 0) {
    console.warn(
      `${logPrefix} Resolution summary for ${sourceLabel}: ${diagnostics.join(", ") || "no-embeds"}`,
    );
    throw new VidurlResolverError(
      `${logPrefix} Could not extract any playable HLS stream for ${sourceLabel}`,
      "NO_STREAMS",
    );
  }

  const orderedStreams = orderResolvedStreamsByReliability(resolvedStreams);
  const primary = orderedStreams[0];
  const secondary = orderedStreams[1];

  return {
    url: formatResolvedProxyUrl(primary),
    fallbackUrl: secondary ? formatResolvedProxyUrl(secondary) : undefined,
    directSegments: false,
    headers: {
      Referer: primary.hosterReferer,
    },
  };
}
