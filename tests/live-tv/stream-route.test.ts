import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { LiveStreamCache } from "@/lib/live-tv/stream-cache";
import { createLiveStreamGetHandler } from "@/lib/live-tv/stream-handler";
import { extractPocketBaseToken } from "@/lib/live-tv/auth";
import { openLiveToken, sealLiveToken } from "@/lib/live-tv/token";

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

  it("streams raw live MPEG-TS (0x47) as video/mp2t preserving initial bytes, supports ?probe=1, and rejects non-TS binary garbage", async () => {
    const firstChunk = new Uint8Array(188);
    firstChunk[0] = 0x47;
    firstChunk[1] = 0x07;
    const secondChunk = new Uint8Array([0x47, 0x08, 0x09]);

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("garbage")) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          if (sent === 0) {
            sent += 1;
            ctrl.enqueue(firstChunk);
          } else if (sent === 1) {
            sent += 1;
            ctrl.enqueue(secondChunk);
          } else {
            ctrl.close();
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async (id) => ({
        id,
        number: 1,
        name: id === "garbage" ? "Bad" : "13 C",
        group: "General",
        logo: null,
        playlistId: "p1",
        playlistName: "P1",
        streamUrl:
          id === "garbage"
            ? "http://host/garbage"
            : "http://181.78.79.131:8000/play/a0pm",
        headers: {},
      }),
      fetchFn: fakeFetch,
      tokenSecret: "s",
    });

    const probeRes = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=ch-ts&probe=1"),
    );
    assert.equal(probeRes.status, 200);
    assert.deepEqual(await probeRes.json(), { format: "mpegts" });

    const streamRes = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=ch-ts"),
    );
    assert.equal(streamRes.status, 200);
    assert.equal(streamRes.headers.get("content-type"), "video/mp2t");
    assert.equal(streamRes.headers.get("x-live-stream-format"), "mpegts");
    assert.ok(streamRes.headers.get("cache-control")?.includes("no-store"));
    assert.equal(streamRes.headers.get("content-length"), null);
    const bytes = new Uint8Array(await streamRes.arrayBuffer());
    assert.equal(bytes.length, 191);
    assert.equal(bytes[0], 0x47);
    assert.equal(bytes[1], 0x07);
    assert.equal(bytes[188], 0x47);

    const badRes = await handler(
      new NextRequest("http://localhost/api/live/stream?channelId=garbage"),
    );
    assert.equal(badRes.status, 502);
  });

  it("coalesces concurrent HLS segment requests from multiple viewers to 1 upstream fetch", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return new Response(new Uint8Array([0x47, 0x01, 0x02, 0x03]), {
        status: 200,
        headers: { "content-type": "video/mp2t" },
      });
    };

    const streamCache = new LiveStreamCache();
    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      streamCache,
    });

    const token = sealLiveToken(
      { url: "https://cdn.example.com/live/seg-42.ts" },
      { secret: "s" },
    );
    const reqUrl = `http://localhost/api/live/stream?t=${encodeURIComponent(token)}&kind=segment`;

    const responses = await Promise.all([
      handler(new NextRequest(reqUrl)),
      handler(new NextRequest(reqUrl)),
      handler(new NextRequest(reqUrl)),
    ]);

    assert.equal(fetchCalls, 1);
    for (const res of responses) {
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "video/mp2t");
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.deepEqual([...bytes], [0x47, 0x01, 0x02, 0x03]);
    }
  });

  it("does not cache mpegurl sub-manifests under the 12s segment TTL in proxySegment", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response(
        `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${fetchCalls}\n#EXTINF:4,\nhttps://secret.edge.iptv/chunk${fetchCalls}.ts\n`,
        {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        },
      );
    };

    const streamCache = new LiveStreamCache({ segmentTtlMs: 12_000 });
    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      streamCache,
    });

    const token = sealLiveToken(
      { url: "https://secret.edge.iptv/live-sub-playlist" },
      { secret: "s" },
    );
    const reqUrl = `http://localhost/api/live/stream?t=${encodeURIComponent(token)}&kind=segment`;

    const firstRes = await handler(new NextRequest(reqUrl));
    assert.equal(firstRes.status, 200);
    const firstBody = await firstRes.text();
    assert.ok(firstBody.includes("#EXT-X-MEDIA-SEQUENCE:1"));

    const secondRes = await handler(new NextRequest(reqUrl));
    assert.equal(secondRes.status, 200);
    const secondBody = await secondRes.text();
    assert.equal(fetchCalls, 2);
    assert.equal(streamCache.getStats().entries, 0);
    assert.ok(secondBody.includes("#EXT-X-MEDIA-SEQUENCE:2"));
  });

  it("resolves deferred dynamicSourceId token lazily on entry request", async () => {
    const resolveCalls: Array<{ sourceId: string; forceRefresh?: boolean }> = [];
    let seenReferer: string | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://fresh.sports.cdn/live/index.m3u8") {
        seenReferer = new Headers(init?.headers).get("referer");
        return new Response("#EXTM3U\n#EXTINF:4,\nseg1.ts\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      return new Response("", { status: 404 });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => false,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      resolveDynamicSource: async (sourceId, options) => {
        resolveCalls.push({ sourceId, forceRefresh: options?.forceRefresh });
        return {
          streamUrl: "https://fresh.sports.cdn/live/index.m3u8",
          headers: { referer: "https://embed.sports.example/" },
          format: "hls",
          expiresAt: Date.now() + 60_000,
        };
      },
    });

    const entryToken = sealLiveToken(
      { dynamicSourceId: "sports:demo-sports:m1:op1" },
      { secret: "s" },
    );

    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(entryToken)}&kind=entry`,
      ),
    );
    assert.equal(res.status, 200);
    assert.equal(seenReferer, "https://embed.sports.example/");
    assert.equal(resolveCalls.length, 1);
    assert.equal(resolveCalls[0].sourceId, "sports:demo-sports:m1:op1");
    assert.equal(resolveCalls[0].forceRefresh, undefined);

    const body = await res.text();
    assert.equal(body.includes("fresh.sports.cdn"), false);
    const segLine = body.split("\n").find((line) => line.includes("&kind=segment"));
    assert.ok(segLine);
    const segToken = new URL(segLine, "http://localhost").searchParams.get("t");
    assert.ok(segToken);
    const decodedSeg = openLiveToken(segToken, { secret: "s" });
    assert.equal(decodedSeg?.dynamicSourceId, "sports:demo-sports:m1:op1");
    assert.equal(decodedSeg?.url, "https://fresh.sports.cdn/live/seg1.ts");
  });

  it("transparently re-resolves dynamicSourceId once when upstream returns 403 mid-match", async () => {
    const resolveCalls: Array<{ sourceId: string; forceRefresh?: boolean }> = [];
    const fetchedUrls: string[] = [];

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url === "https://expired.sports.cdn/live/index.m3u8") {
        return new Response("Forbidden", { status: 403 });
      }
      if (url === "https://refreshed.sports.cdn/live/index.m3u8") {
        return new Response("#EXTM3U\n#EXTINF:4,\nseg-fresh.ts\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      return new Response("", { status: 404 });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      resolveDynamicSource: async (sourceId, options) => {
        resolveCalls.push({ sourceId, forceRefresh: options?.forceRefresh });
        return {
          streamUrl: "https://refreshed.sports.cdn/live/index.m3u8",
          headers: { referer: "https://embed.sports.example/" },
          format: "hls",
          expiresAt: Date.now() + 60_000,
        };
      },
    });

    const manifestToken = sealLiveToken(
      {
        url: "https://expired.sports.cdn/live/index.m3u8",
        dynamicSourceId: "sports:demo-sports:m2:op1",
      },
      { secret: "s" },
    );

    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(manifestToken)}&kind=manifest`,
      ),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(resolveCalls, [
      { sourceId: "sports:demo-sports:m2:op1", forceRefresh: true },
    ]);
    assert.deepEqual(fetchedUrls, [
      "https://expired.sports.cdn/live/index.m3u8",
      "https://refreshed.sports.cdn/live/index.m3u8",
    ]);
    const body = await res.text();
    assert.equal(body.includes("refreshed.sports.cdn"), false);
    assert.ok(body.includes("/api/live/stream?t="));
  });

  it("stops after 1 re-resolution retry when refreshed upstream also returns 403 (Review Focus #4)", async () => {
    const resolveCalls: Array<{ sourceId: string; forceRefresh?: boolean }> = [];
    let fetchCalls = 0;

    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1;
      return new Response("Forbidden", { status: 403 });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      resolveDynamicSource: async (sourceId, options) => {
        resolveCalls.push({ sourceId, forceRefresh: options?.forceRefresh });
        return {
          streamUrl: "https://still-forbidden.sports.cdn/live/index.m3u8",
          headers: {},
          format: "hls",
          expiresAt: Date.now() + 60_000,
        };
      },
    });

    const manifestToken = sealLiveToken(
      {
        url: "https://expired.sports.cdn/live/index.m3u8",
        dynamicSourceId: "sports:demo-sports:m3:op1",
      },
      { secret: "s" },
    );

    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(manifestToken)}&kind=manifest`,
      ),
    );
    assert.equal(res.status, 502);
    assert.equal(fetchCalls, 2);
    assert.deepEqual(resolveCalls, [
      { sourceId: "sports:demo-sports:m3:op1", forceRefresh: true },
    ]);
  });

  it("coalesces 2 concurrent viewers hitting an expired (403) dynamic manifest so both get 200 with 1 forceRefresh", async () => {
    const resolveCalls: Array<{ sourceId: string; forceRefresh?: boolean }> = [];
    const fetchedUrls: string[] = [];

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (url === "https://expired.sports.cdn/live/concurrent.m3u8") {
        return new Response("Forbidden", { status: 403 });
      }
      if (url === "https://refreshed.sports.cdn/live/concurrent.m3u8") {
        return new Response("#EXTM3U\n#EXTINF:4,\nseg-concurrent.ts\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      return new Response("", { status: 404 });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      streamCache: new LiveStreamCache(),
      resolveDynamicSource: async (sourceId, options) => {
        resolveCalls.push({ sourceId, forceRefresh: options?.forceRefresh });
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          streamUrl: "https://refreshed.sports.cdn/live/concurrent.m3u8",
          headers: { referer: "https://refreshed.embed.example/" },
          format: "hls",
          expiresAt: Date.now() + 60_000,
        };
      },
    });

    const manifestToken = sealLiveToken(
      {
        url: "https://expired.sports.cdn/live/concurrent.m3u8",
        dynamicSourceId: "sports:demo-sports:m-concurrent:op1",
      },
      { secret: "s" },
    );
    const reqUrl = `http://localhost/api/live/stream?t=${encodeURIComponent(manifestToken)}&kind=manifest`;

    const [res1, res2] = await Promise.all([
      handler(new NextRequest(reqUrl)),
      handler(new NextRequest(reqUrl)),
    ]);

    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);
    assert.deepEqual(resolveCalls, [
      { sourceId: "sports:demo-sports:m-concurrent:op1", forceRefresh: true },
    ]);
    assert.deepEqual(fetchedUrls, [
      "https://expired.sports.cdn/live/concurrent.m3u8",
      "https://refreshed.sports.cdn/live/concurrent.m3u8",
    ]);

    for (const res of [res1, res2]) {
      const body = await res.text();
      assert.equal(body.includes("refreshed.sports.cdn"), false);
      const segLine = body.split("\n").find((line) => line.includes("&kind=segment"));
      assert.ok(segLine);
      const segToken = new URL(segLine, "http://localhost").searchParams.get("t");
      assert.ok(segToken);
      const decodedSeg = openLiveToken(segToken, { secret: "s" });
      assert.equal(decodedSeg?.url, "https://refreshed.sports.cdn/live/seg-concurrent.ts");
      assert.equal(decodedSeg?.headers?.referer, "https://refreshed.embed.example/");
    }
  });

  it("isolates shared in-flight manifest fetch from caller #1 aborting", async () => {
    let fetchCalls = 0;
    const fakeFetch: typeof fetch = async (_input, init) => {
      fetchCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(init?.signal?.aborted, false);
      return new Response("#EXTM3U\n#EXTINF:4,\nseg-isolated.ts\n", {
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
      });
    };

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "s",
      streamCache: new LiveStreamCache(),
    });

    const manifestToken = sealLiveToken(
      { url: "https://cdn.example.com/live/isolated.m3u8" },
      { secret: "s" },
    );
    const reqUrl = `http://localhost/api/live/stream?t=${encodeURIComponent(manifestToken)}&kind=manifest`;

    const abortController = new AbortController();
    const req1 = new NextRequest(reqUrl, { signal: abortController.signal });
    const req2 = new NextRequest(reqUrl);

    const p1 = handler(req1);
    const p2 = handler(req2);

    setTimeout(() => abortController.abort(), 5);

    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(fetchCalls, 1);
    assert.equal(res1.status, 499);
    assert.equal(res2.status, 200);
  });

  it("strips fake PNG header and normalizes image/png Content-Type to video/mp2t on live sports segments", async () => {
    const pngHeader = new Uint8Array(75);
    pngHeader.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const tsPayload = new Uint8Array(188 * 4);
    for (let p = 0; p < 4; p++) {
      tsPayload[p * 188] = 0x47;
      tsPayload[p * 188 + 1] = p + 1;
    }
    const disguised = new Uint8Array(pngHeader.length + tsPayload.length);
    disguised.set(pngHeader, 0);
    disguised.set(tsPayload, pngHeader.length);

    const handler = createLiveStreamGetHandler({
      verifySession: async () => true,
      getChannelById: async () => null,
      fetchFn: async () =>
        new Response(disguised, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      tokenSecret: "s",
      streamCache: new LiveStreamCache(),
    });

    const segToken = sealLiveToken(
      {
        url: "https://cdn.example.com/m/opaque-segment-id",
        dynamicSourceId: "sports:demo-sports:match-1",
      },
      { secret: "s" },
    );

    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(segToken)}&kind=segment`,
      ),
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp2t");
    const out = new Uint8Array(await res.arrayBuffer());
    assert.equal(out.byteLength, tsPayload.length);
    assert.equal(out[0], 0x47);
  });
});
