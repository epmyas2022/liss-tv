import { NextRequest, NextResponse } from "next/server";
import { Agent } from "undici";
import { verifyLiveSession } from "@/lib/live-tv/auth";
import { liveCatalogService } from "@/lib/live-tv/catalog.service";
import { rewriteLiveManifest } from "@/lib/live-tv/manifest-rewriter";
import { openLiveToken } from "@/lib/live-tv/token";
import type { LiveChannel, LiveStreamHeaders } from "@/lib/live-tv/types";
import { BROWSER_UA } from "@/utils/browser";

const MANIFEST_TIMEOUT_MS = 10_000;
const SEGMENT_TIMEOUT_MS = 12_000;
const SEGMENT_RETRY_DELAY_MS = 300;
const MAX_MANIFEST_BYTES = 512 * 1024;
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

function createAbortLinkedController(
  reqSignal: AbortSignal | undefined,
  timeoutMs: number,
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error("Upstream live request timeout"));
  }, timeoutMs);

  const onReqAbort = () => controller.abort();
  reqSignal?.addEventListener("abort", onReqAbort);

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      reqSignal?.removeEventListener("abort", onReqAbort);
    },
  };
}

function wrapPullStream(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  const reader = body.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          ctrl.close();
        } else if (value) {
          ctrl.enqueue(value);
        }
      } catch {
        try {
          ctrl.close();
        } catch {
          // Stream already closed
        }
      }
    },
    cancel(reason) {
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

function isBinaryStreamContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return (
    lower.includes("video/") ||
    lower.includes("audio/") ||
    lower.includes("application/octet-stream")
  );
}

async function readManifestCapped(res: Response): Promise<string | null> {
  if (isBinaryStreamContentType(res.headers.get("content-type"))) {
    await res.body?.cancel().catch(() => undefined);
    return null;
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
        if (totalBytes >= 1024 && !isHlsManifestText(collected)) {
          return null;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  return collected + decoder.decode();
}

async function proxyManifest(
  req: NextRequest,
  targetUrl: string,
  streamHeaders: LiveStreamHeaders | undefined,
  fetchFn: typeof fetch,
  tokenSecret?: string,
): Promise<NextResponse> {
  const { controller, cleanup } = createAbortLinkedController(
    req.signal,
    MANIFEST_TIMEOUT_MS,
  );

  try {
    const upstreamRes = await fetchLiveUpstream(fetchFn, targetUrl, {
      headers: buildUpstreamHeaders(streamHeaders),
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
    });

    if (!upstreamRes.ok) {
      await upstreamRes.body?.cancel().catch(() => undefined);
      return NextResponse.json(
        { error: "Upstream live manifest error", status: upstreamRes.status },
        { status: 502 },
      );
    }

    const body = await readManifestCapped(upstreamRes);
    if (!body || !isHlsManifestText(body)) {
      return NextResponse.json(
        { error: "Upstream did not return a valid HLS manifest" },
        { status: 502 },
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
        "Cache-Control": NO_STORE_CACHE_CONTROL,
      },
    });
  } catch (error: unknown) {
    if (req.signal?.aborted) {
      return new NextResponse(null, { status: 499 });
    }
    const message = error instanceof Error ? error.message : String(error);
    console.warn("[live-tv] Failed to fetch live manifest:", message);
    return NextResponse.json(
      { error: "Failed to fetch live manifest" },
      { status: 504 },
    );
  } finally {
    cleanup();
  }
}

function isMpegUrlContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const lower = contentType.toLowerCase();
  return lower.includes("mpegurl") || lower.includes("m3u");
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

    const { controller, cleanup } = createAbortLinkedController(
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
      cleanup();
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
  return new NextResponse(wrapPullStream(upstreamRes.body), {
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

    if (tokenParam) {
      const payload = openLiveToken(tokenParam, { secret: tokenSecret });
      if (!payload) {
        return NextResponse.json(
          { error: "Invalid or expired live stream token" },
          { status: 403 },
        );
      }

      if (kindParam === "manifest") {
        return proxyManifest(req, payload.url, payload.headers, fetchFn, tokenSecret);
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

    return proxyManifest(req, channel.streamUrl, channel.headers, fetchFn, tokenSecret);
  };
}
