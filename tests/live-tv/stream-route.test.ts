import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createLiveStreamGetHandler } from "@/lib/live-tv/stream-handler";
import { extractPocketBaseToken } from "@/lib/live-tv/auth";
import { sealLiveToken } from "@/lib/live-tv/token";

describe("extractPocketBaseToken", () => {
  it("extracts token from Authorization Bearer header, raw JSON pb_auth cookie, or encoded pb_auth cookie", () => {
    assert.equal(extractPocketBaseToken(undefined, "Bearer my-jwt"), "my-jwt");
    const cookieVal = encodeURIComponent(JSON.stringify({ token: "cookie-jwt" }));
    assert.equal(extractPocketBaseToken(cookieVal, null), "cookie-jwt");
    const rawCookieWithPercent = JSON.stringify({ token: "raw-jwt", name: "100% live" });
    assert.equal(extractPocketBaseToken(rawCookieWithPercent, null), "raw-jwt");
    assert.equal(extractPocketBaseToken("malformed", null), null);
  });
});

describe("/api/live/stream GET handler", () => {
  it("returns 401 for unauthenticated ?channelId= requests and 403 for tampered ?t= tokens", async () => {
    const handler = createLiveStreamGetHandler({
      verifySession: async () => false,
      getChannelById: async () => null,
      fetchFn: fetch,
      tokenSecret: "s",
    });

    const unauth = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=abc"),
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("access-control-allow-origin"), null);

    const badToken = await handler(
      new NextRequest("http://localhost/api/live/stream?t=invalid&kind=segment"),
    );
    assert.equal(badToken.status, 403);
  });

  it("rewrites live manifest with Cache-Control: no-store, no wildcard CORS, and streams valid token segments", async () => {
    let seenUserAgent: string | null = null;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "http://secret.iptv/live.m3u8") {
        const hdrs = new Headers(init?.headers);
        seenUserAgent = hdrs.get("user-agent");
        const res = new Response("#EXTM3U\n#EXTINF:4,\nseg1.ts\n", { status: 200 });
        Object.defineProperty(res, "url", { value: "http://edge.iptv/a/live.m3u8" });
        return res;
      }
      if (url === "http://edge.iptv/a/seg1.ts") {
        return new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { "content-type": "video/mp2t", "content-length": "3" },
        });
      }
      return new Response("", { status: 404 });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => ({
        id: "ch1",
        number: 1,
        name: "ESPN",
        group: "Deportes",
        logo: null,
        playlistId: "p1",
        playlistName: "P1",
        streamUrl: "http://secret.iptv/live.m3u8",
        headers: { userAgent: "CustomUA" },
      }),
      fetchFn: fakeFetch,
      tokenSecret: "s",
    });

    const manifestRes = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=ch1"),
    );
    assert.equal(manifestRes.status, 200);
    assert.equal(seenUserAgent, "CustomUA");
    assert.ok(manifestRes.headers.get("cache-control")?.includes("no-store"));
    assert.equal(manifestRes.headers.get("access-control-allow-origin"), null);
    const body = await manifestRes.text();
    assert.equal(body.includes("secret.iptv"), false);
    assert.equal(body.includes("edge.iptv"), false);

    const segToken = sealLiveToken({ url: "http://edge.iptv/a/seg1.ts" }, { secret: "s" });
    const segRes = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(segToken)}&kind=segment`,
      ),
    );
    assert.equal(segRes.status, 200);
    assert.ok(segRes.headers.get("cache-control")?.includes("no-store"));
    assert.equal(segRes.headers.get("content-length"), null);
    const segBytes = new Uint8Array(await segRes.arrayBuffer());
    assert.deepEqual([...segBytes], [1, 2, 3]);
  });

  it("rewrites sub-manifests returned with mpegurl Content-Type even when requested with kind=segment", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response("#EXTM3U\n#EXTINF:4,\nhttps://secret.edge.iptv/chunk0.ts\n", {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
    });

    const token = sealLiveToken({ url: "https://secret.edge.iptv/rendition" }, { secret: "s" });
    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(token)}&kind=segment`,
      ),
    );
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.equal(body.includes("secret.edge.iptv"), false);
    assert.ok(body.includes("/api/live/stream?t="));
  });

  it("fails fast with 502 on binary raw MPEG-TS streams instead of buffering forever", async () => {
    const infiniteStream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        ctrl.enqueue(new Uint8Array([0x47, 0x07, 0xe1, 0x14]));
      },
    });
    const fakeFetch: typeof fetch = async () =>
      new Response(infiniteStream, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => ({
        id: "ch-ts",
        number: 1,
        name: "13 C",
        group: "General",
        logo: null,
        playlistId: "p1",
        playlistName: "P1",
        streamUrl: "http://181.78.79.131:8000/play/a0pm",
        headers: {},
      }),
      fetchFn: fakeFetch,
      tokenSecret: "s",
    });

    const res = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=ch-ts"),
    );
    assert.equal(res.status, 502);
  });
});
