import { NextRequest, NextResponse } from "next/server";

const DEFAULT_REFERER = "https://www.mediafire.com/";
const DESKTOP_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export async function handleDirectVideoProxy(
  req: NextRequest,
  method: "GET" | "HEAD",
  fetchFn: typeof fetch = fetch,
): Promise<NextResponse> {
  const videoUrl = req.nextUrl.searchParams.get("url")?.trim();
  if (!videoUrl || !isValidHttpUrl(videoUrl)) {
    return NextResponse.json(
      { error: "Missing or invalid 'url' query parameter" },
      { status: 400 },
    );
  }

  const refererParam = req.nextUrl.searchParams.get("referer")?.trim();
  const effectiveReferer =
    refererParam && isValidHttpUrl(refererParam) ? refererParam : DEFAULT_REFERER;

  const upstreamHeaders: Record<string, string> = {
    referer: effectiveReferer,
    accept: "*/*",
    "user-agent": DESKTOP_USER_AGENT,
  };

  const rangeHeader = req.headers.get("range");
  if (rangeHeader) {
    upstreamHeaders.range = rangeHeader;
  }

  try {
    const upstreamRes = await fetchFn(videoUrl, {
      method,
      headers: upstreamHeaders,
      redirect: "follow",
      signal: req.signal,
    });

    const responseHeaders = new Headers();
    const rawContentType = (upstreamRes.headers.get("content-type") ?? "").trim();
    const normalizedContentType =
      !rawContentType || /^application\/octet-stream\b/i.test(rawContentType)
        ? "video/mp4"
        : rawContentType;
    responseHeaders.set("Content-Type", normalizedContentType);

    const contentLength = upstreamRes.headers.get("content-length");
    if (contentLength) {
      responseHeaders.set("Content-Length", contentLength);
    }

    const contentRange = upstreamRes.headers.get("content-range");
    if (contentRange) {
      responseHeaders.set("Content-Range", contentRange);
    }

    responseHeaders.set(
      "Accept-Ranges",
      upstreamRes.headers.get("accept-ranges") || "bytes",
    );
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("Access-Control-Allow-Origin", "*");
    responseHeaders.set("Access-Control-Allow-Headers", "Range");
    responseHeaders.set(
      "Access-Control-Expose-Headers",
      "Content-Range, Content-Length, Accept-Ranges",
    );

    if (method === "HEAD") {
      await upstreamRes.body?.cancel().catch(() => undefined);
      return new NextResponse(null, {
        status: upstreamRes.status,
        headers: responseHeaders,
      });
    }

    return new NextResponse(upstreamRes.body, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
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
    console.error("[video proxy] Upstream fetch failed:", message, videoUrl);
    return NextResponse.json(
      { error: "Failed to proxy upstream video", details: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
