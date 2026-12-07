import { test } from "node:test";
import assert from "node:assert/strict";
import type { HosterExtractor } from "../../../strategies/_shared/extractors/index.ts";
import { CineHdPlusError } from "../../../strategies/cinehdplus/client.ts";
import { GetUrl } from "../../../strategies/cinehdplus/get-url.operation.ts";

function makeExtractor(
  name: string,
  priority: number,
  keyword: string,
  map: Record<string, string | null>,
): HosterExtractor {
  return {
    name,
    priority,
    canHandle(serverName: string, embedUrl = "") {
      return `${serverName} ${embedUrl}`.toLowerCase().includes(keyword);
    },
    async extract(embedUrl: string) {
      return map[embedUrl] ?? null;
    },
  };
}

function buildUnlimplayHtml(sourceMap: Record<string, Record<string, string>>): string {
  const mapArg = JSON.stringify(JSON.stringify(sourceMap));
  return `<html><script>__ulpRun("src", [${mapArg}]);</script></html>`;
}

const MOVIE_PLAYLATIN_HTML =
  '<script>var ALT_URL="https:\\/\\/unlimplay.com\\/f\\/embed\\/movie\\/tt0468569"; var x={token:"tok1"};</script>';

test("GetUrl fast-path resolves 2 PlayLatinSRC streams without calling CineHDPlus detail or UnLimPlay", async () => {
  const visited: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);
    if (url.includes("playlatinsrc.co/movie/")) {
      return new Response(MOVIE_PLAYLATIN_HTML, { status: 200 });
    }
    if (url === "https://playlatinsrc.co/api/embed-links") {
      return new Response(
        JSON.stringify({
          ok: true,
          sources: [
            { name: "dropload.io", url: "https://dr0pstream.com/e/1", version: "latino", rank: 1 },
            {
              name: "supervideo.tv",
              url: "https://superplayer.ws/e/2",
              version: "latino",
              rank: 2,
            },
          ],
        }),
        { status: 200 },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const getUrl = new GetUrl({
    extractors: [
      makeExtractor("dropload", 4, "dropload", {
        "https://dr0pstream.com/e/1": "https://r1.dropcdn.io/1/master.m3u8",
      }),
      makeExtractor("supervideo", 5, "supervideo", {
        "https://superplayer.ws/e/2": "https://srv2.supercdn.ws/2/master.m3u8",
      }),
    ],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/pelicula/414906-ver-the-batman-online", {
    detailContext: { imdbId: "tt0468569" },
  });

  assert.equal(visited.some((u) => u.includes("cinehdplus.stream")), false);
  assert.equal(visited.some((u) => u.includes("unlimplay.com")), false);
  assert.equal(res.directSegments, false);
  assert.deepEqual(res.headers, { Referer: "https://dr0pstream.com/" });
  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fr1.dropcdn.io%2F1%2Fmaster.m3u8&referer=https%3A%2F%2Fdr0pstream.com%2F",
  );
  assert.equal(
    res.fallbackUrl,
    "/api/video/m3u8?url=https%3A%2F%2Fsrv2.supercdn.ws%2F2%2Fmaster.m3u8&referer=https%3A%2F%2Fsuperplayer.ws%2F",
  );
});

test("GetUrl populates same-language UnLimPlay fallbackUrl when PlayLatinSRC returns only 1 stream", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("playlatinsrc.co/movie/")) {
      return new Response(MOVIE_PLAYLATIN_HTML, { status: 200 });
    }
    if (url === "https://playlatinsrc.co/api/embed-links") {
      return new Response(
        JSON.stringify({
          ok: true,
          sources: [
            { name: "dropload.io", url: "https://dr0pstream.com/e/only1", version: "latino" },
            { name: "supervideo.tv", url: "https://superplayer.ws/e/sub", version: "subtitulado" },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("unlimplay.com/f/embed/movie/tt0468569")) {
      return new Response(
        buildUnlimplayHtml({
          latino: { cps: "https://unlimplay.com/cps.php?t=lat&x=.m3u8" },
          subtitulado: { cps: "https://unlimplay.com/cps.php?t=sub&x=.m3u8" },
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const getUrl = new GetUrl({
    extractors: [
      makeExtractor("dropload", 4, "dropload", {
        "https://dr0pstream.com/e/only1": "https://r1.dropcdn.io/only1/master.m3u8",
      }),
      makeExtractor("supervideo", 5, "supervideo", {
        "https://superplayer.ws/e/sub": "https://srv2.supercdn.ws/sub/master.m3u8",
      }),
    ],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/pelicula/414906-ver-the-batman-online", {
    detailContext: { imdbId: "tt0468569" },
  });

  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fr1.dropcdn.io%2Fonly1%2Fmaster.m3u8&referer=https%3A%2F%2Fdr0pstream.com%2F",
  );
  assert.equal(
    res.fallbackUrl,
    "/api/video/m3u8?url=https%3A%2F%2Funlimplay.com%2Fcps.php%3Ft%3Dlat%26x%3D.m3u8&referer=https%3A%2F%2Funlimplay.com%2F",
  );
});

test("GetUrl falls back fully to UnLimPlay when PlayLatinSRC returns 0 healthy streams", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("playlatinsrc.co/movie/")) {
      return new Response(MOVIE_PLAYLATIN_HTML, { status: 200 });
    }
    if (url === "https://playlatinsrc.co/api/embed-links") {
      return new Response(JSON.stringify({ ok: true, sources: [] }), { status: 200 });
    }
    if (url.includes("unlimplay.com/f/embed/movie/tt0468569")) {
      return new Response(
        buildUnlimplayHtml({
          español: { cps: "https://unlimplay.com/cps.php?t=esp&x=.m3u8" },
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const getUrl = new GetUrl({
    extractors: [],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/pelicula/414906-ver-the-batman-online", {
    detailContext: { imdbId: "tt0468569" },
  });

  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Funlimplay.com%2Fcps.php%3Ft%3Desp%26x%3D.m3u8&referer=https%3A%2F%2Funlimplay.com%2F",
  );
  assert.equal(res.fallbackUrl, undefined);
  assert.deepEqual(res.headers, { Referer: "https://unlimplay.com/" });
});

test("GetUrl fetches CineHDPlus detail page to discover IMDb ID and parses #sN-eM episode coordinates", async () => {
  const visited: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);
    if (url === "https://cinehdplus.stream/serie/1622-ver-supernatural-online") {
      return new Response(
        '<script type="application/ld+json">{"@type":"VideoObject","embedUrl":"https://playlatinsrc.co/serial/tt0460681"}</script>',
        { status: 200 },
      );
    }
    if (url === "https://playlatinsrc.co/serial/tt0460681") {
      return new Response(
        '<script>var ALT_TV_BASE="https:\\/\\/unlimplay.com\\/f\\/embed\\/tv\\/tt0460681\\/"; var x={token:"tvtok"};</script>',
        { status: 200 },
      );
    }
    if (url === "https://playlatinsrc.co/api/embed-links") {
      return new Response(
        JSON.stringify({
          ok: true,
          tv: {
            seasons: [
              {
                season_number: 1,
                episodes: [
                  {
                    episode_number: 3,
                    sources: [{ name: "dropload.io", url: "https://dr0pstream.com/e/s1e3" }],
                  },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    if (url === "https://unlimplay.com/f/embed/tv/tt0460681/1/3") {
      return new Response("<html>empty</html>", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const getUrl = new GetUrl({
    extractors: [
      makeExtractor("dropload", 4, "dropload", {
        "https://dr0pstream.com/e/s1e3": "https://r1.dropcdn.io/s1e3/master.m3u8",
      }),
    ],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/serie/1622-ver-supernatural-online#s1-e3");
  assert.ok(visited.includes("https://cinehdplus.stream/serie/1622-ver-supernatural-online"));
  assert.ok(visited.includes("https://unlimplay.com/f/embed/tv/tt0460681/1/3"));
  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fr1.dropcdn.io%2Fs1e3%2Fmaster.m3u8&referer=https%3A%2F%2Fdr0pstream.com%2F",
  );
});

test("GetUrl throws CineHdPlusError when IMDb ID is missing or zero playable streams resolve", async () => {
  const noImdb = new GetUrl({
    fetchFn: (async () => new Response("<html>no embed</html>", { status: 200 })) as typeof fetch,
  });
  await assert.rejects(
    () => noImdb.operation("/pelicula/1-ver-unknown-online"),
    (err: unknown) => {
      assert.ok(err instanceof CineHdPlusError);
      assert.match(err.message, /Unable to locate IMDb ID/i);
      return true;
    },
  );

  const noStreams = new GetUrl({
    extractors: [],
    healthChecker: async () => false,
    fetchFn: (async () => new Response("<html>empty</html>", { status: 200 })) as typeof fetch,
  });
  await assert.rejects(
    () =>
      noStreams.operation("/pelicula/414906-ver-the-batman-online", {
        detailContext: { imdbId: "tt0468569" },
      }),
    (err: unknown) => {
      assert.ok(err instanceof CineHdPlusError);
      assert.match(err.message, /Could not extract any playable HLS stream/i);
      return true;
    },
  );
});
