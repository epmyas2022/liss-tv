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
});
