import { BROWSER_UA, createStickySession } from "@/utils/browser";
import { isProxyEnabled } from "@/utils/proxy";
import {
  isManifestUri,
  resolveManifestRewriteContext,
  rewriteManifest,
} from "@/utils/m3u8";
import {
  buildSegmentResponseInit,
  fetchParallelRangeSegment,
  fetchValidatedSegment,
  isOkRuCdn,
  isOkRuReferer,
  isThirdPartyPublicCdn,
  OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
} from "@/utils/m3u8-segment";
import {
  getManifest,
  saveManifest,
  getManifestAppUrl,
} from "@/services/minio.service";
import { persistManifestStoreEntry } from "@/services/stream-cache.service";
import got from "got";
import { NextRequest, NextResponse } from "next/server";
import { Agent } from "undici";

// High-performance connection pool with aggressive keep-alive for video segments
const segmentAgent = new Agent({
  keepAliveTimeout: 30000,
  keepAliveMaxTimeout: 60000,
  connections: 150,
  pipelining: 1,
  connect: {
    rejectUnauthorized: false,
  },
});

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get("url");
  const pathParam = req.nextUrl.searchParams.get("path");

  // 1. Si viene pathParam, buscar primero si ya está almacenado en MinIO
  if (pathParam) {
    try {
      const storedManifest = await getManifest(pathParam);
      if (storedManifest) {
        try {
          persistManifestStoreEntry(pathParam, getManifestAppUrl(pathParam));
        } catch {}

        return new NextResponse(storedManifest, {
          status: 200,
          headers: {
            "Content-Type": "application/vnd.apple.mpegurl",
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "public, max-age=86400",
          },
        });
      }
    } catch (err) {
      console.warn(`[MinIO] Failed to retrieve manifest for ${pathParam}:`, err);
    }
  }

  // 2. Si no hay manifest guardado y no se proporcionó URL, devolver error
  if (!url) {
    if (pathParam) {
      return NextResponse.json(
        { error: `Manifest not found in storage for '${pathParam}' and no 'url' provided` },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Missing 'url' or 'path' parameter" },
      { status: 400 },
    );
  }

  const isManifestUrl =
    isManifestUri(url) ||
    req.nextUrl.searchParams.get("manifest") === "true";
  const refererParam = req.nextUrl.searchParams.get("referer");
  const isOkRuHost = isOkRuCdn(url) || isOkRuReferer(refererParam);
  const directSegmentsParam =
    req.nextUrl.searchParams.get("directSegments") === "true";

  // Determine upstream referer: honor explicit parameter or fallback to resource origin
  let effectiveReferer = refererParam || undefined;
  if (!effectiveReferer) {
    try {
      effectiveReferer = `${new URL(url).origin}/`;
    } catch {
      effectiveReferer = undefined;
    }
  }

  let effectiveOrigin: string | undefined;
  if (effectiveReferer) {
    try {
      effectiveOrigin = new URL(effectiveReferer).origin;
    } catch {
      effectiveOrigin = undefined;
    }
  }

  try {
    // ------------------------------------------------------------------
    // MANIFEST path — fetch via sticky proxy, rewrite, return as text.
    // The proxy is used HERE and nowhere else, so segment bandwidth
    // never touches the proxy.
    // ------------------------------------------------------------------
    if (isManifestUrl) {
      let body: string | null = null;
      let resolvedManifestUrl = url;

      // 1. First attempt with native fetch (modern Undici TLS fingerprint to bypass CDN TLS blocks like Fastream/Acek)
      try {
        const fetchHeaders: Record<string, string> = {
          "user-agent": BROWSER_UA,
          ...(effectiveReferer ? { referer: effectiveReferer } : {}),
          ...(effectiveOrigin ? { origin: effectiveOrigin } : {}),
        };
        const fetchRes = await fetch(url, {
          headers: fetchHeaders,
          signal: AbortSignal.timeout(
            isOkRuHost ? OKRU_SEGMENT_CONNECT_TIMEOUT_MS : 5000,
          ),
        });
        if (fetchRes.ok) {
          body = await fetchRes.text();
          if (fetchRes.url) {
            resolvedManifestUrl = fetchRes.url;
          }
        }
      } catch {
        // Fallback to got if native fetch threw a network error or timed out
      }

      // 2. Fallback to got with sticky proxy session if native fetch didn't succeed
      if (!body) {
        try {
          const { agent } = isProxyEnabled()
            ? createStickySession()
            : { agent: undefined };

          const manifestRes = await got(url, {
            headers: {
              "user-agent": BROWSER_UA,
              ...(effectiveReferer ? { referer: effectiveReferer } : {}),
              ...(effectiveOrigin ? { origin: effectiveOrigin } : {}),
            },
            throwHttpErrors: false,
            retry: { limit: 0 },
            timeout: { request: 5000 },
            https: { rejectUnauthorized: false },
            ...(agent ? { agent: { https: agent, http: agent } } : {}),
          });

          if (manifestRes.statusCode >= 400) {
            return NextResponse.json(
              { error: "Upstream manifest error", status: manifestRes.statusCode },
              { status: 502 },
            );
          }

          body = manifestRes.body;
          if (manifestRes.url) {
            resolvedManifestUrl = manifestRes.url;
          }
        } catch {
          return NextResponse.json(
            { error: "Upstream manifest timeout or connection error" },
            { status: 504 },
          );
        }
      }

      if (
        !body ||
        body.includes("aviso.mp4") ||
        (!body.includes("#EXTM3U") && !body.includes("#EXT-X-"))
      ) {
        return NextResponse.json(
          { error: "Upstream did not return a valid HLS manifest" },
          { status: 502 },
        );
      }

      const origin = process.env.APP_URL;
      const appOrigin = origin || (req.nextUrl.origin.includes("0.0.0.0") ? "" : req.nextUrl.origin);
      const rewriteCtx = resolveManifestRewriteContext({
        requestedUrl: url,
        finalUrl: resolvedManifestUrl,
        explicitReferer: refererParam,
      });
      const rewrittenBody = rewriteManifest(body, rewriteCtx.manifestUrl, {
        baseOrigin: appOrigin,
        directSegments: directSegmentsParam,
        referer: rewriteCtx.referer,
      });

      // Si viene el pathParam, guardar la versión reescrita en MinIO en background y actualizar SQLite
      if (pathParam) {
        void saveManifest(pathParam, rewrittenBody)
          .then((savedAppUrl) => {
            try {
              persistManifestStoreEntry(pathParam, savedAppUrl);
            } catch {}
          })
          .catch((err) => {
            console.warn(`[MinIO] Background save failed for ${pathParam}:`, err);
          });
      }

      return new NextResponse(rewrittenBody, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=60",
        },
      });
    }

    // ------------------------------------------------------------------
    // SEGMENT path — stream directly with native fetch, no proxy.
    // ------------------------------------------------------------------
    const omitUpstreamReferer = isThirdPartyPublicCdn(url);

    const segmentHeaders: Record<string, string> = {
      "user-agent": BROWSER_UA,
      "accept-encoding": "identity",
      ...(effectiveReferer && !omitUpstreamReferer
        ? {
            referer: effectiveReferer,
            ...(effectiveOrigin ? { origin: effectiveOrigin } : {}),
          }
        : {}),
    };

    const rangeHeader = req.headers.get("range");
    if (rangeHeader) {
      segmentHeaders["range"] = rangeHeader;
    }

    let result =
      isOkRuHost && !rangeHeader
        ? await fetchParallelRangeSegment({
            url,
            headers: segmentHeaders,
            signal: req.signal,
            dispatcher: segmentAgent,
            connectTimeoutMs: OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
            bodyTimeoutMs: OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
          })
        : null;

    if (!result) {
      result = await fetchValidatedSegment({
        url,
        headers: segmentHeaders,
        signal: req.signal,
        dispatcher: segmentAgent,
        streamLargePlainVideo: !isOkRuHost,
        ...(isOkRuHost
          ? {
              connectTimeoutMs: OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
              bodyTimeoutMs: OKRU_SEGMENT_CONNECT_TIMEOUT_MS,
            }
          : {}),
      });
    }

    const responseInit = buildSegmentResponseInit(result);

    if (result.kind === "aborted") {
      return new NextResponse(null, responseInit);
    }

    if (result.kind === "upstream-error") {
      console.warn(
        `[m3u8 proxy] Upstream segment returned ${result.status} for ${url}`,
      );
      return new NextResponse(null, responseInit);
    }

    if (result.kind === "failed") {
      return NextResponse.json(
        { error: "Failed to fetch upstream segment after retries", details: result.errorMessage },
        responseInit,
      );
    }

    if (result.kind === "buffered") {
      return new NextResponse(Buffer.from(result.body), responseInit);
    }

    return new NextResponse(result.stream, responseInit);
  } catch (err: unknown) {
    if (
      req.signal?.aborted ||
      (err instanceof Error &&
        (err.name === "AbortError" || err.name === "TimeoutError"))
    ) {
      return new NextResponse(null, {
        status: 499,
        headers: { "Cache-Control": "no-store" },
      });
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error("[m3u8 proxy] Error proxying:", message, url);
    return NextResponse.json(
      { error: "Failed to fetch upstream", details: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
