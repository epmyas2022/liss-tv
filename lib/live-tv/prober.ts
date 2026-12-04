import { Agent } from "undici";
import { isMpegTsBytes } from "@/lib/live-tv/mpegts";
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
const SEGMENT_PEEK_BYTES = 1024;

async function readSegmentSample(res: Response): Promise<Uint8Array> {
  if (!res.body) {
    return new Uint8Array(await res.arrayBuffer()).subarray(0, SEGMENT_PEEK_BYTES);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (totalBytes < SEGMENT_PEEK_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      chunks.push(value);
      totalBytes += value.byteLength;
      // One non-empty media chunk is enough to verify non-empty payload and sniff HTML errors
      if (totalBytes >= 64) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return concatChunks(chunks, totalBytes);
}

async function verifySegmentReachable(
  segmentUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; httpStatus?: number; reason?: string }> {
  try {
    const segRes = await probeFetch(fetchFn, segmentUrl, {
      headers: { ...headers, range: "bytes=0-1023" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });

    if (!segRes.ok && segRes.status !== 206) {
      await segRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        httpStatus: segRes.status,
        reason: `Segment returned HTTP ${segRes.status}`,
      };
    }

    const contentType = segRes.headers.get("content-type") ?? "";
    if (SEGMENT_HTML_CONTENT_TYPE_PATTERN.test(contentType)) {
      await segRes.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        httpStatus: segRes.status,
        reason: `Segment returned HTML content-type (${contentType})`,
      };
    }

    const sample = await readSegmentSample(segRes);
    if (sample.byteLength === 0) {
      return {
        ok: false,
        httpStatus: segRes.status,
        reason: "Segment returned empty body",
      };
    }

    const textPrefix = new TextDecoder().decode(sample.subarray(0, 128));
    if (SEGMENT_HTML_BODY_PATTERN.test(textPrefix)) {
      return {
        ok: false,
        httpStatus: segRes.status,
        reason: "Segment returned HTML error page instead of media bytes",
      };
    }

    return { ok: true, httpStatus: segRes.status };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: message };
  }
}

export async function probeChannel(
  entry: RawM3uEntry,
  options: ProbeOptions = {},
): Promise<ChannelProbeResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxLatencyMs = options.maxLatencyMs;
  const verifySegment = options.verifySegment ?? true;
  const hlsOnly = options.hlsOnly ?? false;
  const startedAt = Date.now();
  const headers = buildRequestHeaders(entry.headers);

  const makeResult = (
    alive: boolean,
    status: ChannelProbeStatus,
    extra: { httpStatus?: number; reason?: string; format?: LiveStreamFormat } = {},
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
  ): ChannelProbeResult => {
    const durationMs = Date.now() - startedAt;
    if (maxLatencyMs !== undefined && maxLatencyMs > 0 && durationMs > maxLatencyMs) {
      return {
        entry,
        alive: false,
        status: "too_slow",
        httpStatus,
        durationMs,
        reason: `Probe took ${durationMs}ms (exceeds maxLatencyMs=${maxLatencyMs}ms)`,
      };
    }
    return {
      entry,
      alive: true,
      status: "alive",
      httpStatus,
      format,
      durationMs,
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

    if (isMasterPlaylist(mediaBody)) {
      const variantUrl = extractFirstUri(mediaBody, effectiveUrl);
      if (!variantUrl) {
        return makeResult(false, "empty_playlist", {
          reason: "Master playlist has no variant streams",
        });
      }

      const variantRes = await probeFetch(fetchFn, variantUrl, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "follow",
      });

      if (!variantRes.ok) {
        await variantRes.body?.cancel().catch(() => undefined);
        return makeResult(false, "dead_variant", {
          httpStatus: variantRes.status,
          reason: `Variant returned HTTP ${variantRes.status}`,
        });
      }

      mediaUrl = variantRes.url || variantUrl;
      const variantInspected = await inspectInitialResponse(variantRes);
      if (variantInspected.kind !== "hls" || !isMediaPlaylist(variantInspected.body)) {
        return makeResult(false, "dead_variant", {
          httpStatus: variantRes.status,
          reason: "Variant is not a valid HLS media playlist",
        });
      }
      mediaBody = variantInspected.body;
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
      );
      if (!segCheck.ok) {
        return makeResult(false, "dead_segment", {
          httpStatus: segCheck.httpStatus,
          reason: segCheck.reason,
        });
      }
    }

    return makeAliveOrSlow(response.status, "hls");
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
