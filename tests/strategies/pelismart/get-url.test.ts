import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  GetUrl,
  extractVidurlFromHtml,
} from "../../../strategies/pelismart/get-url.operation.ts";
import { PelismartError } from "../../../strategies/pelismart/client.ts";

function encryptPayload(plainText: string, challenge: string, salt: string): string {
  const key = crypto.createHash("sha256").update(challenge + salt).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(plainText, "utf8"), cipher.final()]).toString("base64");
}

test("extractVidurlFromHtml extracts absolute and relative /vidurl/ from data-url, iframe src, and changeServer", () => {
  assert.equal(
    extractVidurlFromHtml(
      '<button data-url="https://pelismart.mov/vidurl/tt6718170/">Embed69</button>',
    ),
    "https://pelismart.mov/vidurl/tt6718170/",
  );
  assert.equal(
    extractVidurlFromHtml(
      '<iframe src="https://pelismart.mov/vidurl/tt2861424-1x01/" allowfullscreen></iframe>',
    ),
    "https://pelismart.mov/vidurl/tt2861424-1x01/",
  );
  assert.equal(
    extractVidurlFromHtml(`<button onclick="changeServer('/vidurl/tt999/')">Embed</button>`),
    "/vidurl/tt999/",
  );
});

test("GetUrl uses detailContext.vidurl fast path for movies without re-fetching movie HTML", async () => {
  const challenge = "chal";
  const salt = "salt";
  const voeCipher = encryptPayload("https://voe.sx/e/mario1", challenge, salt);
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    requestedUrls.push(url);
    if (url.includes("/vidurl/tt6718170/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"voe",link:"${voeCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("cdn.voe.sx/mario/master.m3u8")) {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/mario/index.m3u8")) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/mario/seg0.ts")) {
      const ts = new Uint8Array(188 * 3);
      ts[0] = 0x47;
      ts[188] = 0x47;
      ts[376] = 0x47;
      return new Response(ts, { status: 200 });
    }
    if (url.includes("voe.sx")) {
      return new Response('{"hls":"https://cdn.voe.sx/mario/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const result = await op.operation("/pelicula/super-mario-bros-la-pelicula", {
    detailContext: {
      provider: "pelismart",
      vidurl: "https://pelismart.mov/vidurl/tt6718170/",
    },
  });

  assert.ok(result.url?.includes(encodeURIComponent("https://cdn.voe.sx/mario/master.m3u8")));
  assert.equal(result.directSegments, false);
  assert.ok(!requestedUrls.some((u) => u.includes("/pelicula/super-mario-bros-la-pelicula")));
});

test("GetUrl resolves series/anime episodes from /api/episodio/ iframe HTML with serie->anime fallback", async () => {
  const challenge = "chal";
  const salt = "salt";
  const voeCipher = encryptPayload("https://voe.sx/e/ep1", challenge, salt);
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    requestedUrls.push(url);
    if (url.includes("/api/episodio/serie/uruwashi/1/1")) {
      return new Response("Not found", { status: 404 });
    }
    if (url.includes("/api/episodio/anime/uruwashi/1/1")) {
      return new Response(
        JSON.stringify({
          success: true,
          html: '<div class="player-frame"><iframe src="https://pelismart.mov/vidurl/tt37246098-1x01/"></iframe></div>',
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/vidurl/tt37246098-1x01/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"JAP",sortedEmbeds:[{servername:"voe",link:"${voeCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("cdn.voe.sx/anime/master.m3u8")) {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/anime/index.m3u8")) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/anime/seg0.ts")) {
      const ts = new Uint8Array(188 * 3);
      ts[0] = 0x47;
      ts[188] = 0x47;
      ts[376] = 0x47;
      return new Response(ts, { status: 200 });
    }
    if (url.includes("voe.sx")) {
      return new Response('{"hls":"https://cdn.voe.sx/anime/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const result = await op.operation("/serie/uruwashi#s1-e1");

  assert.ok(result.url?.includes(encodeURIComponent("https://cdn.voe.sx/anime/master.m3u8")));
  assert.ok(requestedUrls.includes("https://pelismart.mov/api/episodio/serie/uruwashi/1/1"));
  assert.ok(requestedUrls.includes("https://pelismart.mov/api/episodio/anime/uruwashi/1/1"));
});

test("GetUrl falls back to movie HTML fetch when vidurl is absent and throws PelismartError if missing", async () => {
  const failOp = new GetUrl({
    fetchFn: (async () => new Response("<html>no player</html>", { status: 200 })) as typeof fetch,
  });

  await assert.rejects(
    () => failOp.operation("/pelicula/no-player"),
    (err: unknown) =>
      err instanceof PelismartError &&
      err.message.toLowerCase().includes("unable to locate /vidurl/"),
  );
});

test("GetUrl strips query params and /player suffix before hash when resolving episode slug", async () => {
  const challenge = "chal";
  const salt = "salt";
  const voeCipher = encryptPayload("https://voe.sx/e/ep2", challenge, salt);
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    requestedUrls.push(url);
    if (url.includes("/api/episodio/serie/rick-and-morty/2/3")) {
      return new Response(
        JSON.stringify({
          success: true,
          html: '<iframe src="https://pelismart.mov/vidurl/tt2861424-2x03/"></iframe>',
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/vidurl/tt2861424-2x03/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"voe",link:"${voeCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("cdn.voe.sx/rm/master.m3u8")) {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/rm/index.m3u8")) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n", { status: 200 });
    }
    if (url.includes("cdn.voe.sx/rm/seg0.ts")) {
      const ts = new Uint8Array(188 * 3);
      ts[0] = 0x47;
      ts[188] = 0x47;
      ts[376] = 0x47;
      return new Response(ts, { status: 200 });
    }
    if (url.includes("voe.sx")) {
      return new Response('{"hls":"https://cdn.voe.sx/rm/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const r1 = await op.operation("/serie/rick-and-morty/player?provider=pelismart#s2-e3");
  const r2 = await op.operation("/serie/rick-and-morty?provider=pelismart#s2-e3");

  assert.ok(r1.url?.includes(encodeURIComponent("https://cdn.voe.sx/rm/master.m3u8")));
  assert.ok(r2.url?.includes(encodeURIComponent("https://cdn.voe.sx/rm/master.m3u8")));
  assert.ok(requestedUrls.includes("https://pelismart.mov/api/episodio/serie/rick-and-morty/2/3"));
});

test("GetUrl rejects upstream 502 manifest CDN by default and throws PelismartError when no healthy mirror exists", async () => {
  const challenge = "chal";
  const salt = "salt";
  const vidhideCipher = encryptPayload("https://morencius.com/embed/siat12hpq3en", challenge, salt);

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.includes("/vidurl/tt26748360-1x01/")) {
      return new Response(
        `const LINK_CHALLENGE='${challenge}';const LINK_SALT='${salt}';const dataLink=[{video_language:"SUB",sortedEmbeds:[{servername:"vidhide",link:"${vidhideCipher}"}]}];`,
        { status: 200 },
      );
    }
    if (url.includes("morencius.com")) {
      return new Response(
        'var links = { hls2: "https://dd2stliwt0bc.dramiyos-cdn.com/hls2/master.m3u8" };',
        { status: 200 },
      );
    }
    if (url.includes("dramiyos-cdn.com")) {
      return new Response("<html><title>500</title></html>", { status: 502 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  await assert.rejects(
    () => op.operation("https://pelismart.mov/vidurl/tt26748360-1x01/"),
    (err: unknown) =>
      err instanceof PelismartError &&
      err.message.toLowerCase().includes("could not extract any playable hls stream"),
  );
});
