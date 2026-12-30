import {
  isThirdPartyPublicCdn,
  normalizeDisguisedSegment,
} from "@/utils/m3u8-segment";

const MANIFEST_HEALTH_TIMEOUT_MS = 3_500;
const SEGMENT_SAMPLE_TIMEOUT_MS = 2_500;
const SEGMENT_SAMPLE_MAX_BYTES = 4_096;
const MIN_VALID_SEGMENT_BYTES = 188;
// Match BROWSER_UA in utils/browser.ts so health checks match /api/video/m3u8 on UA-bound CDNs
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export type StreamHealthStatus = "healthy" | "transient_failure" | "dead";

export interface StreamHealthResult {
  status: StreamHealthStatus;
  effectiveReferer?: string;
  reason?: string;
}

export interface StreamHealthCheckOptions {
  timeoutMs?: number;
  retryDelayMs?: number;
  allowRefererFallback?: boolean;
  verifySegments?: boolean;
  segmentTimeoutMs?: number;
}

export type StreamHealthChecker = (
  m3u8Url: string,
  referer: string,
) => Promise<boolean>;

export type DetailedStreamHealthChecker = (
  m3u8Url: string,
  referer: string,
) => Promise<StreamHealthResult>;

const ENCRYPTED_HLS_KEY_PATTERN = /^#EXT-X-KEY:(?!.*METHOD=NONE)/im;
const BYTERANGE_TAG_PREFIX = "#EXT-X-BYTERANGE:";

interface SampleSegmentTarget {
  uri: string;
  rangeStart?: number;
  rangeLength?: number;
}

function resolveStreamOrigin(m3u8Url: string): string | undefined {
  try {
    return `${new URL(m3u8Url).origin}/`;
  } catch {
    return undefined;
  }
}

function buildRefererFallbacks(m3u8Url: string, primaryReferer: string): string[] {
  const streamOrigin = resolveStreamOrigin(m3u8Url);
  if (streamOrigin && streamOrigin !== primaryReferer) {
    return [streamOrigin];
  }
  return [];
}

function isTransientHttpStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function resolveHighestBandwidthVariantUrl(
  masterBody: string,
  masterUrl: string,
): string | null {
  const lines = masterBody.split(/\r?\n/);
  let bestUrl: string | null = null;
  let bestBandwidth = -1;
  let pendingBandwidth: number | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const bwMatch = line.match(/(?:^|[,:])BANDWIDTH=(\d+)/i);
      pendingBandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : 0;
      continue;
    }

    if (pendingBandwidth !== null && !line.startsWith("#")) {
      try {
        const resolved = new URL(line, masterUrl).href;
        if (pendingBandwidth > bestBandwidth) {
          bestBandwidth = pendingBandwidth;
          bestUrl = resolved;
        }
      } catch {
        // Ignore malformed variant URI
      }
      pendingBandwidth = null;
    }
  }

  return bestUrl;
}

function pickSampleSegments(
  mediaPlaylistBody: string,
  mediaPlaylistUrl: string,
): SampleSegmentTarget[] {
  const targets: SampleSegmentTarget[] = [];
  let pendingRangeStart: number | undefined;
  let pendingRangeLength: number | undefined;
  let nextImplicitRangeStart = 0;

  for (const rawLine of mediaPlaylistBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.toUpperCase().startsWith(BYTERANGE_TAG_PREFIX)) {
      const spec = line.slice(BYTERANGE_TAG_PREFIX.length).trim();
      const [lenPart, offsetPart] = spec.split("@");
      const parsedLen = Number.parseInt(lenPart ?? "", 10);
      if (Number.isInteger(parsedLen) && parsedLen > 0) {
        const parsedOffset =
          offsetPart !== undefined ? Number.parseInt(offsetPart, 10) : nextImplicitRangeStart;
        const validStart = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
        pendingRangeStart = validStart;
        pendingRangeLength = parsedLen;
        nextImplicitRangeStart = validStart + parsedLen;
      }
      continue;
    }

    if (line.startsWith("#")) continue;

    try {
      targets.push({
        uri: new URL(line, mediaPlaylistUrl).href,
        ...(pendingRangeStart !== undefined ? { rangeStart: pendingRangeStart } : {}),
        ...(pendingRangeLength !== undefined ? { rangeLength: pendingRangeLength } : {}),
      });
    } catch {
      // Ignore malformed segment URI
    }
    pendingRangeStart = undefined;
    pendingRangeLength = undefined;
  }

  if (targets.length === 0) return [];
  const firstIdx = 0;
  const midIdx = Math.floor(targets.length / 2);
  if (midIdx === firstIdx) {
    return [targets[firstIdx]];
  }
  const first = targets[firstIdx];
  const mid = targets[midIdx];
  const isDuplicate =
    first.uri === mid.uri &&
    first.rangeStart === mid.rangeStart &&
    first.rangeLength === mid.rangeLength;
  return isDuplicate ? [first] : [first, mid];
}

export function pickSampleSegmentUris(
  mediaPlaylistBody: string,
  mediaPlaylistUrl: string,
): string[] {
  return pickSampleSegments(mediaPlaylistBody, mediaPlaylistUrl).map((t) => t.uri);
}

async function readLeadingBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.byteLength > maxBytes ? buf.subarray(0, maxBytes) : buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const remaining = maxBytes - total;
        const slice =
          value.byteLength > remaining ? value.subarray(0, remaining) : value;
        chunks.push(slice);
        total += slice.byteLength;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function resolveRefererOrigin(referer: string | undefined): string | undefined {
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
}

async function probeSampleSegment(
  target: SampleSegmentTarget,
  referer: string | undefined,
  isEncrypted: boolean,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<StreamHealthResult> {
  const segmentUrl = target.uri;
  const effectiveReferer =
    referer && !isThirdPartyPublicCdn(segmentUrl) ? referer : undefined;
  const effectiveOrigin = resolveRefererOrigin(effectiveReferer);
  const rangeStart = target.rangeStart ?? 0;
  const sampleByteSpan =
    target.rangeLength !== undefined
      ? Math.min(target.rangeLength, SEGMENT_SAMPLE_MAX_BYTES)
      : SEGMENT_SAMPLE_MAX_BYTES;
  const rangeEndInclusive = rangeStart + Math.max(1, sampleByteSpan) - 1;

  const sendRequest = async (useRange: boolean): Promise<Response> => {
    const headers: Record<string, string> = {
      "User-Agent": DESKTOP_USER_AGENT,
      "Accept-Encoding": "identity",
      ...(effectiveReferer ? { Referer: effectiveReferer } : {}),
      ...(effectiveOrigin ? { Origin: effectiveOrigin } : {}),
      ...(useRange ? { Range: `bytes=${rangeStart}-${rangeEndInclusive}` } : {}),
    };
    return await fetchFn(segmentUrl, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  try {
    let res = await sendRequest(true);
    if (res.status === 416 || res.status === 400) {
      await res.body?.cancel().catch(() => undefined);
      res = await sendRequest(false);
    }

    if (!res.ok && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      if (isTransientHttpStatus(res.status)) {
        return { status: "transient_failure", reason: `segment-http-${res.status}` };
      }
      return { status: "dead", reason: `segment-http-${res.status}` };
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("text/html") || contentType.includes("application/json")) {
      await res.body?.cancel().catch(() => undefined);
      return { status: "dead", reason: "non-media-segment" };
    }

    const bytes = await readLeadingBytes(res, SEGMENT_SAMPLE_MAX_BYTES);
    if (bytes.byteLength === 0) {
      return { status: "dead", reason: "empty-segment" };
    }

    // Encrypted HLS segments (AES-128) contain ciphertext rather than 0x47 MPEG-TS sync bytes
    if (isEncrypted) {
      if (bytes.byteLength < MIN_VALID_SEGMENT_BYTES) {
        return {
          status: "dead",
          reason: contentType.startsWith("image/")
            ? "hollow-disguised-segment"
            : "truncated-encrypted-segment",
        };
      }
      return { status: "healthy" };
    }

    const normalized = normalizeDisguisedSegment(bytes);
    if (normalized === null) {
      return { status: "dead", reason: "hollow-disguised-segment" };
    }

    if (normalized.byteLength < MIN_VALID_SEGMENT_BYTES) {
      return { status: "dead", reason: "truncated-segment" };
    }

    return { status: "healthy" };
  } catch (err) {
    const reason = err instanceof Error ? err.name || "segment-network-error" : "segment-network-error";
    return { status: "transient_failure", reason };
  }
}

async function verifyManifestMediaSegments(
  manifestBody: string,
  manifestUrl: string,
  referer: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<StreamHealthResult> {
  let mediaBody = manifestBody;
  let mediaUrl = manifestUrl;

  if (manifestBody.includes("#EXT-X-STREAM-INF")) {
    const variantUrl = resolveHighestBandwidthVariantUrl(manifestBody, manifestUrl);
    if (!variantUrl) {
      return { status: "healthy" };
    }

    try {
      const variantOrigin = resolveRefererOrigin(referer);
      const variantRes = await fetchFn(variantUrl, {
        headers: {
          "User-Agent": DESKTOP_USER_AGENT,
          ...(referer ? { Referer: referer } : {}),
          ...(variantOrigin ? { Origin: variantOrigin } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!variantRes.ok) {
        await variantRes.body?.cancel().catch(() => undefined);
        if (isTransientHttpStatus(variantRes.status)) {
          return { status: "transient_failure", reason: `variant-http-${variantRes.status}` };
        }
        return { status: "dead", reason: `variant-http-${variantRes.status}` };
      }
      const variantText = await variantRes.text();
      if (!variantText || variantText.includes("aviso.mp4")) {
        return { status: "dead", reason: "variant-aviso-or-empty" };
      }
      if (!variantText.includes("#EXTM3U") && !variantText.includes("#EXT-X-")) {
        return { status: "dead", reason: "variant-non-hls" };
      }
      // Guard against recursive/mock master responses that return #EXT-X-STREAM-INF again
      if (variantText.includes("#EXT-X-STREAM-INF")) {
        return { status: "healthy" };
      }
      mediaBody = variantText;
      mediaUrl =
        variantRes.url && /^https?:\/\//i.test(variantRes.url)
          ? variantRes.url
          : variantUrl;
    } catch (err) {
      const reason = err instanceof Error ? err.name || "variant-network-error" : "variant-network-error";
      return { status: "transient_failure", reason };
    }
  }

  const sampleTargets = pickSampleSegments(mediaBody, mediaUrl);
  if (sampleTargets.length === 0) {
    return { status: "healthy" };
  }

  const isEncrypted = ENCRYPTED_HLS_KEY_PATTERN.test(mediaBody);
  const outcomes = await Promise.all(
    sampleTargets.map((target) =>
      probeSampleSegment(target, referer, isEncrypted, fetchFn, timeoutMs),
    ),
  );

  const dead = outcomes.find((o) => o.status === "dead");
  if (dead) return dead;

  const transient = outcomes.find((o) => o.status === "transient_failure");
  if (transient) return transient;

  return { status: "healthy" };
}

async function probeManifestOnce(
  m3u8Url: string,
  referer: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number,
  verifySegments: boolean,
  segmentTimeoutMs: number,
): Promise<StreamHealthResult & { httpStatus?: number }> {
  try {
    const manifestOrigin = resolveRefererOrigin(referer);
    const headers: Record<string, string> = {
      "User-Agent": DESKTOP_USER_AGENT,
      ...(referer ? { Referer: referer } : {}),
      ...(manifestOrigin ? { Origin: manifestOrigin } : {}),
    };
    const res = await fetchFn(m3u8Url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const body = await res.text();
      if (!body || body.includes("aviso.mp4")) {
        return { status: "dead", reason: "aviso-or-empty", httpStatus: res.status };
      }
      if (body.includes("#EXTM3U") || body.includes("#EXT-X-")) {
        const resolvedManifestUrl =
          res.url && /^https?:\/\//i.test(res.url) ? res.url : m3u8Url;
        if (verifySegments) {
          const segmentCheck = await verifyManifestMediaSegments(
            body,
            resolvedManifestUrl,
            referer,
            fetchFn,
            segmentTimeoutMs,
          );
          if (segmentCheck.status !== "healthy") {
            return {
              status: segmentCheck.status,
              reason: segmentCheck.reason,
              httpStatus: res.status,
            };
          }
        }
        return {
          status: "healthy",
          effectiveReferer: referer ?? "",
          httpStatus: res.status,
        };
      }
      return { status: "dead", reason: "non-hls-body", httpStatus: res.status };
    }

    if (isTransientHttpStatus(res.status)) {
      return {
        status: "transient_failure",
        reason: `http-${res.status}`,
        httpStatus: res.status,
      };
    }

    return {
      status: "dead",
      reason: `http-${res.status}`,
      httpStatus: res.status,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.name || "network-error" : "network-error";
    return { status: "transient_failure", reason };
  }
}

export async function checkHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
  options: StreamHealthCheckOptions = {},
): Promise<StreamHealthResult> {
  const timeoutMs = options.timeoutMs ?? MANIFEST_HEALTH_TIMEOUT_MS;
  const allowRefererFallback = options.allowRefererFallback ?? true;
  const verifySegments = options.verifySegments ?? true;
  const segmentTimeoutMs = options.segmentTimeoutMs ?? SEGMENT_SAMPLE_TIMEOUT_MS;
  const primaryReferer = referer || undefined;

  const result = await probeManifestOnce(
    m3u8Url,
    primaryReferer,
    fetchFn,
    timeoutMs,
    verifySegments,
    segmentTimeoutMs,
  );
  if (result.status === "healthy") {
    return { status: "healthy", effectiveReferer: result.effectiveReferer };
  }

  const shouldTryRefererFallback =
    allowRefererFallback &&
    (result.httpStatus === 403 ||
      result.reason === "variant-http-403" ||
      result.reason === "segment-http-403");

  if (shouldTryRefererFallback) {
    let sawTransient = false;
    let lastTransientReason: string | undefined;
    let lastDeadReason: string | undefined;
    for (const fallbackReferer of buildRefererFallbacks(m3u8Url, referer)) {
      const alt = await probeManifestOnce(
        m3u8Url,
        fallbackReferer,
        fetchFn,
        timeoutMs,
        verifySegments,
        segmentTimeoutMs,
      );
      if (alt.status === "healthy") {
        return { status: "healthy", effectiveReferer: alt.effectiveReferer };
      }
      if (alt.status === "transient_failure") {
        sawTransient = true;
        lastTransientReason = alt.reason;
      } else if (alt.reason) {
        lastDeadReason = alt.reason;
      }
    }
    if (sawTransient) {
      return { status: "transient_failure", reason: lastTransientReason };
    }
    return { status: "dead", reason: lastDeadReason ?? result.reason ?? "http-403" };
  }

  return { status: result.status, reason: result.reason };
}

export async function verifyHlsManifestHealth(
  m3u8Url: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const result = await checkHlsManifestHealth(m3u8Url, referer, fetchFn, {
    allowRefererFallback: false,
  });
  return result.status === "healthy";
}

const DIRECT_VIDEO_PROBE_BYTES = 64;
const DIRECT_VIDEO_HEALTH_TIMEOUT_MS = 5_000;

function looksLikeVideoMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  // MP4 / MOV / M4V: "ftyp" at offset 4
  if (
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    return true;
  }
  // Matroska / WebM EBML header: 1A 45 DF A3
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return true;
  }
  // FLV: "FLV"
  if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) {
    return true;
  }
  // Ogg / OGV: "OggS"
  if (
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  ) {
    return true;
  }
  // AVI: "RIFF....AVI "
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x41 &&
    bytes[9] === 0x56 &&
    bytes[10] === 0x49
  ) {
    return true;
  }
  // MPEG-TS sync byte
  if (bytes[0] === 0x47) {
    return true;
  }
  return false;
}

export async function checkDirectVideoHealth(
  videoUrl: string,
  referer: string,
  fetchFn: typeof fetch = fetch,
  options: { timeoutMs?: number } = {},
): Promise<StreamHealthResult> {
  const timeoutMs = options.timeoutMs ?? DIRECT_VIDEO_HEALTH_TIMEOUT_MS;
  try {
    const res = await fetchFn(videoUrl, {
      headers: {
        "User-Agent": DESKTOP_USER_AGENT,
        ...(referer ? { Referer: referer } : {}),
        Range: `bytes=0-${DIRECT_VIDEO_PROBE_BYTES - 1}`,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      if (isTransientHttpStatus(res.status)) {
        return { status: "transient_failure", reason: `video-http-${res.status}` };
      }
      return { status: "dead", reason: `video-http-${res.status}` };
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    const isExplicitVideo = contentType.startsWith("video/");
    const isOctetOrEmpty =
      contentType.includes("application/octet-stream") || contentType === "";
    if (!isExplicitVideo && !isOctetOrEmpty) {
      await res.body?.cancel().catch(() => undefined);
      return { status: "dead", reason: "non-video-content-type" };
    }

    const bytes = await readLeadingBytes(res, DIRECT_VIDEO_PROBE_BYTES);
    if (bytes.byteLength === 0) {
      return { status: "dead", reason: "empty-video" };
    }

    if (!isExplicitVideo && !looksLikeVideoMagicBytes(bytes)) {
      return { status: "dead", reason: "non-video-magic-bytes" };
    }

    return { status: "healthy", effectiveReferer: referer };
  } catch (err) {
    const reason = err instanceof Error ? err.name || "video-network-error" : "video-network-error";
    return { status: "transient_failure", reason };
  }
}

export function formatM3u8ProxyUrl(
  rawUrl: string,
  hosterReferer: string,
  directSegments = false,
): string {
  const manifestParam = rawUrl.includes(".m3u8") ? "" : "&manifest=true";
  const directParam = directSegments ? "&directSegments=true" : "";
  return `/api/video/m3u8?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(
    hosterReferer,
  )}${manifestParam}${directParam}`;
}

export function formatDirectVideoProxyUrl(
  rawUrl: string,
  hosterReferer: string,
): string {
  return `/api/video?url=${encodeURIComponent(rawUrl)}&referer=${encodeURIComponent(
    hosterReferer,
  )}`;
}
