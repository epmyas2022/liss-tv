import { test } from "node:test";
import assert from "node:assert/strict";
import type { HosterExtractor } from "../../../strategies/_shared/extractors/index.ts";
import {
  normalizeLanguageKey,
  resolvePlayLatinStreams,
} from "../../../strategies/cinehdplus/playlatinsrc.resolver.ts";

function makeMockExtractor(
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

const MOVIE_PAGE_HTML = `
<html><script>
  var ALT_URL = "https:\\/\\/unlimplay.com\\/f\\/embed\\/movie\\/tt0468569";
  fetch('/api/embed-links', {
    method: 'POST',
    body: JSON.stringify({ type: 'movie', id: "tt0468569", token: "tok-movie-123.sig" })
  });
</script></html>
`;

const SERIAL_PAGE_HTML = `
<html><script>
  var ALT_TV_BASE = "https:\\/\\/unlimplay.com\\/f\\/embed\\/tv\\/tt0460681\\/";
  fetch('/api/embed-links', {
    method: 'POST',
    body: JSON.stringify({ type: 'tv', id: "tt0460681", token: "tok-tv-456.sig" })
  });
</script></html>
`;

test("normalizeLanguageKey normalizes latino, castellano, subtitulado, and omitted values", () => {
  assert.equal(normalizeLanguageKey(undefined), "latino");
  assert.equal(normalizeLanguageKey(""), "latino");
  assert.equal(normalizeLanguageKey("LAT"), "latino");
  assert.equal(normalizeLanguageKey("Latino"), "latino");
  assert.equal(normalizeLanguageKey("Español"), "castellano");
  assert.equal(normalizeLanguageKey("ESP"), "castellano");
  assert.equal(normalizeLanguageKey("Castellano"), "castellano");
  assert.equal(normalizeLanguageKey("SUB"), "subtitulado");
  assert.equal(normalizeLanguageKey("VOSE"), "subtitulado");
  assert.equal(normalizeLanguageKey("Subtitulado"), "subtitulado");
});

test("resolvePlayLatinStreams resolves up to 2 healthy Latino movie streams with hosterReferer and forwards token/cookie", async () => {
  let postHeaders: Record<string, string> = {};
  let postBody = "";
  let pageReferer = "";

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.includes("/movie/tt0468569")) {
      pageReferer = headers.Referer ?? "";
      return new Response(MOVIE_PAGE_HTML, {
        status: 200,
        headers: { "set-cookie": "pls_sess=abc123; Path=/; HttpOnly" },
      });
    }
    if (url === "https://playlatinsrc.co/api/embed-links") {
      postHeaders = headers;
      postBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          ok: true,
          sources: [
            {
              id: "dood-lat",
              name: "doodstream.com",
              url: "https://doodstream.com/e/skipme",
              version: "latino",
              rank: 1,
            },
            {
              id: "mix-lat",
              name: "mixdrop.ag",
              url: "https://mxdrop.to/e/skipmp4",
              version: "latino",
              rank: 2,
            },
            {
              id: "sv-lat",
              name: "supervideo.tv",
              url: "https://superplayer.ws/e/sv1",
              version: "latino",
              rank: 3,
            },
            {
              id: "dl-lat",
              name: "dropload.io",
              url: "https://dr0pstream.com/e/dl1",
              version: "latino",
              rank: 4,
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const dropload = makeMockExtractor("dropload", 4, "dropload", {
    "https://dr0pstream.com/e/dl1": "https://r1.dropcdn.io/hls2/dl1/master.m3u8",
  });
  const supervideo = makeMockExtractor("supervideo", 5, "supervideo", {
    "https://superplayer.ws/e/sv1": "https://srv2.supercdn.ws/hls2/sv1/master.m3u8",
  });

  const result = await resolvePlayLatinStreams({
    imdbId: "tt0468569",
    extractors: [dropload, supervideo],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  assert.equal(pageReferer, "https://cinehdplus.stream/");
  assert.equal(postHeaders.Origin, "https://playlatinsrc.co");
  assert.equal(postHeaders.Cookie, "pls_sess=abc123");
  assert.deepEqual(JSON.parse(postBody), {
    type: "movie",
    id: "tt0468569",
    token: "tok-movie-123.sig",
  });
  assert.equal(result.altUrl, "https://unlimplay.com/f/embed/movie/tt0468569");
  assert.equal(result.resolvedLanguage, "latino");
  assert.deepEqual(result.streams, [
    {
      m3u8Url: "https://r1.dropcdn.io/hls2/dl1/master.m3u8",
      hosterReferer: "https://dr0pstream.com/",
    },
    {
      m3u8Url: "https://srv2.supercdn.ws/hls2/sv1/master.m3u8",
      hosterReferer: "https://superplayer.ws/",
    },
  ]);
});

test("resolvePlayLatinStreams stops after winning language tier so fallback never switches audio language", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/movie/")) return new Response(MOVIE_PAGE_HTML, { status: 200 });
    return new Response(
      JSON.stringify({
        ok: true,
        sources: [
          {
            name: "dropload.io",
            url: "https://dr0pstream.com/e/lat1",
            version: "latino",
            rank: 1,
          },
          {
            name: "supervideo.tv",
            url: "https://superplayer.ws/e/sub1",
            version: "subtitulado",
            rank: 1,
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const dropload = makeMockExtractor("dropload", 4, "dropload", {
    "https://dr0pstream.com/e/lat1": "https://r1.dropcdn.io/hls2/lat1/master.m3u8",
  });
  const supervideo = makeMockExtractor("supervideo", 5, "supervideo", {
    "https://superplayer.ws/e/sub1": "https://srv2.supercdn.ws/hls2/sub1/master.m3u8",
  });

  const result = await resolvePlayLatinStreams({
    imdbId: "tt0468569",
    extractors: [dropload, supervideo],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  assert.equal(result.resolvedLanguage, "latino");
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].m3u8Url, "https://r1.dropcdn.io/hls2/lat1/master.m3u8");
});

test("resolvePlayLatinStreams falls back to castellano then subtitulado when latino streams fail health check", async () => {
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/movie/")) return new Response(MOVIE_PAGE_HTML, { status: 200 });
    return new Response(
      JSON.stringify({
        ok: true,
        sources: [
          { name: "dropload.io", url: "https://dr0pstream.com/e/lat-dead", version: "latino" },
          { name: "dropload.io", url: "https://dr0pstream.com/e/sub-ok", version: "subtitulado" },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const dropload = makeMockExtractor("dropload", 4, "dropload", {
    "https://dr0pstream.com/e/lat-dead": "https://r1.dropcdn.io/dead.m3u8",
    "https://dr0pstream.com/e/sub-ok": "https://r1.dropcdn.io/ok.m3u8",
  });

  const result = await resolvePlayLatinStreams({
    imdbId: "tt0468569",
    extractors: [dropload],
    healthChecker: async (m3u8) => m3u8.includes("ok.m3u8"),
    fetchFn: mockFetch,
  });

  assert.equal(result.resolvedLanguage, "subtitulado");
  assert.equal(result.streams.length, 1);
  assert.equal(result.streams[0].m3u8Url, "https://r1.dropcdn.io/ok.m3u8");
});

test("resolvePlayLatinStreams resolves TV episode, builds episode altUrl from ALT_TV_BASE, and treats omitted version as latino", async () => {
  let postBody = "";
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/serial/tt0460681")) {
      return new Response(SERIAL_PAGE_HTML, { status: 200 });
    }
    postBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({
        ok: true,
        tv: {
          seasons: [
            {
              season_number: 1,
              episodes: [
                {
                  episode_number: 2,
                  sources: [
                    { name: "dropload.io", url: "https://dr0pstream.com/e/ep12", rank: 1 },
                  ],
                },
              ],
            },
          ],
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const dropload = makeMockExtractor("dropload", 4, "dropload", {
    "https://dr0pstream.com/e/ep12": "https://r1.dropcdn.io/ep12/master.m3u8",
  });

  const result = await resolvePlayLatinStreams({
    imdbId: "tt0460681",
    season: 1,
    episode: 2,
    extractors: [dropload],
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  assert.deepEqual(JSON.parse(postBody), {
    type: "tv",
    id: "tt0460681",
    token: "tok-tv-456.sig",
  });
  assert.equal(result.altUrl, "https://unlimplay.com/f/embed/tv/tt0460681/1/2");
  assert.equal(result.resolvedLanguage, "latino");
  assert.equal(result.streams.length, 1);
});

test("resolvePlayLatinStreams preserves altUrl when token is missing or API returns ok: false", async () => {
  const noTokenHtml =
    '<script>var ALT_URL = "https:\\/\\/unlimplay.com\\/f\\/embed\\/movie\\/tt0468569";</script>';
  const resNoTok = await resolvePlayLatinStreams({
    imdbId: "tt0468569",
    fetchFn: (async () => new Response(noTokenHtml, { status: 200 })) as typeof fetch,
  });
  assert.deepEqual(resNoTok.streams, []);
  assert.equal(resNoTok.altUrl, "https://unlimplay.com/f/embed/movie/tt0468569");

  const resNotOk = await resolvePlayLatinStreams({
    imdbId: "tt0468569",
    fetchFn: (async (input: string | URL | Request) => {
      if (String(input).includes("/movie/")) return new Response(MOVIE_PAGE_HTML, { status: 200 });
      return new Response(JSON.stringify({ ok: false }), { status: 200 });
    }) as typeof fetch,
  });
  assert.deepEqual(resNotOk.streams, []);
  assert.equal(resNotOk.altUrl, "https://unlimplay.com/f/embed/movie/tt0468569");
});
