export const MAX_BUFFERED_SEGMENT_BYTES = 25 * 1024 * 1024;
export const SEGMENT_CONNECT_TIMEOUT_MS = 8_000;
export const SEGMENT_BODY_TIMEOUT_MS = 9_000;
export const SEGMENT_RETRY_DELAYS_MS = [350, 800, 1500, 2400] as const;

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
    onWarn = (msg) => console.warn(msg),
  } = options;

  const maxRetries = retryDelaysMs.length;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal?.aborted) {
      return { kind: "aborted" };
    }

    if (attempt > 0) {
      const delayMs = retryDelaysMs[attempt - 1] ?? 2000;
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
        if (res.status >= 500 || res.status === 429 || res.status === 408) {
          await res.body?.cancel().catch(() => undefined);
          onWarn(
            `[m3u8 proxy] Transient upstream error ${res.status} on attempt ${attempt + 1}/${maxRetries + 1} for ${url}`,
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
      if (rawContentLength !== null && rawContentLength > maxBufferedBytes && res.body) {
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

      const body = await readBufferedBody(
        res,
        expectedLength,
        maxBufferedBytes,
        controller.signal,
        resetBodyTimeout,
      );

      return {
        kind: "buffered",
        status: res.status,
        body,
        headers: res.headers,
      };
    } catch (err: unknown) {
      if (signal?.aborted) {
        return { kind: "aborted" };
      }
      lastError = err;
      const errMessage = err instanceof Error ? err.message : String(err);
      onWarn(
        `[m3u8 proxy] ${errMessage} on attempt ${attempt + 1}/${maxRetries + 1} for ${url}`,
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
  headers.set(
    "Content-Type",
    result.headers.get("content-type") || "video/mp2t",
  );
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
    headers.set("Cache-Control", "no-store");
  }

  return { status, headers };
}
