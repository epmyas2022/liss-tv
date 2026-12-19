import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import { PelisforteError, resolveMp4NuRedirect } from "@/strategies/pelisforte/client";
import {
  extractOkRuM3u8,
  extractOkhdM3u8,
  extractVidaraM3u8,
} from "@/strategies/pelisforte/extractors";
import {
  GetAll,
  buildPelisforteCanonicalLink,
  resolvePelisforteListPath,
  upgradePelisforteImageUrl,
} from "@/strategies/pelisforte/get-all.operation";
import {
  GetDetail,
  toPelisforteUpstreamUrl,
} from "@/strategies/pelisforte/get-detail.operation";
import {
  GetUrl,
  parsePelisforteEmbedOptions,
} from "@/strategies/pelisforte/get-url.operation";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

describe("PelisForte provider strategies", () => {
  it("resolves catalog, series, genre, and search routes and canonical pf-- links", () => {
    assert.equal(resolvePelisforteListPath({ page: 1 }), "/todas-las-peliculas");
    assert.equal(resolvePelisforteListPath({ slug: "peliculas", page: 2 }), "/todas-las-peliculas/page/2");
    assert.equal(resolvePelisforteListPath({ slug: "series", page: 1 }), "/series");
    assert.equal(resolvePelisforteListPath({ slug: "accion", page: 3 }), "/generos/accion/page/3");
    assert.equal(resolvePelisforteListPath({ search: "matrix", page: 1 }), "/?s=matrix");
    assert.equal(resolvePelisforteListPath({ search: "matrix", page: 2 }), "/page/2/?s=matrix");

    assert.deepEqual(
      buildPelisforteCanonicalLink("https://www2.pelisforte.se/pelicula/clayface-2026-1793563380"),
      { link: "/pelicula/pf--clayface-2026-1793563380", type: "movie" },
    );
    assert.deepEqual(
      buildPelisforteCanonicalLink("/serie/el-juego-del-calamar-1751082264"),
      { link: "/serie/pf--el-juego-del-calamar-1751082264", type: "serie" },
    );
    assert.equal(
      toPelisforteUpstreamUrl("/pelicula/pf--clayface-2026-1793563380"),
      "https://www2.pelisforte.se/pelicula/clayface-2026-1793563380",
    );
    assert.equal(
      getPlayerHref("/pelicula/pf--clayface-2026-1793563380"),
      "/pelicula/pf--clayface-2026-1793563380/player",
    );
    assert.equal(
      upgradePelisforteImageUrl(
        "https://www2.pelisforte.se/wp-content/uploads/2026/12/poster-100x150.jpg",
      ),
      "https://www2.pelisforte.se/wp-content/uploads/2026/12/poster.jpg",
    );
  });

  it("GetAll parses Torofilm cards, upgrades thumbnails, and computes pagination", async () => {
    const html = `
      <html><body>
        <article class="post">
          <header class="entry-header">
            <h2 class="entry-title">Misión bolsa mágica</h2>
            <div class="entry-meta"><span class="vote"><span>TMDB</span> 6.6</span></div>
          </header>
          <div class="post-thumbnail"><img src="https://www2.pelisforte.se/wp-content/uploads/2026/12/p-100x150.jpg" /></div>
          <a href="https://www2.pelisforte.se/pelicula/mision-bolsa-magica-2026-1797228433" class="lnk-blk"></a>
        </article>
        <article class="post">
          <header class="entry-header">
            <h2 class="entry-title">El juego del calamar</h2>
          </header>
          <div class="post-thumbnail"><img data-src="https://www2.pelisforte.se/wp-content/uploads/2025/06/squid-170x255.jpg" /></div>
          <a href="https://www2.pelisforte.se/serie/el-juego-del-calamar-1751082264" class="lnk-blk"></a>
        </article>
        <div class="navigation"><a href="/todas-las-peliculas/page/154">154</a></div>
      </body></html>
    `;
    const fakeFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

    const strategy = new GetAll({ fetchFn: fakeFetch });
    const result = await strategy.operation(undefined, "peliculas", 1);

    assert.ok(result);
    assert.equal(result.movies.length, 2);
    assert.equal(result.lastPageNumber, 154);
    assert.equal(result.hasMore, true);
    assert.equal(result.movies[0]?.link, "/pelicula/pf--mision-bolsa-magica-2026-1797228433");
    assert.equal(result.movies[0]?.image, "https://www2.pelisforte.se/wp-content/uploads/2026/12/p.jpg");
    assert.equal(result.movies[0]?.rating, "6.6");
    assert.equal(result.movies[0]?.year, "2026");
    assert.equal(result.movies[0]?.provider, "pelisforte");
    assert.equal(result.movies[1]?.type, "serie");
  });

  it("GetDetail parses movie metadata and multi-season series via content_nonce AJAX", async () => {
    const movieHtml = `
      <html>
        <head><meta property="og:image" content="https://www2.pelisforte.se/wp-content/uploads/2026/12/p.jpg" /></head>
        <body>
          <h1 class="entry-title">Misión bolsa mágica</h1>
          <span class="year">2026</span>
          <span class="duration">1h 54m</span>
          <span class="vote">6.6 TMDB</span>
          <div class="description"><p>Sinopsis mágica.</p></div>
          <div class="genres"><a href="/generos/accion">Acción</a><a href="/generos/familia">Familia</a></div>
          <div class="bghd"><img src="https://www2.pelisforte.se/wp-content/uploads/2026/12/bg.jpg" /></div>
        </body>
      </html>
    `;

    const serieHtml = `
      <html><body>
        <script>var torofilm_Public = {"url":"https://www2.pelisforte.se/wp-admin/admin-ajax.php","content_nonce":"nonce123"};</script>
        <h1 class="entry-title">El juego del calamar</h1>
        <ul>
          <li class="sel-temp"><a data-post="28577" data-season="2">Temporada 2</a></li>
          <li class="sel-temp"><a data-post="28577" data-season="1">Temporada 1</a></li>
        </ul>
        <article class="episodes">
          <span class="num-epi">2x1</span>
          <h2 class="entry-title">Episodio S2E1</h2>
          <a href="https://www2.pelisforte.se/episodio/el-juego-del-calamar-2x1"></a>
        </article>
      </body></html>
    `;

    const season1Fragment = `
      <article class="episodes">
        <span class="num-epi">1x1</span>
        <h2 class="entry-title">Episodio S1E1</h2>
        <a href="https://www2.pelisforte.se/episodio/el-juego-del-calamar-1x1"></a>
      </article>
    `;

    let seenNonce = "";
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/pelicula/")) return new Response(movieHtml, { status: 200 });
      if (url.includes("/serie/")) return new Response(serieHtml, { status: 200 });
      if (url.includes("admin-ajax.php")) {
        const body = init?.body instanceof URLSearchParams ? init.body : new URLSearchParams(String(init?.body ?? ""));
        seenNonce = body.get("nonce") ?? "";
        return new Response(season1Fragment, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const detail = new GetDetail({ fetchFn: fakeFetch });
    const movie = await detail.operation("/pelicula/pf--mision-bolsa-magica-2026");
    assert.equal(movie?.title, "Misión bolsa mágica");
    assert.equal(movie?.duration, "1h 54m");
    assert.equal(movie?.rating, "6.6");
    assert.deepEqual(movie?.tags, ["Acción", "Familia"]);
    assert.equal(movie?.type, "movie");

    const serie = await detail.operation("/serie/pf--el-juego-del-calamar-1751082264");
    assert.equal(seenNonce, "nonce123");
    assert.equal(serie?.type, "serie");
    assert.equal(serie?.episodes?.length, 2);
    assert.equal(serie?.episodes?.[0]?.season, "1");
    assert.equal(serie?.episodes?.[0]?.episodes[0]?.context?.episodeSlug, "el-juego-del-calamar-1x1");
    assert.equal(serie?.episodes?.[1]?.season, "2");
  });

  it("extracts OK.ru, Vidara, OkHD streams and resolves mp4.nu redirects", async () => {
    const okMeta = JSON.stringify({
      flashvars: {
        metadata: JSON.stringify({
          hlsManifestUrl: "https://ok6-11.vkuser.net/video.m3u8?cmd=videoPlayerCdn",
        }),
      },
    }).replace(/"/g, "&quot;");

    const okhdPacked = `eval(function(p,a,c,k,e,d){return p}('sources:[{file:"https://s18.okhd.nu/hls2/master.m3u8?t=abc"}]',1,1,''.split('|')))`;

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("mp4.nu/r.php")) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://ok.ru/videoembed/21913994922496" },
        });
      }
      if (url.includes("ok.ru/videoembed")) {
        return new Response(`<div data-options="${okMeta}"></div>`, { status: 200 });
      }
      if (url.includes("vidara.to/api/stream")) {
        return new Response(
          JSON.stringify({ streaming_url: "https://s10.97bf1.com/hls/abc/master.m3u8" }),
          { status: 200 },
        );
      }
      if (url.includes("okhd.nu/embed-")) {
        return new Response(`<script>${okhdPacked}</script>`, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const resolved = await resolveMp4NuRedirect("https://mp4.nu/?h=abc123", "https://www2.pelisforte.se/", fakeFetch);
    assert.equal(resolved, "https://ok.ru/videoembed/21913994922496");

    const okStream = await extractOkRuM3u8("https://ok.ru/videoembed/21913994922496", fakeFetch);
    assert.equal(okStream?.url, "https://ok6-11.vkuser.net/video.m3u8?cmd=videoPlayerCdn");

    const vidaraStream = await extractVidaraM3u8("https://vidara.to/e/DUonBN7Vcwjd3", fakeFetch);
    assert.equal(vidaraStream?.url, "https://s10.97bf1.com/hls/abc/master.m3u8");

    const okhdStream = await extractOkhdM3u8("https://okhd.nu/embed-r5tymi4hitwa.html", fakeFetch);
    assert.equal(okhdStream?.url, "https://s18.okhd.nu/hls2/master.m3u8?t=abc");
  });

  it("GetUrl prioritizes Español Latino + OK.ru -> Vidara, returns primary + fallback, and registers cleanly", async () => {
    const pageHtml = `
      <html><body>
        <ul>
          <li><a href="#options-0">OPCIÓN 1 Vidara -Castellano</a></li>
          <li><a href="#options-1">OPCIÓN 2 Vidara -Español Latino</a></li>
          <li><a href="#options-2">OPCIÓN 3 OK.ru -Español Latino</a></li>
        </ul>
        <div id="options-0"><iframe data-src="https://mp4.nu/?h=cas1"></iframe></div>
        <div id="options-1"><iframe data-src="https://mp4.nu/?h=lat_vidara"></iframe></div>
        <div id="options-2"><iframe data-src="https://mp4.nu/?h=lat_okru"></iframe></div>
      </body></html>
    `;

    const parsedOptions = parsePelisforteEmbedOptions(pageHtml);
    assert.equal(parsedOptions.length, 3);

    const okMeta = JSON.stringify({
      flashvars: {
        metadata: JSON.stringify({
          hlsManifestUrl: "https://ok6-11.vkuser.net/lat.m3u8",
        }),
      },
    }).replace(/"/g, "&quot;");

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/pelicula/")) return new Response(pageHtml, { status: 200 });
      if (url.includes("h=lat_okru")) {
        return new Response(null, { status: 302, headers: { location: "https://ok.ru/videoembed/1" } });
      }
      if (url.includes("h=lat_vidara")) {
        return new Response(null, { status: 302, headers: { location: "https://vidara.to/e/VID1" } });
      }
      if (url.includes("ok.ru/videoembed/1")) {
        return new Response(`<div data-options="${okMeta}"></div>`, { status: 200 });
      }
      if (url.includes("vidara.to/api/stream")) {
        return new Response(
          JSON.stringify({ streaming_url: "https://s10.97bf1.com/hls/lat/master.m3u8" }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      healthChecker: async () => true,
    });

    const result = await getUrl.operation("/pelicula/pf--mision-bolsa-magica-2026");
    assert.ok(result.url?.includes(encodeURIComponent("https://ok6-11.vkuser.net/lat.m3u8")));
    assert.ok(
      result.fallbackUrl?.includes(encodeURIComponent("https://s10.97bf1.com/hls/lat/master.m3u8")),
    );
    assert.equal(result.directSegments, false);

    // Error case when page has no embeds
    const emptyGetUrl = new GetUrl({
      fetchFn: (async () => new Response("<html><body>Empty</body></html>", { status: 200 })) as typeof fetch,
    });
    await assert.rejects(
      () => emptyGetUrl.operation("/pelicula/pf--empty"),
      (err: unknown) => err instanceof PelisforteError && err.statusCode === 404,
    );

    // Registry & navigation wiring
    const ctx = MovieContextFactory.driver("pelisforte");
    assert.equal(ctx.id, "pelisforte");
    assert.equal(ctx.name, "PelisForte");
    assert.ok(DriverRegistry.getAvailableProviders().some((p) => p.id === "pelisforte"));
    assert.equal(inferProviderFromLink("/pelicula/pf--clayface-2026"), "pelisforte");
    assert.equal(inferProviderFromLink("https://www2.pelisforte.se/serie/test"), "pelisforte");
  });
});
