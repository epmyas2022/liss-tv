import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleDirectVideoProxy } from "../../utils/direct-video-proxy.ts";

test("handleDirectVideoProxy validates URL, forwards custom referer and Range header, and streams 206 video/mp4", async () => {
  const badRes = await handleDirectVideoProxy(
    new NextRequest("http://localhost:3000/api/video"),
    "GET",
  );
  assert.equal(badRes.status, 400);

  const nonHttpRes = await handleDirectVideoProxy(
    new NextRequest("http://localhost:3000/api/video?url=file:///etc/passwd"),
    "GET",
  );
  assert.equal(nonHttpRes.status, 400);

  let seenReferer: string | undefined;
  let seenRange: string | undefined;
  let seenMethod: string | undefined;

  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const hdrs = init?.headers as Record<string, string> | undefined;
    seenReferer = hdrs?.referer;
    seenRange = hdrs?.range;
    seenMethod = init?.method;
    return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x20]), {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-range": "bytes 0-3/1000",
        "content-length": "4",
        "accept-ranges": "bytes",
      },
    });
  }) as typeof fetch;

  const req = new NextRequest(
    `http://localhost:3000/api/video?url=${encodeURIComponent("https://ck601fl.cloudatacdn.com/u5kj/v~1234567890?token=t&expiry=1")}&referer=${encodeURIComponent("https://my3cloud.com/")}`,
    { headers: { range: "bytes=0-3" } },
  );

  const okRes = await handleDirectVideoProxy(req, "GET", mockFetch);
  assert.equal(okRes.status, 206);
  assert.equal(seenReferer, "https://my3cloud.com/");
  assert.equal(seenRange, "bytes=0-3");
  assert.equal(seenMethod, "GET");
  assert.equal(okRes.headers.get("content-type"), "video/mp4");
  assert.equal(okRes.headers.get("content-range"), "bytes 0-3/1000");
  assert.equal(okRes.headers.get("accept-ranges"), "bytes");
  assert.equal(okRes.headers.get("access-control-allow-origin"), "*");
  const body = new Uint8Array(await okRes.arrayBuffer());
  assert.equal(body.byteLength, 4);

  const headRes = await handleDirectVideoProxy(req, "HEAD", mockFetch);
  assert.equal(headRes.status, 206);
  assert.equal(seenMethod, "HEAD");

  // MediaFire .bin files served as application/octet-stream normalize to video/mp4
  const octetRes = await handleDirectVideoProxy(
    new NextRequest(
      `http://localhost:3000/api/video?url=${encodeURIComponent("https://download947.mediafire.com/tok/lxr3gquptgv1did/u70gcr71crqc.bin")}&referer=${encodeURIComponent("https://www.mediafire.com/")}`,
    ),
    "GET",
    (async () =>
      new Response(new Uint8Array([0x00, 0x00, 0x00, 0x20]), {
        status: 206,
        headers: { "content-type": "application/octet-stream" },
      })) as typeof fetch,
  );
  assert.equal(octetRes.status, 206);
  assert.equal(octetRes.headers.get("content-type"), "video/mp4");
});

test("GET /api/video/m3u8 resolves relative segments and fallback referer against final redirected manifest URL", async () => {
  const { GET } = await import("../../app/api/video/m3u8/route.ts");

  const originalFetch = globalThis.fetch;
  const finalCdnUrl =
    "https://vod-limit-stream.dramasfree.com/5af627f0/playlist-sd.m3u8?hdnts=exp=123";
  const manifestBody = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXTINF:10.0,",
    "seg-00001.ts?hdntl=abc",
  ].join("\n");

  globalThis.fetch = (async () => {
    const response = new Response(manifestBody, {
      status: 200,
      headers: { "content-type": "application/x-mpegURL" },
    });
    Object.defineProperty(response, "url", { value: finalCdnUrl });
    return response;
  }) as typeof fetch;

  try {
    const req = new NextRequest(
      `http://localhost:3000/api/video/m3u8?url=${encodeURIComponent(
        "https://addon.notorrent2.workers.dev/redirect?p=abc123",
      )}&referer=&manifest=true`,
    );
    const res = await GET(req);
    assert.equal(res.status, 200);
    const rewritten = await res.text();

    assert.match(
      rewritten,
      new RegExp(
        encodeURIComponent(
          "https://vod-limit-stream.dramasfree.com/5af627f0/seg-00001.ts?hdntl=abc",
        ).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      ),
      `Expected segment resolved against final redirected CDN directory, got:\n${rewritten}`,
    );
    assert.match(
      rewritten,
      new RegExp(
        `referer=${encodeURIComponent("https://vod-limit-stream.dramasfree.com/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
      ),
      `Expected fallback referer derived from final redirected CDN origin, got:\n${rewritten}`,
    );
    assert.doesNotMatch(
      rewritten,
      /addon\.notorrent2\.workers\.dev/,
      "Redirector host must not leak into rewritten segment URLs or referer",
    );

    // Explicit referer must be preserved even when the manifest redirects to another CDN
    const reqWithExplicitRef = new NextRequest(
      `http://localhost:3000/api/video/m3u8?url=${encodeURIComponent(
        "https://addon.notorrent2.workers.dev/redirect?p=abc123",
      )}&referer=${encodeURIComponent("https://vidara.to/")}&manifest=true`,
    );
    const resExplicit = await GET(reqWithExplicitRef);
    assert.equal(resExplicit.status, 200);
    const rewrittenExplicit = await resExplicit.text();
    assert.match(
      rewrittenExplicit,
      new RegExp(`referer=${encodeURIComponent("https://vidara.to/").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
