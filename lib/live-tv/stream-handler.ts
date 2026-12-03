import { NextRequest, NextResponse } from "next/server";
import { Agent } from "undici";
import { verifyLiveSession } from "@/lib/live-tv/auth";
import { liveCatalogService } from "@/lib/live-tv/catalog.service";
import { rewriteLiveManifest } from "@/lib/live-tv/manifest-rewriter";
import {
  createMpegTsAudioRemuxStream,
  isFfmpegAvailable,
  isMpegTsBytes,
} from "@/lib/live-tv/mpegts";
import { openLiveToken } from "@/lib/live-tv/token";
import type { LiveChannel, LiveStreamHeaders } from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";

const MANIFEST_TIMEOUT_MS = 10_000;
const SEGMENT_TIMEOUT_MS = 12_000;
const SEGMENT_RETRY_DELAY_MS = 300;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MPEG_TS_PEEK_BYTES = 564;
const NO_STORE_CACHE_CONTROL = "no-store, no-cache, must-revalidate";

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
): Promise<Response> {
  const withDispatcher =
    fetchFn === fetch
      ? ({ ...init, dispatcher: liveAgent } as RequestInit & { dispatcher?: Agent })
      : init;
  return fetchFn(url, withDispatcher);
}

async function proxyChannelOrManifest(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  tokenSecret: string | undefined,
  options: { allowMpegTs: boolean; probeOnly: boolean; rawMode?: boolean },
): Promise<NextResponse> {
  const { controller, clearConnectTimeout, cleanupAll } =
    createAbortLinkedController(req.signal, MANIFEST_TIMEOUT_MS);

  try {
    const upstreamRes = await fetchLiveUpstream(fetchFn, targetUrl, {
      headers: buildUpstreamHeaders(streamHeaders),
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
    });

    if (!upstreamRes.ok) {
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
      const rewritten = rewriteLiveManifest(text, upstreamRes.url || targetUrl, {
        headers: streamHeaders,
        secret: tokenSecret,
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
          // Remux broadcast MPEG-TS audio/interlaced H.264 for browsers unless native rawMode=true
          const useAudioRemux =
            !options.rawMode && fetchFn === fetch && isFfmpegAvailable();
          const stream = useAudioRemux
            ? createMpegTsAudioRemuxStream(
                reader,
                initialChunks,
                req.signal,
                cleanupAll,
              )
            : wrapPullStream(reader, initialChunks, cleanupAll);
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
    const rewritten = rewriteLiveManifest(body, effectiveUrl, {
      headers: streamHeaders,
      secret: tokenSecret,
    });

    return new NextResponse(rewritten, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl",
        "X-Live-Stream-Format": "hls",
        "Cache-Control": NO_STORE_CACHE_CONTROL,
      },
    });
  } catch (error: unknown) {
    cleanupAll();
    if (req.signal?.aborted) {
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

async function proxySegment(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  tokenSecret?: string,
): Promise<NextResponse> {
  const rangeHeader = req.headers.get("range");
  let upstreamRes: Response | null = null;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= 1; attempt += 1) {
    if (req.signal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }

    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, SEGMENT_RETRY_DELAY_MS));
    }

    const { controller, cleanupAll } = createAbortLinkedController(
      req.signal,
      SEGMENT_TIMEOUT_MS,
    );

    try {
      const res = await fetchLiveUpstream(fetchFn, targetUrl, {
        headers: buildUpstreamHeaders(streamHeaders, rangeHeader),
        signal: controller.signal,
        redirect: "follow",
        cache: "no-store",
      });

      if (res.ok || res.status === 206) {
        upstreamRes = res;
        break;
      }

      if (res.status >= 500 && attempt === 0) {
        await res.body?.cancel().catch(() => undefined);
        lastError = new Error(`Upstream segment returned ${res.status}`);
        continue;
      }

      upstreamRes = res;
      break;
    } catch (error: unknown) {
      if (req.signal?.aborted) {
        return new NextResponse(null, { status: 499 });
      }
      lastError = error;
    } finally {
      cleanupAll();
    }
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
    const rewritten = rewriteLiveManifest(manifestBody, effectiveUrl, {
      headers: streamHeaders,
      secret: tokenSecret,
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

  const headers = new Headers();
  headers.set("Content-Type", upstreamContentType || "video/mp2t");
  headers.set("Cache-Control", NO_STORE_CACHE_CONTROL);

  const contentRange = upstreamRes.headers.get("content-range");
  const acceptRanges = upstreamRes.headers.get("accept-ranges");
  if (contentRange) headers.set("Content-Range", contentRange);
  if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);

  const status = upstreamRes.status === 206 && !contentRange ? 200 : upstreamRes.status;
  const stream = upstreamRes.body
    ? wrapPullStream(upstreamRes.body.getReader())
    : null;
  return new NextResponse(stream, {
    status,
    headers,
  });
}

export function createLiveStreamGetHandler(
  deps: LiveStreamHandlerDeps = {},
): (req: NextRequest) => Promise<NextResponse> {
  const verifySession = deps.verifySession ?? verifyLiveSession;
  const getChannelById =
    deps.getChannelById ?? ((id) => liveCatalogService.getChannelById(id));
  const fetchFn = deps.fetchFn ?? fetch;
  const tokenSecret = deps.tokenSecret;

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
        return proxyChannelOrManifest(
          req,
          payload.url,
          payload.headers,
          fetchFn,
          tokenSecret,
          { allowMpegTs: true, probeOnly, rawMode },
        );
      }

      if (kindParam === "manifest") {
        return proxyChannelOrManifest(
          req,
          payload.url,
          payload.headers,
          fetchFn,
          tokenSecret,
          { allowMpegTs: false, probeOnly: false, rawMode: false },
        );
      }
      return proxySegment(req, payload.url, payload.headers, fetchFn, tokenSecret);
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

    return proxyChannelOrManifest(
      req,
      channel.streamUrl,
      channel.headers,
      fetchFn,
      tokenSecret,
      { allowMpegTs: true, probeOnly, rawMode },
    );
  };
}
