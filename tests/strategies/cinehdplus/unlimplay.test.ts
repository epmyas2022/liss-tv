import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseUnlimplaySourcesMap,
  resolveUnlimplayStream,
} from "../../../strategies/cinehdplus/unlimplay.resolver.ts";

function buildUnlimplayHtml(sourceMap: Record<string, Record<string, string>>): string {
  const cfgArg = JSON.stringify(JSON.stringify({ on: true, skip: 1, mode: "embed" }));
  const mapArg = JSON.stringify(JSON.stringify(sourceMap));
  return `
    <html>
      <script>__ulpRun("cfg123", [${cfgArg}]);</script>
      <script>__ulpRun("img123", ["https://image.tmdb.org/t/p/w1280/bg.jpg"]);</script>
      <script>__ulpRun("src456", [${mapArg}]);</script>
    </html>
  `;
}

test("parseUnlimplaySourcesMap ignores config/image __ulpRun blocks and parses language source map", () => {
  const html = buildUnlimplayHtml({
    latino: {
      XMovie: "https://unlimplay.com/mf.php?man=xm-1",
      filelions: "https://unlimplay.com/cps.php?t=s_1&x=.m3u8",
      voe: "https://voe.sx/e/abc",
    },
    español: {
      streamwish: "/cps.php?t=s_2&x=.m3u8",
    },
  });

  const map = parseUnlimplaySourcesMap(html);
  assert.ok(map);
  assert.equal(map.latino.filelions, "https://unlimplay.com/cps.php?t=s_1&x=.m3u8");
  assert.equal(map["español"].streamwish, "/cps.php?t=s_2&x=.m3u8");
});

test("resolveUnlimplayStream skips mf.php and external hosters, resolves relative cps.php, and retries next cps on failed health check", async () => {
  const html = buildUnlimplayHtml({
    latino: {
      XMovie: "https://unlimplay.com/mf.php?man=xm-1",
      voe: "https://voe.sx/e/skip",
      streamwish: "https://embedwish.com/e/skip",
      filemoon: "https://bysejikuar.com/e/skip",
      streamtape: "https://streamtape.com/e/skip",
      netu: "https://hqq.to/e/skip",
      deadCps: "https://unlimplay.com/cps.php?t=dead&x=.m3u8",
      goodRelCps: "/cps.php?t=good&x=.m3u8",
    },
  });

  let capturedUrl = "";
  let capturedReferer = "";
  const checkedUrls: string[] = [];

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedReferer = ((init?.headers ?? {}) as Record<string, string>).Referer ?? "";
    return new Response(html, { status: 200 });
  }) as typeof fetch;

  const stream = await resolveUnlimplayStream({
    imdbId: "tt0468569",
    fetchFn: mockFetch,
    healthChecker: async (url, ref) => {
      checkedUrls.push(`${url}|${ref}`);
      return url.includes("t=good");
    },
  });

  assert.equal(capturedUrl, "https://unlimplay.com/f/embed/movie/tt0468569");
  assert.equal(capturedReferer, "https://playlatinsrc.co/");
  assert.deepEqual(checkedUrls, [
    "https://unlimplay.com/cps.php?t=dead&x=.m3u8|https://unlimplay.com/",
    "https://unlimplay.com/cps.php?t=good&x=.m3u8|https://unlimplay.com/",
  ]);
  assert.deepEqual(stream, {
    m3u8Url: "https://unlimplay.com/cps.php?t=good&x=.m3u8",
    hosterReferer: "https://unlimplay.com/",
  });
});

test("resolveUnlimplayStream respects strictLanguage without crossing to other languages", async () => {
  const html = buildUnlimplayHtml({
    latino: {
      voe: "https://voe.sx/e/only-external",
    },
    español: {
      cps: "https://unlimplay.com/cps.php?t=esp&x=.m3u8",
    },
    subtitulado: {
      cps: "https://unlimplay.com/cps.php?t=sub&x=.m3u8",
    },
  });

  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const strict = await resolveUnlimplayStream({
    imdbId: "tt0468569",
    strictLanguage: "latino",
    fetchFn: mockFetch,
    healthChecker: async () => true,
  });
  assert.equal(strict, null);

  const fallback = await resolveUnlimplayStream({
    imdbId: "tt0468569",
    fetchFn: mockFetch,
    healthChecker: async () => true,
  });
  assert.deepEqual(fallback, {
    m3u8Url: "https://unlimplay.com/cps.php?t=esp&x=.m3u8",
    hosterReferer: "https://unlimplay.com/",
  });
});

test("resolveUnlimplayStream uses altUrl when provided and builds TV URLs when season/episode are given", async () => {
  const visited: string[] = [];
  const html = buildUnlimplayHtml({
    latino: {
      cps: "https://unlimplay.com/cps.php?t=tv1&x=.m3u8",
    },
  });
  const mockFetch = (async (input: string | URL | Request) => {
    visited.push(String(input));
    return new Response(html, { status: 200 });
  }) as typeof fetch;

  await resolveUnlimplayStream({
    imdbId: "tt0460681",
    season: 1,
    episode: 2,
    fetchFn: mockFetch,
    healthChecker: async () => true,
  });
  await resolveUnlimplayStream({
    imdbId: "tt0460681",
    altUrl: "https://unlimplay.com/f/embed/tv/tt0460681/1/3",
    fetchFn: mockFetch,
    healthChecker: async () => true,
  });

  assert.deepEqual(visited, [
    "https://unlimplay.com/f/embed/tv/tt0460681/1/2",
    "https://unlimplay.com/f/embed/tv/tt0460681/1/3",
  ]);
});

test("resolveUnlimplayStream returns null on HTTP error, missing map, or network error", async () => {
  assert.equal(
    await resolveUnlimplayStream({
      imdbId: "tt1",
      fetchFn: (async () => new Response("err", { status: 500 })) as typeof fetch,
    }),
    null,
  );
  assert.equal(
    await resolveUnlimplayStream({
      imdbId: "tt1",
      fetchFn: (async () => new Response("<html>empty</html>", { status: 200 })) as typeof fetch,
    }),
    null,
  );
  assert.equal(
    await resolveUnlimplayStream({
      imdbId: "tt1",
      fetchFn: (async () => {
        throw new Error("ECONNRESET");
      }) as typeof fetch,
    }),
    null,
  );
});
