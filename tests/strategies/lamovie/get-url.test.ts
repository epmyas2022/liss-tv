import { test } from "node:test";
import assert from "node:assert/strict";
import { LaMovieError } from "../../../strategies/lamovie/client.ts";
import { GetUrl } from "../../../strategies/lamovie/get-url.operation.ts";

const PACKED_VIMEOS = `
  <script>
    eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c+'\\\\b','g'),k[c]);return p}('jwplayer("vplayer").setup({sources:[{file:"https://p7.vimeos.zip/hls2/03/00015/8qk9cev8uoem_,l,n,h,x,.urlset/master.m3u8?t=tok1&e=43200"}]});',0,0,''.split('|')))
  </script>
`;

const VALID_M3U8 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000\nindex.m3u8";

test("GetUrl uses movie postId fast path, ignores downloads/videoapp.zip, extracts Vimeos HLS, and validates manifest health", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/player?postId=104073&demo=0")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            embeds: [
              {
                language: "Latino - Inglés",
                server: "LaMovie",
                url: "https://videoapp.zip/e/movie/1255833",
              },
              {
                language: "Latino - Inglés",
                server: "LaMovie",
                url: "https://vimeos.net/embed-8qk9cev8uoem.html",
              },
            ],
            downloads: [
              {
                language: "Latino - Inglés",
                server: "mega",
                url: "https://mega.nz/file/ignored",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("vimeos.net/embed-8qk9cev8uoem.html")) {
      return new Response(PACKED_VIMEOS, { status: 200 });
    }
    if (url.includes("p7.vimeos.zip")) {
      return new Response(VALID_M3U8, { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const result = await op.operation("/pelicula/la-caida-de-la-ballena-2026", {
    detailContext: { provider: "lamovie", postId: 104073, postType: "movies" },
  });

  assert.ok(
    result.url?.includes(
      encodeURIComponent(
        "https://p7.vimeos.zip/hls2/03/00015/8qk9cev8uoem_,l,n,h,x,.urlset/master.m3u8?t=tok1&e=43200",
      ),
    ),
  );
  assert.ok(result.url?.includes(`referer=${encodeURIComponent("https://vimeos.net/")}`));
  assert.equal(result.directSegments, false);
  assert.equal(result.headers?.Referer, "https://vimeos.net/");
  assert.ok(!seenUrls.some((u) => u.includes("/single/")));
});

test("GetUrl uses episodePostId fast path when coordinates match and never confuses showPostId on PlayerView reload", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/single/episodes/list?_id=104438&season=1&page=1")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            seasons: ["1"],
            posts: [
              { _id: 104440, title: "Ep 1", slug: "ep-1", season_number: 1, episode_number: 1 },
              { _id: 104441, title: "Ep 2", slug: "ep-2", season_number: 1, episode_number: 2 },
            ],
            pagination: { current_page: 1, last_page: 1 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/player?postId=104441&demo=0")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            embeds: [
              {
                language: "Latino - Inglés",
                server: "LaMovie",
                url: "https://vimeos.net/embed-8qk9cev8uoem.html",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("vimeos.net/embed-8qk9cev8uoem.html")) {
      return new Response(PACKED_VIMEOS, { status: 200 });
    }
    if (url.includes("p7.vimeos.zip")) {
      return new Response(VALID_M3U8, { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });

  // Case A: PlayerView reload with cached show context (showPostId, no episodePostId)
  const reloaded = await op.operation("/serie/friends-1994/player?provider=lamovie#s1-e2", {
    detailContext: {
      provider: "lamovie",
      showPostId: 104438,
      slug: "friends-1994",
      postType: "tvshows",
    },
  });
  assert.ok(reloaded.url?.includes("p7.vimeos.zip"));
  assert.ok(seenUrls.includes("https://lamovie.org/wp-api/v1/player?postId=104441&demo=0"));
  assert.ok(!seenUrls.some((u) => u.includes("player?postId=104438")));
  assert.ok(!seenUrls.some((u) => u.includes("/single/tvshows")));

  // Case B: Direct episodePostId fast path when coordinates match
  seenUrls.length = 0;
  const fast = await op.operation("/serie/friends-1994#s1-e2", {
    detailContext: {
      provider: "lamovie",
      episodePostId: 104441,
      showPostId: 104438,
      season: 1,
      episode: 2,
    },
  });
  assert.ok(fast.url?.includes("p7.vimeos.zip"));
  assert.ok(!seenUrls.some((u) => u.includes("/single/episodes/list")));
});

test("GetUrl skips unhealthy 502 CDN manifest and falls back to healthy embed, or throws classifyStreamError-compatible LaMovieError", async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.includes("/single/movies?slug=fallback-movie&postType=movies")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: { _id: 555, title: "Fallback (2026)", slug: "fallback-movie", type: "movies" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/player?postId=555&demo=0")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            embeds: [
              {
                language: "Latino",
                server: "LaMovie",
                url: "https://vimeos.net/embed-dead502.html",
              },
              {
                language: "Subtitulado",
                server: "voe",
                url: "https://voe.sx/e/healthy200",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("vimeos.net/embed-dead502.html")) {
      return new Response('var links = { hls: "https://dead.vimeos.zip/master.m3u8" };', {
        status: 200,
      });
    }
    if (url.includes("dead.vimeos.zip")) {
      return new Response("Bad Gateway", { status: 502 });
    }
    if (url.includes("cdn.voe.sx/healthy/master.m3u8")) {
      return new Response(VALID_M3U8, { status: 200 });
    }
    if (url.includes("voe.sx/e/healthy200")) {
      return new Response('{"hls":"https://cdn.voe.sx/healthy/master.m3u8"}', { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const op = new GetUrl({ fetchFn: mockFetch });
  const res = await op.operation("/pelicula/fallback-movie");
  assert.ok(res.url?.includes(encodeURIComponent("https://cdn.voe.sx/healthy/master.m3u8")));
  assert.equal(res.headers?.Referer, "https://voe.sx/");

  // Missing postId -> 404 LaMovieError
  const missingOp = new GetUrl({
    fetchFn: (async () =>
      new Response(JSON.stringify({ error: true, message: "404" }), { status: 200 })) as typeof fetch,
  });
  await assert.rejects(
    () => missingOp.operation("/pelicula/unknown"),
    (err: unknown) => err instanceof LaMovieError && err.status === 404,
  );

  // All streams unhealthy -> 422-compatible message
  const deadOnlyOp = new GetUrl({
    fetchFn: (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/player?postId=777&demo=0")) {
        return new Response(
          JSON.stringify({
            error: false,
            data: { embeds: [{ language: "Latino", server: "LaMovie", url: "https://videoapp.zip/e/1" }] },
          }),
          { status: 200 },
        );
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch,
  });
  await assert.rejects(
    () => deadOnlyOp.operation("/pelicula/dead", { detailContext: { postId: 777 } }),
    (err: unknown) =>
      err instanceof LaMovieError &&
      err.message.toLowerCase().includes("could not extract any playable hls stream"),
  );

  // Upstream 503 during postId resolution must propagate as 503 (NOT 404)
  const outageOp = new GetUrl({
    fetchFn: (async () => new Response("Service Unavailable", { status: 503 })) as typeof fetch,
  });
  await assert.rejects(
    () => outageOp.operation("/pelicula/outage-movie"),
    (err: unknown) => err instanceof LaMovieError && err.status === 503,
  );
});
