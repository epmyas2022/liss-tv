import type {
  ChannelProbeResult,
  ChannelProbeStatus,
  LiveStreamHeaders,
  RawM3uEntry,
} from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";
import { resolveUrl } from "@/utils/m3u8";

const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_CONCURRENCY = 12;
const MAX_MANIFEST_BYTES = 512 * 1024;

export interface ProbeOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  verifySegment?: boolean;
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
    accept: "application/vnd.apple.mpegurl, application/x-mpegurl, */*",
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

async function readManifestTextCapped(res: Response): Promise<string> {
  const contentType = res.headers.get("content-type") ?? "";
  if (isBinaryContentType(contentType)) {
    await res.body?.cancel().catch(() => undefined);
    return "";
  }

  if (!res.body) {
    return res.text();
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let collected = "";
  let totalBytes = 0;

  try {
    while (totalBytes < MAX_MANIFEST_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        collected += decoder.decode(value, { stream: true });
        if (totalBytes >= 1024 && !collected.includes("#EXTM3U") && !collected.includes("#EXT-X-")) {
          break;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return collected + decoder.decode();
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

function isMediaPlaylist(body: string): boolean {
  return body.includes("#EXTINF") || body.includes("#EXT-X-TARGETDURATION");
}

async function verifySegmentReachable(
  segmentUrl: string,
  headers: Record<string, string>,
  timeoutMs: number,
  fetchFn: typeof fetch,
): Promise<{ ok: boolean; httpStatus?: number; reason?: string }> {
  try {
    const segRes = await fetchFn(segmentUrl, {
      headers: { ...headers, range: "bytes=0-1023" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    await segRes.body?.cancel().catch(() => undefined);

    if (segRes.ok || segRes.status === 206) {
      return { ok: true, httpStatus: segRes.status };
    }
    return {
      ok: false,
      httpStatus: segRes.status,
      reason: `Segment returned HTTP ${segRes.status}`,
    };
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
  const verifySegment = options.verifySegment ?? true;
  const startedAt = Date.now();
  const headers = buildRequestHeaders(entry.headers);

  const makeResult = (
    alive: boolean,
    status: ChannelProbeStatus,
    extra: { httpStatus?: number; reason?: string } = {},
  ): ChannelProbeResult => ({
    entry,
    alive,
    status,
    durationMs: Date.now() - startedAt,
    ...extra,
  });

  try {
    const response = await fetchFn(entry.url, {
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
    const body = await readManifestTextCapped(response);
    if (!isValidHlsManifest(body)) {
      return makeResult(false, "not_hls", {
        httpStatus: response.status,
        reason: "Response is not a valid HLS manifest",
      });
    }

    let mediaBody = body;
    let mediaUrl = effectiveUrl;

    if (isMasterPlaylist(body)) {
      const variantUrl = extractFirstUri(body, effectiveUrl);
      if (!variantUrl) {
        return makeResult(false, "empty_playlist", {
          reason: "Master playlist has no variant streams",
        });
      }

      const variantRes = await fetchFn(variantUrl, {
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
      mediaBody = await readManifestTextCapped(variantRes);
      if (!isValidHlsManifest(mediaBody) || !isMediaPlaylist(mediaBody)) {
        return makeResult(false, "dead_variant", {
          httpStatus: variantRes.status,
          reason: "Variant is not a valid HLS media playlist",
        });
      }
    } else if (!isMediaPlaylist(body)) {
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

    return makeResult(true, "alive", { httpStatus: response.status });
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
