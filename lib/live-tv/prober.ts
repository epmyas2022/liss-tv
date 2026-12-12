import { Agent } from "undici";
import {
  inspectMpegTsCodecs,
  isInterlacedH264Sample,
  isMpegTsBytes,
} from "@/lib/live-tv/mpegts";
import type {
  ChannelProbeResult,
  ChannelProbeStatus,
  LiveStreamFormat,
  LiveStreamHeaders,
  RawM3uEntry,
} from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";
import { resolveUrl } from "@/utils/m3u8";

const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_CONCURRENCY = 12;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MPEG_TS_PEEK_BYTES = 564;

const probeAgent = new Agent({
  keepAliveTimeout: 10_000,
  connections: 64,
  connect: {
    rejectUnauthorized: false,
  },
});

export interface ProbeOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxLatencyMs?: number;
  minThroughputKbps?: number;
  verifySegment?: boolean;
  hlsOnly?: boolean;
}

export interface BatchProbeOptions extends ProbeOptions {
  concurrency?: number;
  onProgress?: (
    completed: number,
    total: number,
    result: ChannelProbeResult,
  ) => void;
}

function buildRequestHeaders(headers: LiveStreamHeaders): Record<string, string> {
  const result: Record<string, string> = {
    "user-agent": headers.userAgent || BROWSER_UA,
    accept: "application/vnd.apple.mpegurl, application/x-mpegurl, video/mp2t, */*",
  };
  if (headers.referer) {
    result.referer = headers.referer;
  }
  if (headers.origin) {
    result.origin = headers.origin;
  }
  return result;
}

function classifyError(error: unknown): { status: ChannelProbeStatus; reason: string } {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return { status: "timeout", reason: error.message || "Request timed out" };
    }
    return { status: "network_error", reason: error.message };
  }
  return { status: "network_error", reason: String(error) };
}

function isBinaryContentType(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    lower.includes("video/") ||
    lower.includes("audio/") ||
    lower.includes("application/octet-stream")
  );
}

function isValidHlsManifest(body: string): boolean {
  if (!body || body.includes("aviso.mp4")) {
    return false;
  }
  return body.includes("#EXTM3U") || body.includes("#EXT-X-");
}

function isMasterPlaylist(body: string): boolean {
  return body.includes("#EXT-X-STREAM-INF");
}

function isMediaPlaylist(body: string): boolean {
  return body.includes("#EXTINF") || body.includes("#EXT-X-TARGETDURATION");
}

export interface HlsMasterVariant {
  url: string;
  resolutionHeight?: number;
  bandwidth?: number;
}

const STREAM_INF_RESOLUTION_PATTERN = /RESOLUTION=\s*\d+\s*x\s*(\d+)/i;
const STREAM_INF_BANDWIDTH_PATTERN = /(?:^|,)BANDWIDTH=\s*(\d+)/i;
const MAX_MASTER_VARIANT_ATTEMPTS = 3;

export function parseMasterVariants(body: string, baseUrl: string): HlsMasterVariant[] {
  const lines = body.split(/\r?\n/);
  const variants: HlsMasterVariant[] = [];
  let pendingAttrs: { resolutionHeight?: number; bandwidth?: number } | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("#EXT-X-STREAM-INF:")) {
      const attrs = trimmed.slice("#EXT-X-STREAM-INF:".length);
      const resMatch = attrs.match(STREAM_INF_RESOLUTION_PATTERN);
      const bwMatch = attrs.match(STREAM_INF_BANDWIDTH_PATTERN);
      const parsedHeight = resMatch ? Number.parseInt(resMatch[1], 10) : undefined;
      const parsedBandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : undefined;
      pendingAttrs = {
        resolutionHeight:
          parsedHeight !== undefined && Number.isFinite(parsedHeight) && parsedHeight > 0
            ? parsedHeight
            : undefined,
        bandwidth:
          parsedBandwidth !== undefined && Number.isFinite(parsedBandwidth) && parsedBandwidth > 0
            ? parsedBandwidth
            : undefined,
      };
      continue;
    }

    if (trimmed.startsWith("#")) continue;

    let resolved: string;
    try {
      resolved = resolveUrl(trimmed, baseUrl);
    } catch {
      pendingAttrs = null;
      continue;
    }

    variants.push({
      url: resolved,
      resolutionHeight: pendingAttrs?.resolutionHeight,
      bandwidth: pendingAttrs?.bandwidth,
    });
    pendingAttrs = null;
  }

  variants.sort((a, b) => {
    const heightDiff = (b.resolutionHeight ?? -1) - (a.resolutionHeight ?? -1);
    if (heightDiff !== 0) return heightDiff;
    return (b.bandwidth ?? -1) - (a.bandwidth ?? -1);
  });

  return variants;
}

function extractFirstUri(body: string, baseUrl: string): string | null {
  const lines = body.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    try {
      return resolveUrl(trimmed, baseUrl);
    } catch {
      return null;
    }
  }
  return null;
}

function probeFetch(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const options =
    fetchFn === fetch
      ? ({ ...init, dispatcher: probeAgent } as RequestInit & { dispatcher?: Agent })
      : init;
  return fetchFn(url, options);
}

async function inspectInitialResponse(
  res: Response,
): Promise<
  | { kind: "hls"; body: string }
  | { kind: "mpegts" }
  | { kind: "unknown" }
> {
  const contentType = res.headers.get("content-type") ?? "";
  const binaryHint = isBinaryContentType(contentType);

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (isMpegTsBytes(buf)) return { kind: "mpegts" };
    const text = new TextDecoder().decode(buf);
    return isValidHlsManifest(text) ? { kind: "hls", body: text } : { kind: "unknown" };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    // Read initial bytes to classify HLS vs MPEG-TS without buffering infinite streams
    while (totalBytes < (binaryHint ? MPEG_TS_PEEK_BYTES : MAX_MANIFEST_BYTES)) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      chunks.push(value);
      totalBytes += value.byteLength;

      if (chunks.length === 1 || binaryHint) {
        const merged = concatChunks(chunks, totalBytes);
        if (isMpegTsBytes(merged)) {
          return { kind: "mpegts" };
        }
        if (binaryHint && totalBytes >= MPEG_TS_PEEK_BYTES) {
          return { kind: "unknown" };
        }
      }

      if (!binaryHint && totalBytes >= 1024) {
        const sampleText = new TextDecoder().decode(concatChunks(chunks, totalBytes));
        if (!isValidHlsManifest(sampleText)) {
          return { kind: "unknown" };
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  const allBytes = concatChunks(chunks, totalBytes);
  if (isMpegTsBytes(allBytes)) {
    return { kind: "mpegts" };
  }
  const text = new TextDecoder().decode(allBytes);
  if (isValidHlsManifest(text)) {
    return { kind: "hls", body: text };
  }
  return { kind: "unknown" };
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const SEGMENT_HTML_CONTENT_TYPE_PATTERN = /\b(text\/html|application\/xhtml\+xml)\b/i;
const SEGMENT_HTML_BODY_PATTERN = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<\?xml\b)/i;
const SEGMENT_PEEK_BYTES = 16 * 1024;
const MAX_SEGMENT_SAMPLE_BYTES = 1024 * 1024;
const MIN_THROUGHPUT_SAMPLE_BYTES = 64 * 1024;
const SEGMENT_RANGE_HEADER = "bytes=0-524287";
const AAC_STREAM_TYPES = new Set<number>([0x0f, 0x11]);
const INCOMPATIBLE_HLS_AUDIO_TYPES = new Set<number>([0x03, 0x04, 0x81, 0x87]);
const INCOMPATIBLE_HLS_VIDEO_TYPES = new Set<number>([0x02, 0x24]);
const H264_STREAM_TYPE = 0x1b;

interface SegmentSample {
  sample: Uint8Array;
  totalBytes: number;
}

interface SegmentMetrics {
  throughputKbps?: number;
  segmentDownloadMs?: number;
}

interface SegmentVerificationResult extends SegmentMetrics {
  ok: boolean;
  failureStatus?: ChannelProbeStatus;
  httpStatus?: number;
  reason?: string;
}

function findIncompatibleHlsCodecReason(sample: Uint8Array): string | null {
  if (!isMpegTsBytes(sample)) {
    return null;
  }

  const { streamTypes } = inspectMpegTsCodecs(sample);
  if (streamTypes.length === 0) {
    return null;
  }

  const hasAacAudio = streamTypes.some((type) => AAC_STREAM_TYPES.has(type));
  const hasIncompatibleAudio = streamTypes.some((type) =>
    INCOMPATIBLE_HLS_AUDIO_TYPES.has(type),
  );
  if (hasIncompatibleAudio && !hasAacAudio) {
    const formatted = streamTypes.map((t) => `0x${t.toString(16)}`).join(", ");
    return `Segment uses browser-incompatible audio codec (PMT: ${formatted})`;
  }

  const hasH264Video = streamTypes.includes(H264_STREAM_TYPE);
  const hasIncompatibleVideo = streamTypes.some((type) =>
    INCOMPATIBLE_HLS_VIDEO_TYPES.has(type),
  );
  if (hasIncompatibleVideo && !hasH264Video) {
    const formatted = streamTypes.map((t) => `0x${t.toString(16)}`).join(", ");
    return `Segment uses browser-incompatible video codec (PMT: ${formatted})`;
  }

  if (hasH264Video && isInterlacedH264Sample(sample)) {
    return "Segment uses interlaced H.264 (1080i/576i) incompatible with browser MSE";
  }

  return null;
}

async function readSegmentSample(res: Response): Promise<SegmentSample> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const totalBytes = Math.min(buf.byteLength, MAX_SEGMENT_SAMPLE_BYTES);
    return {
      sample: buf.subarray(0, Math.min(totalBytes, SEGMENT_PEEK_BYTES)),
      totalBytes,
    };
  }

  const reader = res.body.getReader();
  const sampleChunks: Uint8Array[] = [];
  let sampleBytes = 0;
  let totalBytes = 0;
  let codecChecked = false;
  let lastInspectedSampleBytes = 0;

  try {
    while (totalBytes < MAX_SEGMENT_SAMPLE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const remainingCap = MAX_SEGMENT_SAMPLE_BYTES - totalBytes;
      const acceptedBytes = Math.min(value.byteLength, remainingCap);
      totalBytes += acceptedBytes;

      if (sampleBytes < SEGMENT_PEEK_BYTES) {
        const neededForSample = SEGMENT_PEEK_BYTES - sampleBytes;
        const sliceLen = Math.min(acceptedBytes, neededForSample);
        sampleChunks.push(
          sliceLen === value.byteLength ? value : value.subarray(0, sliceLen),
        );
        sampleBytes += sliceLen;
      }

      if (!codecChecked && sampleBytes > lastInspectedSampleBytes && sampleBytes >= 64) {
        lastInspectedSampleBytes = sampleBytes;
        const merged = concatChunks(sampleChunks, sampleBytes);
        if (!isMpegTsBytes(merged)) {
          break;
        }
        if (isInterlacedH264Sample(merged)) {
          return { sample: merged, totalBytes };
        }
        if (sampleBytes >= 4096 && inspectMpegTsCodecs(merged).streamTypes.length > 0) {
          codecChecked = true;
          if (findIncompatibleHlsCodecReason(merged) !== null) {
            return { sample: merged, totalBytes };
          }
        } else if (sampleBytes >= SEGMENT_PEEK_BYTES) {
          codecChecked = true;
        }
      }

      if (acceptedBytes < value.byteLength) {
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return {
    sample: concatChunks(sampleChunks, sampleBytes),
    totalBytes,
  };
}

async function verifySegmentReachable(
  segmentUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchFn: typeof fetch,
  minThroughputKbps?: number,
): Promise<SegmentVerificationResult> {
  try {
    const segStart = Date.now();
    const segRes = await probeFetch(fetchFn, segmentUrl, {
      headers: { ...headers, range: SEGMENT_RANGE_HEADER },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });

    if (!segRes.ok && segRes.status !== 206) {
      await segRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        failureStatus: "dead_segment",
        httpStatus: segRes.status,
        reason: `Segment returned HTTP ${segRes.status}`,
      };
    }

    const contentType = segRes.headers.get("content-type") ?? "";
    if (SEGMENT_HTML_CONTENT_TYPE_PATTERN.test(contentType)) {
      await segRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        failureStatus: "dead_segment",
        httpStatus: segRes.status,
        reason: `Segment returned HTML content-type (${contentType})`,
      };
    }

    const { sample, totalBytes } = await readSegmentSample(segRes);
    const elapsedMs = Math.max(1, Date.now() - segStart);
    if (sample.byteLength === 0) {
      return {
        ok: false,
        failureStatus: "dead_segment",
        httpStatus: segRes.status,
        reason: "Segment returned empty body",
      };
    }

    const textPrefix = new TextDecoder().decode(sample.subarray(0, 128));
    if (SEGMENT_HTML_BODY_PATTERN.test(textPrefix)) {
      return {
        ok: false,
        failureStatus: "dead_segment",
        httpStatus: segRes.status,
        reason: "Segment returned HTML error page instead of media bytes",
      };
    }

    const incompatibleReason = findIncompatibleHlsCodecReason(sample);
    if (incompatibleReason) {
      return {
        ok: false,
        failureStatus: "dead_segment",
        httpStatus: segRes.status,
        reason: incompatibleReason,
      };
    }

    const throughputKbps = Math.round((totalBytes * 8) / elapsedMs);
    const segmentDownloadMs = elapsedMs;

    if (
      minThroughputKbps !== undefined &&
      minThroughputKbps > 0 &&
      totalBytes >= MIN_THROUGHPUT_SAMPLE_BYTES &&
      throughputKbps < minThroughputKbps
    ) {
      return {
        ok: false,
        failureStatus: "too_slow",
        httpStatus: segRes.status,
        reason: `Segment throughput ${throughputKbps} kbps (below minThroughputKbps=${minThroughputKbps} kbps)`,
        throughputKbps,
        segmentDownloadMs,
      };
    }

    return {
      ok: true,
      httpStatus: segRes.status,
      throughputKbps,
      segmentDownloadMs,
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, failureStatus: "dead_segment", reason: message };
  }
}

export async function probeChannel(
  entry: RawM3uEntry,
  options: ProbeOptions = {},
): Promise<ChannelProbeResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxLatencyMs = options.maxLatencyMs;
  const minThroughputKbps = options.minThroughputKbps;
  const verifySegment = options.verifySegment ?? true;
  const hlsOnly = options.hlsOnly ?? false;
  const startedAt = Date.now();
  const headers = buildRequestHeaders(entry.headers);

  const makeResult = (
    alive: boolean,
    status: ChannelProbeStatus,
    extra: {
      httpStatus?: number;
      reason?: string;
      format?: LiveStreamFormat;
      throughputKbps?: number;
      segmentDownloadMs?: number;
    } = {},
  ): ChannelProbeResult => ({
    entry,
    alive,
    status,
    durationMs: Date.now() - startedAt,
    ...extra,
  });

  const makeAliveOrSlow = (
    httpStatus: number,
    format: LiveStreamFormat,
    quality: { resolutionHeight?: number; bandwidth?: number } = {},
    metrics: SegmentMetrics = {},
  ): ChannelProbeResult => {
    const durationMs = Date.now() - startedAt;
    const metricFields: SegmentMetrics = {
      ...(metrics.throughputKbps !== undefined
        ? { throughputKbps: metrics.throughputKbps }
        : {}),
      ...(metrics.segmentDownloadMs !== undefined
        ? { segmentDownloadMs: metrics.segmentDownloadMs }
        : {}),
    };
    if (maxLatencyMs !== undefined && maxLatencyMs > 0 && durationMs > maxLatencyMs) {
      return {
        entry,
        alive: false,
        status: "too_slow",
        httpStatus,
        durationMs,
        reason: `Probe took ${durationMs}ms (exceeds maxLatencyMs=${maxLatencyMs}ms)`,
        ...metricFields,
      };
    }
    return {
      entry,
      alive: true,
      status: "alive",
      httpStatus,
      format,
      durationMs,
      ...(quality.resolutionHeight !== undefined
        ? { resolutionHeight: quality.resolutionHeight }
        : {}),
      ...(quality.bandwidth !== undefined ? { bandwidth: quality.bandwidth } : {}),
      ...metricFields,
    };
  };

  try {
    const response = await probeFetch(fetchFn, entry.url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return makeResult(false, "http_error", {
        httpStatus: response.status,
        reason: `HTTP ${response.status}`,
      });
    }

    const effectiveUrl = response.url || entry.url;
    const inspected = await inspectInitialResponse(response);

    if (inspected.kind === "mpegts") {
      if (hlsOnly) {
        return makeResult(false, "not_hls", {
          httpStatus: response.status,
          reason: "Raw MPEG-TS stream excluded by --hls-only",
        });
      }
      return makeAliveOrSlow(response.status, "mpegts");
    }

    if (inspected.kind !== "hls") {
      return makeResult(false, "not_hls", {
        httpStatus: response.status,
        reason: "Response is neither a valid HLS manifest nor a live MPEG-TS stream",
      });
    }

    let mediaBody = inspected.body;
    let mediaUrl = effectiveUrl;
    let selectedQuality: { resolutionHeight?: number; bandwidth?: number } = {};
    let segmentMetrics: SegmentMetrics = {};

    if (isMasterPlaylist(mediaBody)) {
      const variants = parseMasterVariants(mediaBody, effectiveUrl);
      if (variants.length === 0) {
        return makeResult(false, "empty_playlist", {
          reason: "Master playlist has no variant streams",
        });
      }

      const maxAttempts = Math.min(variants.length, MAX_MASTER_VARIANT_ATTEMPTS);
      let resolvedVariant = false;
      let lastFailureStatus: ChannelProbeStatus = "dead_variant";
      let lastFailure: {
        httpStatus?: number;
        reason: string;
        throughputKbps?: number;
        segmentDownloadMs?: number;
      } = {
        reason: "Variant is not a valid HLS media playlist",
      };

      for (let i = 0; i < maxAttempts; i += 1) {
        const candidate = variants[i];
        let variantRes: Response;
        try {
          variantRes = await probeFetch(fetchFn, candidate.url, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
            redirect: "follow",
          });
        } catch (error: unknown) {
          lastFailureStatus = "dead_variant";
          lastFailure = {
            reason: error instanceof Error ? error.message : String(error),
          };
          continue;
        }

        if (!variantRes.ok) {
          await variantRes.body?.cancel().catch(() => undefined);
          lastFailureStatus = "dead_variant";
          lastFailure = {
            httpStatus: variantRes.status,
            reason: `Variant returned HTTP ${variantRes.status}`,
          };
          continue;
        }

        const candidateUrl = variantRes.url || candidate.url;
        const variantInspected = await inspectInitialResponse(variantRes);
        if (variantInspected.kind !== "hls" || !isMediaPlaylist(variantInspected.body)) {
          lastFailureStatus = "dead_variant";
          lastFailure = {
            httpStatus: variantRes.status,
            reason: "Variant is not a valid HLS media playlist",
          };
          continue;
        }

        if (verifySegment) {
          const segmentUrl = extractFirstUri(variantInspected.body, candidateUrl);
          if (!segmentUrl) {
            lastFailureStatus = "empty_playlist";
            lastFailure = {
              reason: "Media playlist contains no segment URLs",
            };
            continue;
          }

          const segCheck = await verifySegmentReachable(
            segmentUrl,
            headers,
            timeoutMs,
            fetchFn,
            minThroughputKbps,
          );
          if (!segCheck.ok) {
            lastFailureStatus = segCheck.failureStatus ?? "dead_segment";
            lastFailure = {
              httpStatus: segCheck.httpStatus,
              reason: segCheck.reason ?? "Segment check failed",
              ...(segCheck.throughputKbps !== undefined
                ? { throughputKbps: segCheck.throughputKbps }
                : {}),
              ...(segCheck.segmentDownloadMs !== undefined
                ? { segmentDownloadMs: segCheck.segmentDownloadMs }
                : {}),
            };
            continue;
          }
          segmentMetrics = {
            throughputKbps: segCheck.throughputKbps,
            segmentDownloadMs: segCheck.segmentDownloadMs,
          };
        }

        mediaUrl = candidateUrl;
        mediaBody = variantInspected.body;
        selectedQuality = {
          resolutionHeight: candidate.resolutionHeight,
          bandwidth: candidate.bandwidth,
        };
        resolvedVariant = true;
        break;
      }

      if (!resolvedVariant) {
        return makeResult(false, lastFailureStatus, lastFailure);
      }

      return makeAliveOrSlow(response.status, "hls", selectedQuality, segmentMetrics);
    } else if (!isMediaPlaylist(mediaBody)) {
      return makeResult(false, "empty_playlist", {
        reason: "HLS manifest contains no media segments or variants",
      });
    }

    if (verifySegment) {
      const segmentUrl = extractFirstUri(mediaBody, mediaUrl);
      if (!segmentUrl) {
        return makeResult(false, "empty_playlist", {
          reason: "Media playlist contains no segment URLs",
        });
      }

      const segCheck = await verifySegmentReachable(
        segmentUrl,
        headers,
        timeoutMs,
        fetchFn,
        minThroughputKbps,
      );
      if (!segCheck.ok) {
        return makeResult(false, segCheck.failureStatus ?? "dead_segment", {
          httpStatus: segCheck.httpStatus,
          reason: segCheck.reason,
          ...(segCheck.throughputKbps !== undefined
            ? { throughputKbps: segCheck.throughputKbps }
            : {}),
          ...(segCheck.segmentDownloadMs !== undefined
            ? { segmentDownloadMs: segCheck.segmentDownloadMs }
            : {}),
        });
      }
      segmentMetrics = {
        throughputKbps: segCheck.throughputKbps,
        segmentDownloadMs: segCheck.segmentDownloadMs,
      };
    }

    return makeAliveOrSlow(response.status, "hls", selectedQuality, segmentMetrics);
  } catch (error: unknown) {
    const classified = classifyError(error);
    return makeResult(false, classified.status, { reason: classified.reason });
  }
}

export async function probeChannels(
  entries: RawM3uEntry[],
  options: BatchProbeOptions = {},
): Promise<ChannelProbeResult[]> {
  if (entries.length === 0) {
    return [];
  }

  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const results = new Array<ChannelProbeResult>(entries.length);
  let nextIndex = 0;
  let completed = 0;

  const worker = async (): Promise<void> => {
    while (nextIndex < entries.length) {
      const currentIdx = nextIndex;
      nextIndex += 1;

      const result = await probeChannel(entries[currentIdx], options);
      results[currentIdx] = result;
      completed += 1;
      options.onProgress?.(completed, entries.length, result);
    }
  };

  const workerCount = Math.min(concurrency, entries.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
