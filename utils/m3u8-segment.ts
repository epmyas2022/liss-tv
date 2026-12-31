export const MAX_BUFFERED_SEGMENT_BYTES = 25 * 1024 * 1024;
export const SEGMENT_CONNECT_TIMEOUT_MS = 4_000;
export const OKRU_SEGMENT_CONNECT_TIMEOUT_MS = 10_000;
export const SEGMENT_BODY_TIMEOUT_MS = 4_500;
export const SEGMENT_RETRY_DELAYS_MS = [250] as const;
const PARALLEL_RANGE_PROBE_BYTES = 256 * 1024;
const PARALLEL_RANGE_MIN_CHUNK_BYTES = 256 * 1024;
const PARALLEL_RANGE_MAX_CONCURRENCY = 4;
const LARGE_PLAIN_VIDEO_STREAM_MIN_BYTES = 256 * 1024;
const RATE_LIMIT_RETRY_DELAYS_MS = [1_000, 2_000] as const;
const MAX_RETRY_AFTER_MS = 3_000;

const THIRD_PARTY_PUBLIC_CDN_HOST_PATTERN =
  /(?:^|\.)(?:tiktokcdn\.com|byteimg\.com|ibytedtos\.com|ttwstatic\.com|googleusercontent\.com)$/i;

const OKRU_CDN_HOST_PATTERN =
  /(?:^|\.)(?:okcdn\.ru|mycdn\.me|vkuser\.net|vkuservideo\.(?:net|com)|userapi\.com)$/i;
const OKRU_REFERER_HOST_PATTERN = /(?:^|\.)(?:ok\.ru|odnoklassniki\.ru)$/i;

export function isThirdPartyPublicCdn(url: string): boolean {
  try {
    return THIRD_PARTY_PUBLIC_CDN_HOST_PATTERN.test(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isOkRuCdn(url: string): boolean {
  try {
    return OKRU_CDN_HOST_PATTERN.test(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isOkRuReferer(referer: string | null | undefined): boolean {
  if (!referer) return false;
  try {
    return OKRU_REFERER_HOST_PATTERN.test(new URL(referer).hostname.toLowerCase());
  } catch {
    return false;
  }
}

function resolveRateLimitDelayMs(retryAfterHeader: string | null, fallbackMs: number): number {
  if (retryAfterHeader !== null) {
    const trimmed = retryAfterHeader.trim();
    if (/^\d+$/.test(trimmed)) {
      const seconds = Number.parseInt(trimmed, 10);
      return Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS);
    }
  }
  return fallbackMs;
}

export type SegmentFetchResult =
  | {
      kind: "buffered";
      status: number;
      body: Uint8Array;
      headers: Headers;
    }
  | {
      kind: "stream";
      status: number;
      stream: ReadableStream<Uint8Array>;
      headers: Headers;
    }
  | {
      kind: "upstream-error";
      status: number;
    }
  | {
      kind: "aborted";
    }
  | {
      kind: "failed";
      errorMessage: string;
    };

export interface FetchValidatedSegmentOptions {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  dispatcher?: unknown;
  retryDelaysMs?: readonly number[];
  connectTimeoutMs?: number;
  bodyTimeoutMs?: number;
  maxBufferedBytes?: number;
  streamDirectly?: boolean;
  streamLargePlainVideo?: boolean;
  onWarn?: (message: string) => void;
}

export function parseContentLength(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

const TS_PACKET_SIZE = 188;
const MAX_TS_SYNC_SCAN_BYTES = 4096;

function hasImageHeader(bytes: Uint8Array): boolean {
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return true;
  }
  return false;
}

function findMpegTsSyncOffset(bytes: Uint8Array): number {
  if (bytes.byteLength < TS_PACKET_SIZE * 3) return -1;
  const limit = Math.min(bytes.byteLength - TS_PACKET_SIZE * 2, MAX_TS_SYNC_SCAN_BYTES);
  for (let i = 0; i < limit; i++) {
    if (
      bytes[i] === 0x47 &&
      bytes[i + TS_PACKET_SIZE] === 0x47 &&
      bytes[i + TS_PACKET_SIZE * 2] === 0x47
    ) {
      return i;
    }
  }
  return -1;
}

export function normalizeDisguisedSegment(bytes: Uint8Array): Uint8Array | null {
  if (!hasImageHeader(bytes)) return bytes;
  const tsOffset = findMpegTsSyncOffset(bytes);
  if (tsOffset < 0) return null;
  return tsOffset === 0 ? bytes : bytes.subarray(tsOffset);
}

function waitForDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function createErrorPropagatingStream(
  upstreamBody: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const reader = upstreamBody.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          ctrl.close();
        } else if (value) {
          ctrl.enqueue(value);
        }
      } catch (err: unknown) {
        ctrl.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => undefined);
    },
  });
}

async function readBufferedBody(
  res: Response,
  expectedLength: number | null,
  maxBytes: number,
  bodySignal: AbortSignal,
  onChunkActivity?: () => void,
): Promise<Uint8Array> {
  if (!res.body) {
    throw new Error("Upstream response has no readable body");
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  const onAbort = () => {
    void reader.cancel(bodySignal.reason).catch(() => undefined);
  };

  if (bodySignal.aborted) {
    await reader.cancel(bodySignal.reason).catch(() => undefined);
    throw bodySignal.reason instanceof Error
      ? bodySignal.reason
      : new Error("Body read aborted");
  }

  bodySignal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      onChunkActivity?.();
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel(new Error("Segment exceeds max buffer limit")).catch(() => undefined);
        throw new Error(
          `Segment exceeded max buffered size (${totalBytes} > ${maxBytes} bytes)`,
        );
      }
      chunks.push(value);
    }
  } finally {
    bodySignal.removeEventListener("abort", onAbort);
  }

  if (bodySignal.aborted) {
    throw bodySignal.reason instanceof Error
      ? bodySignal.reason
      : new Error("Body read aborted");
  }

  if (totalBytes === 0) {
    throw new Error("Incomplete segment: received 0 bytes");
  }

  if (expectedLength !== null && totalBytes !== expectedLength) {
    throw new Error(
      `Incomplete segment: received ${totalBytes} of ${expectedLength} bytes`,
    );
  }

  if (chunks.length === 1) {
    return chunks[0];
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function fetchValidatedSegment(
  options: FetchValidatedSegmentOptions,
): Promise<SegmentFetchResult> {
  const {
    url,
    headers,
    signal,
    fetchFn = fetch,
    dispatcher,
    retryDelaysMs = SEGMENT_RETRY_DELAYS_MS,
    connectTimeoutMs = SEGMENT_CONNECT_TIMEOUT_MS,
    bodyTimeoutMs = SEGMENT_BODY_TIMEOUT_MS,
    maxBufferedBytes = MAX_BUFFERED_SEGMENT_BYTES,
    streamDirectly = false,
    streamLargePlainVideo = false,
    onWarn = (msg) => console.warn(msg),
  } = options;

  let activeRetryDelays: readonly number[] = retryDelaysMs;
  let pendingRetryDelayOverrideMs: number | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= activeRetryDelays.length; attempt++) {
    if (signal?.aborted) {
      return { kind: "aborted" };
    }

    if (attempt > 0) {
      const delayMs =
        pendingRetryDelayOverrideMs ?? activeRetryDelays[attempt - 1] ?? 2000;
      pendingRetryDelayOverrideMs = null;
      const completedWait = await waitForDelay(delayMs, signal);
      if (!completedWait) {
        return { kind: "aborted" };
      }
    }

    const controller = new AbortController();
    let connectTimeoutId: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      controller.abort(new Error("Upstream connection timeout"));
    }, connectTimeoutMs);
    let bodyTimeoutId: ReturnType<typeof setTimeout> | null = null;

    const onCallerAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onCallerAbort, { once: true });

    try {
      const attemptHeaders =
        attempt > 0 ? { ...headers, connection: "close" } : headers;

      const fetchInit: RequestInit & { dispatcher?: unknown } = {
        headers: attemptHeaders,
        signal: controller.signal,
        ...(attempt === 0 && dispatcher ? { dispatcher } : {}),
      };

      const res = await fetchFn(url, fetchInit);

      if (connectTimeoutId !== null) {
        clearTimeout(connectTimeoutId);
        connectTimeoutId = null;
      }

      if (!res.ok && res.status !== 206) {
        if (res.status === 429 && options.retryDelaysMs === undefined) {
          activeRetryDelays = RATE_LIMIT_RETRY_DELAYS_MS;
          const fallbackDelay =
            RATE_LIMIT_RETRY_DELAYS_MS[attempt] ??
            RATE_LIMIT_RETRY_DELAYS_MS[RATE_LIMIT_RETRY_DELAYS_MS.length - 1];
          pendingRetryDelayOverrideMs = resolveRateLimitDelayMs(
            res.headers.get("retry-after"),
            fallbackDelay,
          );
        }
        if (res.status >= 500 || res.status === 429 || res.status === 408) {
          await res.body?.cancel().catch(() => undefined);
          onWarn(
            `[m3u8 proxy] Transient upstream error ${res.status} on attempt ${attempt + 1}/${activeRetryDelays.length + 1} for ${url}`,
          );
          lastError = new Error(`Upstream returned ${res.status}`);
          continue;
        }
        await res.body?.cancel().catch(() => undefined);
        return { kind: "upstream-error", status: res.status };
      }

      const contentEncoding = res.headers.get("content-encoding")?.trim().toLowerCase();
      const isCompressed = Boolean(contentEncoding && contentEncoding !== "identity");
      const rawContentLength = parseContentLength(res.headers.get("content-length"));
      const expectedLength = isCompressed ? null : rawContentLength;
      const rawContentType = res.headers.get("content-type")?.trim().toLowerCase() ?? "";
      const isLargePlainVideo =
        streamLargePlainVideo &&
        !isCompressed &&
        rawContentLength !== null &&
        rawContentLength >= LARGE_PLAIN_VIDEO_STREAM_MIN_BYTES &&
        (rawContentType.startsWith("video/") ||
          rawContentType === "application/octet-stream");
      if (
        res.body &&
        (streamDirectly ||
          isLargePlainVideo ||
          (rawContentLength !== null && rawContentLength > maxBufferedBytes))
      ) {
        return {
          kind: "stream",
          status: res.status,
          stream: createErrorPropagatingStream(res.body),
          headers: res.headers,
        };
      }

      const resetBodyTimeout = () => {
        if (bodyTimeoutId !== null) clearTimeout(bodyTimeoutId);
        bodyTimeoutId = setTimeout(() => {
          controller.abort(new Error("Upstream body stall timeout"));
        }, bodyTimeoutMs);
      };
      resetBodyTimeout();

      const rawBody = await readBufferedBody(
        res,
        expectedLength,
        maxBufferedBytes,
        controller.signal,
        resetBodyTimeout,
      );

      const normalizedBody = normalizeDisguisedSegment(rawBody);
      if (normalizedBody === null) {
        onWarn(
          `[m3u8 proxy] Hollow disguised image segment (${rawBody.byteLength} bytes, no MPEG-TS payload) for ${url}`,
        );
        return { kind: "upstream-error", status: 404 };
      }

      return {
        kind: "buffered",
        status: res.status,
        body: normalizedBody,
        headers: res.headers,
      };
    } catch (err: unknown) {
      if (signal?.aborted) {
        return { kind: "aborted" };
      }
      lastError = err;
      const errMessage = err instanceof Error ? err.message : String(err);
      onWarn(
        `[m3u8 proxy] ${errMessage} on attempt ${attempt + 1}/${activeRetryDelays.length + 1} for ${url}`,
      );
    } finally {
      if (connectTimeoutId !== null) clearTimeout(connectTimeoutId);
      if (bodyTimeoutId !== null) clearTimeout(bodyTimeoutId);
      signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  const errorMessage =
    lastError instanceof Error ? lastError.message : String(lastError ?? "Unknown upstream error");
  return { kind: "failed", errorMessage };
}

export interface FetchParallelRangeSegmentOptions {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  dispatcher?: unknown;
  connectTimeoutMs?: number;
  bodyTimeoutMs?: number;
  maxBufferedBytes?: number;
  maxConcurrency?: number;
  onWarn?: (message: string) => void;
}

function parseContentRangeHeader(
  value: string | null,
): { start: number; end: number; total: number } | null {
  if (!value) return null;
  const match = value.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!match) return null;
  const start = Number.parseInt(match[1], 10);
  const end = Number.parseInt(match[2], 10);
  const total = Number.parseInt(match[3], 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(total) ||
    start < 0 ||
    end < start ||
    total <= end
  ) {
    return null;
  }
  return { start, end, total };
}

async function fetchSingleRangeChunk(params: {
  url: string;
  headers: Record<string, string>;
  start: number;
  end: number;
  expectedBytes: number;
  signal?: AbortSignal;
  fetchFn: typeof fetch;
  dispatcher?: unknown;
  connectTimeoutMs: number;
  bodyTimeoutMs: number;
}): Promise<{ status: number; body: Uint8Array; headers: Headers } | null> {
  const controller = new AbortController();
  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    controller.abort(new Error("Parallel range connect timeout"));
  }, params.connectTimeoutMs);
  let bodyTimer: ReturnType<typeof setTimeout> | null = null;
  const onCallerAbort = () => controller.abort(params.signal?.reason);
  params.signal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    const init: RequestInit & { dispatcher?: unknown } = {
      headers: {
        ...params.headers,
        range: `bytes=${params.start}-${params.end}`,
      },
      signal: controller.signal,
      ...(params.dispatcher ? { dispatcher: params.dispatcher } : {}),
    };
    const res = await params.fetchFn(params.url, init);
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }

    if (!res.ok && res.status !== 206) {
      await res.body?.cancel().catch(() => undefined);
      return { status: res.status, body: new Uint8Array(0), headers: res.headers };
    }

    const resetBodyTimer = () => {
      if (bodyTimer !== null) clearTimeout(bodyTimer);
      bodyTimer = setTimeout(() => {
        controller.abort(new Error("Parallel range body stall timeout"));
      }, params.bodyTimeoutMs);
    };
    resetBodyTimer();

    const body = await readBufferedBody(
      res,
      null,
      Math.max(params.expectedBytes + 1024, MAX_BUFFERED_SEGMENT_BYTES),
      controller.signal,
      resetBodyTimer,
    );

    return { status: res.status, body, headers: res.headers };
  } catch {
    return null;
  } finally {
    if (connectTimer !== null) clearTimeout(connectTimer);
    if (bodyTimer !== null) clearTimeout(bodyTimer);
    params.signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function fetchHeadContentLength(params: {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
  fetchFn: typeof fetch;
  dispatcher?: unknown;
  connectTimeoutMs: number;
}): Promise<number | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error("Parallel range HEAD timeout"));
  }, params.connectTimeoutMs);
  const onCallerAbort = () => controller.abort(params.signal?.reason);
  params.signal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    const init: RequestInit & { dispatcher?: unknown } = {
      method: "HEAD",
      headers: params.headers,
      signal: controller.signal,
      ...(params.dispatcher ? { dispatcher: params.dispatcher } : {}),
    };
    const res = await params.fetchFn(params.url, init);
    await res.body?.cancel().catch(() => undefined);
    if (!res.ok) return null;
    return parseContentLength(res.headers.get("content-length"));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onCallerAbort);
  }
}

/**
 * Downloads a segment using parallel HTTP Range requests to overcome per-connection
 * CDN throttling (e.g. okcdn.ru / mycdn.me / vkuser.net from datacenter IPs).
 * Returns `null` when the caller should fall back to standard single-connection fetch.
 */
export async function fetchParallelRangeSegment(
  options: FetchParallelRangeSegmentOptions,
): Promise<SegmentFetchResult | null> {
  const {
    url,
    headers,
    signal,
    fetchFn = fetch,
    dispatcher,
    connectTimeoutMs = OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
    bodyTimeoutMs = OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
    maxBufferedBytes = MAX_BUFFERED_SEGMENT_BYTES,
    maxConcurrency = PARALLEL_RANGE_MAX_CONCURRENCY,
    onWarn = (msg) => console.warn(msg),
  } = options;

  if (signal?.aborted) {
    return { kind: "aborted" };
  }

  const probeEnd = PARALLEL_RANGE_PROBE_BYTES - 1;
  const first = await fetchSingleRangeChunk({
    url,
    headers,
    start: 0,
    end: probeEnd,
    expectedBytes: PARALLEL_RANGE_PROBE_BYTES,
    signal,
    fetchFn,
    dispatcher,
    connectTimeoutMs,
    bodyTimeoutMs,
  });

  if (signal?.aborted) {
    return { kind: "aborted" };
  }
  if (!first) {
    return null;
  }
  if (first.status >= 400) {
    if (first.status === 416 || first.status >= 500 || first.status === 429 || first.status === 408) {
      return null;
    }
    return { kind: "upstream-error", status: first.status };
  }

  const contentRange = parseContentRangeHeader(first.headers.get("content-range"));
  const cleanHeaders = new Headers(first.headers);
  cleanHeaders.delete("content-range");

  let totalSize: number | null = null;
  if (contentRange) {
    if (contentRange.start !== 0) {
      return null;
    }
    totalSize = contentRange.total;
  } else if (
    first.status === 206 ||
    first.body.byteLength === PARALLEL_RANGE_PROBE_BYTES
  ) {
    // Some VK/OK edge nodes (e.g. ok6-3.vkuser.net) return HTTP 206 with only the
    // requested 256 KB slice and omit Content-Range. Never treat that slice as the
    // full segment; query exact full length via HEAD or fall back safely.
    const headTotal = await fetchHeadContentLength({
      url,
      headers,
      signal,
      fetchFn,
      dispatcher,
      connectTimeoutMs,
    });
    if (signal?.aborted) {
      return { kind: "aborted" };
    }
    if (headTotal === null || headTotal < first.body.byteLength) {
      return null;
    }
    totalSize = headTotal;
  } else {
    const expectedTotal = parseContentLength(first.headers.get("content-length"));
    if (expectedTotal !== null && first.body.byteLength !== expectedTotal) {
      return null;
    }
    return {
      kind: "buffered",
      status: 200,
      body: first.body,
      headers: cleanHeaders,
    };
  }

  if (totalSize <= first.body.byteLength) {
    return {
      kind: "buffered",
      status: 200,
      body: first.body,
      headers: cleanHeaders,
    };
  }

  if (totalSize > maxBufferedBytes) {
    return null;
  }

  const remainingStart = first.body.byteLength;
  const remainingBytes = totalSize - remainingStart;
  if (remainingBytes <= 0) {
    return {
      kind: "buffered",
      status: 200,
      body: first.body,
      headers: cleanHeaders,
    };
  }

  const partCount = Math.max(
    1,
    Math.min(
      maxConcurrency,
      Math.ceil(remainingBytes / PARALLEL_RANGE_MIN_CHUNK_BYTES),
    ),
  );
  const chunkSize = Math.ceil(remainingBytes / partCount);
  const ranges: Array<{ start: number; end: number; expected: number }> = [];
  for (let i = 0; i < partCount; i++) {
    const start = remainingStart + i * chunkSize;
    if (start >= totalSize) break;
    const end = Math.min(totalSize - 1, start + chunkSize - 1);
    ranges.push({ start, end, expected: end - start + 1 });
  }

  const parallelController = new AbortController();
  const onCallerAbort = () => parallelController.abort(signal?.reason);
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  try {
    const results = await Promise.all(
      ranges.map(async (range) => {
        const res = await fetchSingleRangeChunk({
          url,
          headers,
          start: range.start,
          end: range.end,
          expectedBytes: range.expected,
          signal: parallelController.signal,
          fetchFn,
          dispatcher,
          connectTimeoutMs,
          bodyTimeoutMs,
        });
        if (
          !res ||
          res.status >= 400 ||
          res.body.byteLength !== range.expected
        ) {
          parallelController.abort(new Error("Parallel range chunk failed"));
          return null;
        }
        const chunkRange = parseContentRangeHeader(
          res.headers.get("content-range"),
        );
        if (
          chunkRange &&
          (chunkRange.start !== range.start || chunkRange.end !== range.end)
        ) {
          parallelController.abort(new Error("Parallel range bounds mismatch"));
          return null;
        }
        return res.body;
      }),
    );

    if (signal?.aborted) {
      return { kind: "aborted" };
    }

    if (results.some((chunk) => chunk === null)) {
      onWarn(`[m3u8 proxy] Parallel range download incomplete for ${url}, falling back`);
      return null;
    }

    const assembled = new Uint8Array(totalSize);
    assembled.set(first.body, 0);
    let offset = first.body.byteLength;
    for (const chunk of results) {
      if (!chunk) return null;
      assembled.set(chunk, offset);
      offset += chunk.byteLength;
    }

    if (offset !== totalSize) {
      return null;
    }

    return {
      kind: "buffered",
      status: 200,
      body: assembled,
      headers: cleanHeaders,
    };
  } finally {
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

export function buildSegmentResponseInit(result: SegmentFetchResult): {
  status: number;
  headers: Headers;
} {
  if (result.kind === "aborted") {
    return { status: 499, headers: new Headers({ "Cache-Control": "no-store" }) };
  }

  if (result.kind === "upstream-error") {
    return {
      status: result.status,
      headers: new Headers({ "Cache-Control": "no-store" }),
    };
  }

  if (result.kind === "failed") {
    return { status: 502, headers: new Headers({ "Cache-Control": "no-store" }) };
  }

  const headers = new Headers();
  const upstreamType = result.headers.get("content-type")?.trim() || "";
  const normalizedType =
    !upstreamType || upstreamType.toLowerCase().startsWith("image/")
      ? "video/mp2t"
      : upstreamType;
  headers.set("Content-Type", normalizedType);
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Headers", "Range");
  headers.set(
    "Access-Control-Expose-Headers",
    "Content-Range, Content-Length, Accept-Ranges",
  );

  const contentRange = result.headers.get("content-range");
  const acceptRanges = result.headers.get("accept-ranges");
  if (contentRange) headers.set("Content-Range", contentRange);
  if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);

  const status = result.status === 206 && !contentRange ? 200 : result.status;

  if (result.kind === "buffered") {
    headers.set("Content-Length", String(result.body.byteLength));
    headers.set("Cache-Control", "public, max-age=86400, immutable");
  } else {
    const contentEncoding = result.headers.get("content-encoding")?.trim().toLowerCase();
    const isCompressed = Boolean(contentEncoding && contentEncoding !== "identity");
    const streamLength = isCompressed
      ? null
      : parseContentLength(result.headers.get("content-length"));
    if (streamLength !== null) {
      headers.set("Content-Length", String(streamLength));
    }
    headers.set("Cache-Control", "no-store");
  }

  return { status, headers };
}
