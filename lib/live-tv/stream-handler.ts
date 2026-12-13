import { NextRequest, NextResponse } from "next/server";
import { Agent } from "undici";
import { verifyLiveSession } from "@/lib/live-tv/auth";
import { liveCatalogService } from "@/lib/live-tv/catalog.service";
import { chromeImpersonatedFetch } from "@/lib/live-tv/chrome-fetch";
import { rewriteLiveManifest } from "@/lib/live-tv/manifest-rewriter";
import {
  createMpegTsAudioRemuxStream,
  isFfmpegAvailable,
  isMpegTsBytes,
} from "@/lib/live-tv/mpegts";
import {
  buildStreamCacheKey,
  defaultLiveStreamCache,
  LiveStreamCache,
  type CachedStreamEntry,
} from "@/lib/live-tv/stream-cache";
import { sportsLiveService } from "@/lib/live-tv/sports/service";
import type { ResolvedSportsStream } from "@/lib/live-tv/sports/types";
import { openLiveToken } from "@/lib/live-tv/token";
import type { LiveChannel, LiveStreamHeaders } from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";
import { normalizeDisguisedSegment } from "@/utils/m3u8-segment";

const MANIFEST_TIMEOUT_MS = 10_000;
const SEGMENT_TIMEOUT_MS = 12_000;
const SEGMENT_RETRY_DELAY_MS = 300;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_CACHEABLE_SEGMENT_BYTES = 16 * 1024 * 1024;
const MPEG_TS_PEEK_BYTES = 564;
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate";
const DYNAMIC_SOURCE_PREFIX = "sports:";
const RETRYABLE_UPSTREAM_AUTH_STATUSES = new Set([401, 403, 410]);

type ResolveDynamicSourceFn = (
  sourceId: string,
  options?: { forceRefresh?: boolean },
) => Promise<ResolvedSportsStream | null>;

interface SharedAttemptError {
  responseStatus: number;
  upstreamStatus?: number;
  jsonError?: string;
}

interface SharedErrorBox {
  error: SharedAttemptError | null;
}

const activeAttemptErrorsByCache = new WeakMap<
  LiveStreamCache,
  Map<string, SharedErrorBox>
>();

function getActiveAttemptErrors(
  streamCache: LiveStreamCache,
): Map<string, SharedErrorBox> {
  let map = activeAttemptErrorsByCache.get(streamCache);
  if (!map) {
    map = new Map<string, SharedErrorBox>();
    activeAttemptErrorsByCache.set(streamCache, map);
  }
  return map;
}

function buildSharedErrorResponse(error: SharedAttemptError): NextResponse {
  if (error.jsonError) {
    return NextResponse.json(
      error.upstreamStatus !== undefined
        ? { error: error.jsonError, status: error.upstreamStatus }
        : { error: error.jsonError },
      { status: error.responseStatus },
    );
  }
  return new NextResponse(null, { status: error.responseStatus });
}

const liveAgent = new Agent({
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  connections: 100,
  connect: {
    rejectUnauthorized: false,
  },
});

export interface LiveStreamHandlerDeps {
  verifySession?: (req: NextRequest) => Promise<boolean>;
  getChannelById?: (channelId: string) => Promise<LiveChannel | null>;
  fetchFn?: typeof fetch;
  tokenSecret?: string;
  streamCache?: LiveStreamCache;
  resolveDynamicSource?: ResolveDynamicSourceFn;
}

async function resolveDynamicSourceSafe(
  resolveDynamicSource: ResolveDynamicSourceFn,
  sourceId: string,
  options?: { forceRefresh?: boolean },
): Promise<ResolvedSportsStream | null> {
  try {
    return await resolveDynamicSource(sourceId, options);
  } catch (error: unknown) {
    const details = error instanceof Error ? error.message : String(error);
    console.warn("[live-tv] Failed to resolve dynamic live source:", details);
    return null;
  }
}

function buildUpstreamHeaders(
  streamHeaders?: LiveStreamHeaders,
  rangeHeader?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    "user-agent": streamHeaders?.userAgent || BROWSER_UA,
  };
  if (streamHeaders?.referer) {
    headers.referer = streamHeaders.referer;
  }
  if (streamHeaders?.origin) {
    headers.origin = streamHeaders.origin;
  }
  if (rangeHeader) {
    headers.range = rangeHeader;
  }
  return headers;
}

function isHlsManifestText(body: string): boolean {
  return Boolean(body) && (body.includes("#EXTM3U") || body.includes("#EXT-X-"));
}

function isMpegUrlContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("mpegurl") || lower.includes("m3u");
}

function isBinaryStreamContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return (
    lower.includes("video/") ||
    lower.includes("audio/") ||
    lower.includes("application/octet-stream")
  );
}

function concatBytes(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function createAbortLinkedController(
  reqSignal: AbortSignal | undefined,
  timeoutMs: number,
): {
  controller: AbortController;
  clearConnectTimeout: () => void;
  cleanupAll: () => void;
} {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    controller.abort(new Error("Upstream live request timeout"));
  }, timeoutMs);

  const onReqAbort = () => controller.abort();
  reqSignal?.addEventListener("abort", onReqAbort);

  const clearConnectTimeout = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    controller,
    clearConnectTimeout,
    cleanupAll: () => {
      clearConnectTimeout();
      reqSignal?.removeEventListener("abort", onReqAbort);
    },
  };
}

function wrapPullStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  initialChunks: Uint8Array[] = [],
  onEnd?: () => void,
): ReadableStream<Uint8Array> {
  const queued = [...initialChunks];
  let ended = false;
  const finish = () => {
    if (!ended) {
      ended = true;
      onEnd?.();
    }
  };

  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (queued.length > 0) {
        const next = queued.shift();
        if (next) ctrl.enqueue(next);
        return;
      }

      try {
        const { done, value } = await reader.read();
        if (done) {
          finish();
          ctrl.close();
        } else if (value) {
          ctrl.enqueue(value);
        }
      } catch {
        finish();
        try {
          ctrl.close();
        } catch {
          // Stream already closed
        }
      }
    },
    cancel(reason) {
      finish();
      reader.cancel(reason).catch(() => undefined);
    },
  });
}

async function fetchLiveUpstream(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  useChromeTls = false,
): Promise<Response> {
  if (useChromeTls && fetchFn === fetch) {
    return chromeImpersonatedFetch(url, init);
  }
  const withDispatcher =
    fetchFn === fetch
      ? ({ ...init, dispatcher: liveAgent } as RequestInit & { dispatcher?: Agent })
      : init;
  return fetchFn(url, withDispatcher);
}

function buildRewrittenManifestResponse(
  manifestBody: string,
  effectiveUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  tokenSecret: string | undefined,
  dynamicSourceId?: string,
): NextResponse {
  const rewritten = rewriteLiveManifest(manifestBody, effectiveUrl, {
    headers: streamHeaders,
    secret: tokenSecret,
    dynamicSourceId,
  });
  return new NextResponse(rewritten, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      "X-Live-Stream-Format": "hls",
      "Cache-Control": NO_STORE_CACHE_CONTROL,
    },
  });
}

function buildSegmentHeaders(
  contentType: string,
  contentRange?: string | null,
  acceptRanges?: string | null,
): Headers {
  const headers = new Headers();
  headers.set("Content-Type", contentType || "video/mp2t");
  headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);
  if (contentRange) headers.set("Content-Range", contentRange);
  if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);
  return headers;
}

function buildCachedSegmentResponse(entry: CachedStreamEntry): NextResponse {
  const headers = buildSegmentHeaders(
    entry.contentType,
    entry.contentRange,
    entry.acceptRanges,
  );
  return new NextResponse(Buffer.from(entry.body), {
    status: entry.status,
    headers,
  });
}

async function fetchChannelOrManifestDirect(
  reqSignal: AbortSignal | undefined,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  tokenSecret: string | undefined,
  options: {
    allowMpegTs: boolean;
    probeOnly: boolean;
    rawMode?: boolean;
    dynamicSourceId?: string;
    mpegTsSignal?: AbortSignal;
  },
  onCacheableManifest?: (entry: Omit<CachedStreamEntry, "expiresAt">) => void,
  onUpstreamErrorStatus?: (status: number) => void,
): Promise<NextResponse> {
  const { controller, clearConnectTimeout, cleanupAll } =
    createAbortLinkedController(reqSignal, MANIFEST_TIMEOUT_MS);

  try {
    const upstreamRes = await fetchLiveUpstream(
      fetchFn,
      targetUrl,
      {
        headers: buildUpstreamHeaders(streamHeaders),
        signal: controller.signal,
        redirect: "follow",
        cache: "no-store",
      },
      Boolean(options.dynamicSourceId),
    );

    if (!upstreamRes.ok) {
      onUpstreamErrorStatus?.(upstreamRes.status);
      if (options.dynamicSourceId) {
        console.warn(
          `[live-tv:sports] Upstream returned HTTP ${upstreamRes.status} for ${options.dynamicSourceId} (url=${targetUrl})`,
        );
      }
      await upstreamRes.body?.cancel().catch(() => undefined);
      cleanupAll();
      return NextResponse.json(
        { error: "Upstream live stream error", status: upstreamRes.status },
        { status: 502 },
      );
    }

    const contentType = upstreamRes.headers.get("content-type");
    const binaryHint = isBinaryStreamContentType(contentType);

    if (!upstreamRes.body) {
      const buf = new Uint8Array(await upstreamRes.arrayBuffer());
      cleanupAll();
      if (options.allowMpegTs && isMpegTsBytes(buf)) {
        if (options.probeOnly) {
          return NextResponse.json(
            { format: "mpegts" },
            { headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } },
          );
        }
        return new NextResponse(buf, {
          status: 200,
          headers: {
            "Content-Type": "video/mp2t",
            "X-Live-Stream-Format": "mpegts",
            "Cache-Control": NO_STORE_CACHE_CONTROL,
          },
        });
      }

      const text = new TextDecoder().decode(buf);
      if (!isHlsManifestText(text)) {
        return NextResponse.json(
          { error: "Upstream did not return a valid HLS or MPEG-TS stream" },
          { status: 502 },
        );
      }
      if (options.probeOnly) {
        return NextResponse.json(
          { format: "hls" },
          { headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } },
        );
      }
      const effectiveUrl = upstreamRes.url || targetUrl;
      onCacheableManifest?.({
        body: buf,
        contentType: "application/vnd.apple.mpegurl",
        status: 200,
        effectiveUrl,
        streamHeaders,
      });
      return buildRewrittenManifestResponse(
        text,
        effectiveUrl,
        streamHeaders,
        tokenSecret,
        options.dynamicSourceId,
      );
    }

    const reader = upstreamRes.body.getReader();
    const initialChunks: Uint8Array[] = [];
    let totalBytes = 0;

    // Peek initial bytes to classify HLS manifest vs live raw MPEG-TS stream
    while (totalBytes < (binaryHint ? MPEG_TS_PEEK_BYTES : MAX_MANIFEST_BYTES)) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      initialChunks.push(value);
      totalBytes += value.byteLength;

      if (initialChunks.length === 1 || binaryHint) {
        const merged = concatBytes(initialChunks, totalBytes);
        if (options.allowMpegTs && isMpegTsBytes(merged)) {
          if (options.probeOnly) {
            await reader.cancel().catch(() => undefined);
            cleanupAll();
            return NextResponse.json(
              { format: "mpegts" },
              { headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } },
            );
          }

          // Clear connect timeout now; continuous stream stays open until client disconnects
          clearConnectTimeout();
          const mpegTsSignal = options.mpegTsSignal ?? reqSignal;
          if (mpegTsSignal?.aborted) {
            await reader.cancel().catch(() => undefined);
            cleanupAll();
            return new NextResponse(null, { status: 499 });
          }
          const onMpegTsAbort = () => controller.abort();
          if (mpegTsSignal && mpegTsSignal !== reqSignal) {
            mpegTsSignal.addEventListener("abort", onMpegTsAbort);
          }
          const cleanupMpegTs = () => {
            if (mpegTsSignal && mpegTsSignal !== reqSignal) {
              mpegTsSignal.removeEventListener("abort", onMpegTsAbort);
            }
            cleanupAll();
          };
          // Remux broadcast MPEG-TS audio/interlaced H.264 for browsers unless native rawMode=true
          const useAudioRemux =
            !options.rawMode && fetchFn === fetch && isFfmpegAvailable();
          const stream = useAudioRemux
            ? createMpegTsAudioRemuxStream(
                reader,
                initialChunks,
                mpegTsSignal,
                cleanupMpegTs,
              )
            : wrapPullStream(reader, initialChunks, cleanupMpegTs);
          return new NextResponse(stream, {
            status: 200,
            headers: {
              "Content-Type": "video/mp2t",
              "X-Live-Stream-Format": "mpegts",
              "Cache-Control": NO_STORE_CACHE_CONTROL,
            },
          });
        }

        if (binaryHint && totalBytes >= MPEG_TS_PEEK_BYTES) {
          await reader.cancel().catch(() => undefined);
          cleanupAll();
          return NextResponse.json(
            { error: "Upstream binary stream is not valid MPEG-TS" },
            { status: 502 },
          );
        }
      }

      if (!binaryHint && totalBytes >= 1024) {
        const sample = new TextDecoder().decode(concatBytes(initialChunks, totalBytes));
        if (!isHlsManifestText(sample)) {
          await reader.cancel().catch(() => undefined);
          cleanupAll();
          return NextResponse.json(
            { error: "Upstream did not return a valid HLS or MPEG-TS stream" },
            { status: 502 },
          );
        }
        if (options.probeOnly) {
          await reader.cancel().catch(() => undefined);
          cleanupAll();
          return NextResponse.json(
            { format: "hls" },
            { headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } },
          );
        }
      }
    }

    await reader.cancel().catch(() => undefined);
    cleanupAll();

    const fullBytes = concatBytes(initialChunks, totalBytes);
    const body = new TextDecoder().decode(fullBytes);
    if (!isHlsManifestText(body)) {
      return NextResponse.json(
        { error: "Upstream did not return a valid HLS or MPEG-TS stream" },
        { status: 502 },
      );
    }

    if (options.probeOnly) {
      return NextResponse.json(
        { format: "hls" },
        { headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } },
      );
    }

    const effectiveUrl = upstreamRes.url || targetUrl;
    onCacheableManifest?.({
      body: fullBytes,
      contentType: "application/vnd.apple.mpegurl",
      status: 200,
      effectiveUrl,
      streamHeaders,
    });
    return buildRewrittenManifestResponse(
      body,
      effectiveUrl,
      streamHeaders,
      tokenSecret,
      options.dynamicSourceId,
    );
  } catch (error: unknown) {
    cleanupAll();
    if (reqSignal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    const message = error instanceof Error ? error.message : String(error);
    console.warn("[live-tv] Failed to fetch live stream:", message);
    return NextResponse.json(
      { error: "Failed to fetch live stream" },
      { status: 504 },
    );
  }
}

async function proxyChannelOrManifest(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  tokenSecret: string | undefined,
  streamCache: LiveStreamCache,
  resolveDynamicSource: ResolveDynamicSourceFn,
  options: {
    allowMpegTs: boolean;
    probeOnly: boolean;
    rawMode?: boolean;
    dynamicSourceId?: string;
    retried?: boolean;
  },
): Promise<NextResponse> {
  if (req.signal?.aborted) {
    return new NextResponse(null, { status: 499 });
  }

  if (options.probeOnly) {
    let upstreamErrorStatus: number | null = null;
    const response = await fetchChannelOrManifestDirect(
      req.signal,
      targetUrl,
      streamHeaders,
      fetchFn,
      tokenSecret,
      options,
      undefined,
      (status) => {
        upstreamErrorStatus = status;
      },
    );
    if (
      upstreamErrorStatus !== null &&
      RETRYABLE_UPSTREAM_AUTH_STATUSES.has(upstreamErrorStatus) &&
      options.dynamicSourceId &&
      !options.retried
    ) {
      const refreshed = await resolveDynamicSourceSafe(
        resolveDynamicSource,
        options.dynamicSourceId,
        { forceRefresh: true },
      );
      if (!refreshed) {
        return response;
      }
      return proxyChannelOrManifest(
        req,
        refreshed.streamUrl,
        refreshed.headers,
        fetchFn,
        tokenSecret,
        streamCache,
        resolveDynamicSource,
        { ...options, retried: true },
      );
    }
    return response;
  }

  const cacheKey = buildStreamCacheKey(targetUrl, streamHeaders);
  const activeAttemptErrors = getActiveAttemptErrors(streamCache);
  let errorBox = activeAttemptErrors.get(cacheKey);
  if (!errorBox) {
    errorBox = { error: null };
    activeAttemptErrors.set(cacheKey, errorBox);
  }

  let directResponse: NextResponse | null = null;

  const cached = await streamCache.getOrFetch(cacheKey, "manifest", async () => {
    try {
      let cacheableEntry: Omit<CachedStreamEntry, "expiresAt"> | null = null;
      let upstreamErrorStatus: number | null = null;

      // Do not bind the shared in-flight manifest fetch to a single viewer's abort signal
      directResponse = await fetchChannelOrManifestDirect(
        undefined,
        targetUrl,
        streamHeaders,
        fetchFn,
        tokenSecret,
        { ...options, mpegTsSignal: req.signal },
        (entry) => {
          cacheableEntry = entry;
        },
        (status) => {
          upstreamErrorStatus = status;
        },
      );

      if (cacheableEntry) {
        return cacheableEntry;
      }

      if (
        upstreamErrorStatus !== null &&
        RETRYABLE_UPSTREAM_AUTH_STATUSES.has(upstreamErrorStatus) &&
        options.dynamicSourceId &&
        !options.retried
      ) {
        const refreshed = await resolveDynamicSourceSafe(
          resolveDynamicSource,
          options.dynamicSourceId,
          { forceRefresh: true },
        );
        if (!refreshed) {
          errorBox.error = {
            responseStatus: 502,
            upstreamStatus: upstreamErrorStatus,
            jsonError: "Upstream live stream error",
          };
          return null;
        }

        let retryCacheableEntry: Omit<CachedStreamEntry, "expiresAt"> | null = null;
        let retryErrorStatus: number | null = null;
        directResponse = await fetchChannelOrManifestDirect(
          undefined,
          refreshed.streamUrl,
          refreshed.headers,
          fetchFn,
          tokenSecret,
          {
            allowMpegTs: options.allowMpegTs,
            probeOnly: options.probeOnly,
            rawMode: options.rawMode,
            dynamicSourceId: options.dynamicSourceId,
            mpegTsSignal: req.signal,
          },
          (entry) => {
            retryCacheableEntry = entry;
          },
          (status) => {
            retryErrorStatus = status;
          },
        );

        if (retryCacheableEntry) {
          return retryCacheableEntry;
        }

        if (retryErrorStatus !== null) {
          errorBox.error = {
            responseStatus: 502,
            upstreamStatus: retryErrorStatus,
            jsonError: "Upstream live stream error",
          };
        } else if (directResponse.status >= 400) {
          errorBox.error = {
            responseStatus: directResponse.status,
            jsonError:
              directResponse.status === 504
                ? "Failed to fetch live stream"
                : "Upstream live stream error",
          };
        }
        return null;
      }

      if (upstreamErrorStatus !== null) {
        errorBox.error = {
          responseStatus: 502,
          upstreamStatus: upstreamErrorStatus,
          jsonError: "Upstream live stream error",
        };
      } else if (directResponse.status >= 400) {
        errorBox.error = {
          responseStatus: directResponse.status,
          jsonError:
            directResponse.status === 504
              ? "Failed to fetch live stream"
              : "Upstream live stream error",
        };
      }

      return null;
    } finally {
      if (activeAttemptErrors.get(cacheKey) === errorBox) {
        activeAttemptErrors.delete(cacheKey);
      }
    }
  });

  if (cached) {
    if (activeAttemptErrors.get(cacheKey) === errorBox) {
      activeAttemptErrors.delete(cacheKey);
    }
    if (req.signal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    const manifestBody = new TextDecoder().decode(cached.body);
    return buildRewrittenManifestResponse(
      manifestBody,
      cached.effectiveUrl,
      cached.streamHeaders ?? streamHeaders,
      tokenSecret,
      options.dynamicSourceId,
    );
  }

  if (req.signal?.aborted) {
    const discarded = directResponse as NextResponse | null;
    await discarded?.body?.cancel().catch(() => undefined);
    return new NextResponse(null, { status: 499 });
  }

  if (directResponse) {
    return directResponse;
  }

  if (errorBox.error) {
    return buildSharedErrorResponse(errorBox.error);
  }

  return fetchChannelOrManifestDirect(
    req.signal,
    targetUrl,
    streamHeaders,
    fetchFn,
    tokenSecret,
    options,
  );
}

async function fetchUpstreamSegmentWithRetry(
  reqSignal: AbortSignal | undefined,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  rangeHeader: string | null,
  fetchFn: typeof fetch,
  useChromeTls = false,
): Promise<{ response: Response | null; aborted: boolean; lastError: unknown }> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= 1; attempt += 1) {
    if (reqSignal?.aborted) {
      return { response: null, aborted: true, lastError: null };
    }

    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, SEGMENT_RETRY_DELAY_MS));
    }

    const { controller, cleanupAll } = createAbortLinkedController(
      reqSignal,
      SEGMENT_TIMEOUT_MS,
    );

    try {
      const res = await fetchLiveUpstream(
        fetchFn,
        targetUrl,
        {
          headers: buildUpstreamHeaders(streamHeaders, rangeHeader),
          signal: controller.signal,
          redirect: "follow",
          cache: "no-store",
        },
        useChromeTls,
      );

      if (res.ok || res.status === 206) {
        return { response: res, aborted: false, lastError: null };
      }

      if (res.status >= 500 && attempt === 0) {
        await res.body?.cancel().catch(() => undefined);
        lastError = new Error(`Upstream segment returned ${res.status}`);
        continue;
      }

      return { response: res, aborted: false, lastError: null };
    } catch (error: unknown) {
      if (reqSignal?.aborted) {
        return { response: null, aborted: true, lastError: null };
      }
      lastError = error;
    } finally {
      cleanupAll();
    }
  }

  return { response: null, aborted: false, lastError };
}

async function fetchSegmentDirect(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  rangeHeader: string | null,
  fetchFn: typeof fetch,
  tokenSecret: string | undefined,
  dynamicSourceId?: string,
): Promise<NextResponse> {
  const { response: upstreamRes, aborted, lastError } =
    await fetchUpstreamSegmentWithRetry(
      req.signal,
      targetUrl,
      streamHeaders,
      rangeHeader,
      fetchFn,
      Boolean(dynamicSourceId),
    );

  if (aborted) {
    return new NextResponse(null, { status: 499 });
  }

  if (!upstreamRes) {
    const details = lastError instanceof Error ? lastError.message : String(lastError);
    console.warn("[live-tv] Failed to fetch live segment:", details);
    return NextResponse.json(
      { error: "Failed to fetch live segment" },
      { status: 502 },
    );
  }

  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    await upstreamRes.body?.cancel().catch(() => undefined);
    return new NextResponse(null, { status: upstreamRes.status });
  }

  const upstreamContentType = upstreamRes.headers.get("content-type");
  if (isMpegUrlContentType(upstreamContentType)) {
    const manifestBody = await upstreamRes.text();
    if (!isHlsManifestText(manifestBody)) {
      return NextResponse.json(
        { error: "Upstream did not return a valid HLS manifest" },
        { status: 502 },
      );
    }
    const effectiveUrl = upstreamRes.url || targetUrl;
    return buildRewrittenManifestResponse(
      manifestBody,
      effectiveUrl,
      streamHeaders,
      tokenSecret,
      dynamicSourceId,
    );
  }

  const contentRange = upstreamRes.headers.get("content-range");
  const acceptRanges = upstreamRes.headers.get("accept-ranges");
  const normalizedDirectType =
    !upstreamContentType || upstreamContentType.toLowerCase().startsWith("image/")
      ? "video/mp2t"
      : upstreamContentType;
  const headers = buildSegmentHeaders(
    normalizedDirectType,
    contentRange,
    acceptRanges,
  );
  const status = upstreamRes.status === 206 && !contentRange ? 200 : upstreamRes.status;
  const stream = upstreamRes.body
    ? wrapPullStream(upstreamRes.body.getReader())
    : null;
  return new NextResponse(stream, { status, headers });
}

async function proxySegment(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  streamCache: LiveStreamCache,
  resolveDynamicSource: ResolveDynamicSourceFn,
  tokenSecret?: string,
  options: { dynamicSourceId?: string; retried?: boolean } = {},
): Promise<NextResponse> {
  if (req.signal?.aborted) {
    return new NextResponse(null, { status: 499 });
  }

  const rangeHeader = req.headers.get("range");
  const cacheKey = buildStreamCacheKey(targetUrl, streamHeaders, rangeHeader);
  const activeAttemptErrors = getActiveAttemptErrors(streamCache);
  let errorBox = activeAttemptErrors.get(cacheKey);
  if (!errorBox) {
    errorBox = { error: null };
    activeAttemptErrors.set(cacheKey, errorBox);
  }

  let directResponse: NextResponse | null = null;

  let cached: CachedStreamEntry | null;
  try {
    cached = await streamCache.getOrFetch(cacheKey, "segment", async () => {
      try {
        let effectiveHeaders = streamHeaders;
        // Do not bind the shared in-flight fetch to a single viewer's abort signal
        const initialOutcome = await fetchUpstreamSegmentWithRetry(
          undefined,
          targetUrl,
          effectiveHeaders,
          rangeHeader,
          fetchFn,
          Boolean(options.dynamicSourceId),
        );
        let upstreamRes = initialOutcome.response;
        const { lastError } = initialOutcome;

        if (!upstreamRes) {
          const details = lastError instanceof Error ? lastError.message : String(lastError);
          console.warn("[live-tv] Failed to fetch live segment:", details);
          errorBox.error = {
            responseStatus: 502,
            jsonError: "Failed to fetch live segment",
          };
          directResponse = buildSharedErrorResponse(errorBox.error);
          return null;
        }

        if (!upstreamRes.ok && upstreamRes.status !== 206) {
          const failedStatus = upstreamRes.status;
          await upstreamRes.body?.cancel().catch(() => undefined);

          if (
            RETRYABLE_UPSTREAM_AUTH_STATUSES.has(failedStatus) &&
            options.dynamicSourceId &&
            !options.retried
          ) {
            const refreshed = await resolveDynamicSourceSafe(
              resolveDynamicSource,
              options.dynamicSourceId,
              { forceRefresh: true },
            );
            if (!refreshed) {
              errorBox.error = {
                responseStatus: 502,
                upstreamStatus: failedStatus,
                jsonError: "Upstream live stream error",
              };
              directResponse = buildSharedErrorResponse(errorBox.error);
              return null;
            }

            effectiveHeaders = refreshed.headers;
            const retryOutcome = await fetchUpstreamSegmentWithRetry(
              undefined,
              targetUrl,
              effectiveHeaders,
              rangeHeader,
              fetchFn,
              Boolean(options.dynamicSourceId),
            );
            if (!retryOutcome.response) {
              const details =
                retryOutcome.lastError instanceof Error
                  ? retryOutcome.lastError.message
                  : String(retryOutcome.lastError);
              console.warn("[live-tv] Failed to fetch live segment:", details);
              errorBox.error = {
                responseStatus: 502,
                jsonError: "Failed to fetch live segment",
              };
              directResponse = buildSharedErrorResponse(errorBox.error);
              return null;
            }
            if (!retryOutcome.response.ok && retryOutcome.response.status !== 206) {
              const retryStatus = retryOutcome.response.status;
              await retryOutcome.response.body?.cancel().catch(() => undefined);
              errorBox.error = RETRYABLE_UPSTREAM_AUTH_STATUSES.has(retryStatus)
                ? {
                    responseStatus: 502,
                    upstreamStatus: retryStatus,
                    jsonError: "Upstream live stream error",
                  }
                : { responseStatus: retryStatus };
              directResponse = buildSharedErrorResponse(errorBox.error);
              return null;
            }
            upstreamRes = retryOutcome.response;
          } else {
            errorBox.error =
              options.retried && RETRYABLE_UPSTREAM_AUTH_STATUSES.has(failedStatus)
                ? {
                    responseStatus: 502,
                    upstreamStatus: failedStatus,
                    jsonError: "Upstream live stream error",
                  }
                : { responseStatus: failedStatus };
            directResponse = buildSharedErrorResponse(errorBox.error);
            return null;
          }
        }

        const upstreamContentType = upstreamRes.headers.get("content-type") || "video/mp2t";
        const contentRange = upstreamRes.headers.get("content-range");
        const acceptRanges = upstreamRes.headers.get("accept-ranges");
        const effectiveUrl = upstreamRes.url || targetUrl;
        const status = upstreamRes.status === 206 && !contentRange ? 200 : upstreamRes.status;

        if (isMpegUrlContentType(upstreamContentType)) {
          const manifestBody = await upstreamRes.text();
          if (!isHlsManifestText(manifestBody)) {
            errorBox.error = {
              responseStatus: 502,
              jsonError: "Upstream did not return a valid HLS manifest",
            };
            directResponse = buildSharedErrorResponse(errorBox.error);
            return null;
          }
          directResponse = buildRewrittenManifestResponse(
            manifestBody,
            effectiveUrl,
            effectiveHeaders,
            tokenSecret,
            options.dynamicSourceId,
          );
          // Never cache live HLS sub-manifests under the 12 s segment TTL
          return null;
        }

        const declaredLength = Number(upstreamRes.headers.get("content-length"));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_CACHEABLE_SEGMENT_BYTES) {
          const headers = buildSegmentHeaders(upstreamContentType, contentRange, acceptRanges);
          const stream = upstreamRes.body
            ? wrapPullStream(upstreamRes.body.getReader())
            : null;
          directResponse = new NextResponse(stream, { status, headers });
          return null;
        }

        let body: Uint8Array;
        if (!upstreamRes.body) {
          body = new Uint8Array(await upstreamRes.arrayBuffer());
        } else {
          const reader = upstreamRes.body.getReader();
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            chunks.push(value);
            totalBytes += value.byteLength;

            if (totalBytes > MAX_CACHEABLE_SEGMENT_BYTES) {
              const headers = buildSegmentHeaders(
                upstreamContentType,
                contentRange,
                acceptRanges,
              );
              directResponse = new NextResponse(wrapPullStream(reader, chunks), {
                status,
                headers,
              });
              return null;
            }
          }

          body = concatBytes(chunks, totalBytes);
        }

        const normalizedBody = normalizeDisguisedSegment(body);
        if (normalizedBody === null) {
          console.warn(
            `[live-tv] Hollow disguised image segment (${body.byteLength} bytes) for ${targetUrl}`,
          );
          errorBox.error = {
            responseStatus: 502,
            jsonError: "Upstream returned hollow disguised image segment",
          };
          directResponse = buildSharedErrorResponse(errorBox.error);
          return null;
        }

        const normalizedContentType = upstreamContentType
          .toLowerCase()
          .startsWith("image/")
          ? "video/mp2t"
          : upstreamContentType;

        return {
          body: normalizedBody,
          contentType: normalizedContentType,
          status,
          effectiveUrl,
          streamHeaders: effectiveHeaders,
          contentRange: contentRange ?? undefined,
          acceptRanges: acceptRanges ?? undefined,
        };
      } finally {
        if (activeAttemptErrors.get(cacheKey) === errorBox) {
          activeAttemptErrors.delete(cacheKey);
        }
      }
    });
  } catch (error: unknown) {
    if (activeAttemptErrors.get(cacheKey) === errorBox) {
      activeAttemptErrors.delete(cacheKey);
    }
    if (req.signal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    const details = error instanceof Error ? error.message : String(error);
    console.warn("[live-tv] Failed to read live segment body:", details);
    return NextResponse.json(
      { error: "Failed to fetch live segment" },
      { status: 502 },
    );
  }

  if (cached) {
    if (activeAttemptErrors.get(cacheKey) === errorBox) {
      activeAttemptErrors.delete(cacheKey);
    }
    if (req.signal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    return buildCachedSegmentResponse(cached);
  }

  if (req.signal?.aborted) {
    const discarded = directResponse as NextResponse | null;
    await discarded?.body?.cancel().catch(() => undefined);
    return new NextResponse(null, { status: 499 });
  }

  if (directResponse) {
    return directResponse;
  }

  if (errorBox.error) {
    return buildSharedErrorResponse(errorBox.error);
  }

  return fetchSegmentDirect(
    req,
    targetUrl,
    streamHeaders,
    rangeHeader,
    fetchFn,
    tokenSecret,
    options.dynamicSourceId,
  );
}

export function createLiveStreamGetHandler(
  deps: LiveStreamHandlerDeps = {},
): (req: NextRequest) => Promise<NextResponse> {
  const verifySession = deps.verifySession ?? verifyLiveSession;
  const getChannelById =
    deps.getChannelById ?? ((id) => liveCatalogService.getChannelById(id));
  const fetchFn = deps.fetchFn ?? fetch;
  const tokenSecret = deps.tokenSecret;
  const streamCache =
    deps.streamCache ?? (deps.fetchFn ? new LiveStreamCache() : defaultLiveStreamCache);
  const resolveDynamicSource: ResolveDynamicSourceFn =
    deps.resolveDynamicSource ??
    ((id, opts) => sportsLiveService.resolveSourceById(id, opts));

  return async function GET(req: NextRequest): Promise<NextResponse> {
    const tokenParam = req.nextUrl.searchParams.get("t");
    const kindParam = req.nextUrl.searchParams.get("kind");
    const channelId = req.nextUrl.searchParams.get("channelId");
    const probeOnly = req.nextUrl.searchParams.get("probe") === "1";
    const rawMode = req.nextUrl.searchParams.get("raw") === "1";

    if (tokenParam) {
      const payload = openLiveToken(tokenParam, { secret: tokenSecret });
      if (!payload) {
        return NextResponse.json(
          { error: "Invalid or expired live stream token" },
          { status: 403 },
        );
      }

      if (kindParam === "entry") {
        if (payload.dynamicSourceId && !payload.url) {
          const resolved = await resolveDynamicSourceSafe(
            resolveDynamicSource,
            payload.dynamicSourceId,
          );
          if (!resolved) {
            return NextResponse.json(
              { error: "Dynamic live stream unavailable" },
              { status: 502 },
            );
          }
          return proxyChannelOrManifest(
            req,
            resolved.streamUrl,
            resolved.headers,
            fetchFn,
            tokenSecret,
            streamCache,
            resolveDynamicSource,
            {
              allowMpegTs: true,
              probeOnly,
              rawMode,
              dynamicSourceId: payload.dynamicSourceId,
            },
          );
        }

        if (!payload.url) {
          return NextResponse.json(
            { error: "Invalid or expired live stream token" },
            { status: 403 },
          );
        }

        return proxyChannelOrManifest(
          req,
          payload.url,
          payload.headers,
          fetchFn,
          tokenSecret,
          streamCache,
          resolveDynamicSource,
          {
            allowMpegTs: true,
            probeOnly,
            rawMode,
            dynamicSourceId: payload.dynamicSourceId,
          },
        );
      }

      if (!payload.url) {
        return NextResponse.json(
          { error: "Invalid or expired live stream token" },
          { status: 403 },
        );
      }

      if (kindParam === "manifest") {
        return proxyChannelOrManifest(
          req,
          payload.url,
          payload.headers,
          fetchFn,
          tokenSecret,
          streamCache,
          resolveDynamicSource,
          {
            allowMpegTs: false,
            probeOnly: false,
            rawMode: false,
            dynamicSourceId: payload.dynamicSourceId,
          },
        );
      }

      return proxySegment(
        req,
        payload.url,
        payload.headers,
        fetchFn,
        streamCache,
        resolveDynamicSource,
        tokenSecret,
        { dynamicSourceId: payload.dynamicSourceId },
      );
    }

    if (!channelId) {
      return NextResponse.json(
        { error: "Missing 'channelId' or 't' parameter" },
        { status: 400 },
      );
    }

    const isAuthenticated = await verifySession(req);
    if (!isAuthenticated) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const channel = await getChannelById(channelId);
    if (!channel) {
      return NextResponse.json({ error: "Channel not found" }, { status: 404 });
    }

    const isDynamicChannel =
      channel.isDynamic === true || channel.id.startsWith(DYNAMIC_SOURCE_PREFIX);
    if (isDynamicChannel) {
      const resolved = await resolveDynamicSourceSafe(resolveDynamicSource, channel.id);
      if (!resolved) {
        return NextResponse.json(
          { error: "Dynamic live stream unavailable" },
          { status: 502 },
        );
      }
      return proxyChannelOrManifest(
        req,
        resolved.streamUrl,
        resolved.headers,
        fetchFn,
        tokenSecret,
        streamCache,
        resolveDynamicSource,
        {
          allowMpegTs: true,
          probeOnly,
          rawMode,
          dynamicSourceId: channel.id,
        },
      );
    }

    return proxyChannelOrManifest(
      req,
      channel.streamUrl,
      channel.headers,
      fetchFn,
      tokenSecret,
      streamCache,
      resolveDynamicSource,
      { allowMpegTs: true, probeOnly, rawMode },
    );
  };
}
