export const MAX_BUFFERED_SEGMENT_BYTES = 25 * 1024 * 1024;
export const SEGMENT_CONNECT_TIMEOUT_MS = 4_000;
export const OKRU_SEGMENT_CONNECT_TIMEOUT_MS = 10_000;
export const SEGMENT_BODY_TIMEOUT_MS = 4_500;
export const SEGMENT_RETRY_DELAYS_MS = [250] as const;
const RATE_LIMIT_RETRY_DELAYS_MS = [1_000, 2_000] as const;
const MAX_RETRY_AFTER_MS = 3_000;

const THIRD_PARTY_PUBLIC_CDN_HOST_PATTERN =
  /(?:^|\.)(?:tiktokcdn\.com|byteimg\.com|ibytedtos\.com|ttwstatic\.com|googleusercontent\.com)$/i;

const OKRU_CDN_HOST_PATTERN = /(?:^|\.)(?:okcdn\.ru|mycdn\.me)$/i;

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
      if (
        res.body &&
        (streamDirectly || (rawContentLength !== null && rawContentLength > maxBufferedBytes))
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
