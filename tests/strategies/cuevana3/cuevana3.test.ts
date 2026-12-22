import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import {
  Cuevana3Error,
  resolveCuevana3PlayerUrl,
} from "@/strategies/cuevana3/client";
import { extractCuevana3VidaraM3u8 } from "@/strategies/cuevana3/extractors";
import {
  GetAll,
  buildCuevana3CanonicalLink,
  normalizeCuevana3PosterUrl,
  resolveCuevana3ListPath,
} from "@/strategies/cuevana3/get-all.operation";
import {
  GetDetail,
  toCuevana3UpstreamUrl,
} from "@/strategies/cuevana3/get-detail.operation";
import { GetUrl } from "@/strategies/cuevana3/get-url.operation";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

function wrapNextData(pageProps: unknown): string {
  return `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(
    { props: { pageProps } },
  )}</script></body></html>`;
}

describe("Cuevana3 provider strategies", () => {
  it("resolves catalog, series, genre, and search paths and canonical cv3-- links", () => {
    assert.deepEqual(resolveCuevana3ListPath({ page: 1 }), {
      path: "/peliculas",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolveCuevana3ListPath({ slug: "peliculas", page: 2 }), {
      path: "/peliculas/page/2",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolveCuevana3ListPath({ slug: "series", page: 3 }), {
      path: "/series/page/3",
      isSeriesRoute: true,
    });
    assert.deepEqual(resolveCuevana3ListPath({ slug: "accion", page: 2 }), {
      path: "/genero/accion/page/2",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolveCuevana3ListPath({ slug: "estrenos", page: 2 }), {
      path: "/peliculas/estrenos/page/2",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolveCuevana3ListPath({ search: "clayface", page: 1 }), {
      path: "/search?q=clayface",
      isSeriesRoute: false,
    });

    assert.deepEqual(
      buildCuevana3CanonicalLink("movies/1400940/clayface", "clayface", false),
      { link: "/pelicula/cv3--clayface", type: "movie" },
    );
    assert.deepEqual(
      buildCuevana3CanonicalLink("series/153312/tulsa-king", "tulsa-king", false),
      { link: "/serie/cv3--tulsa-king", type: "serie" },
    );

    assert.equal(
      toCuevana3UpstreamUrl("/pelicula/cv3--clayface"),
      "https://wv3.cuevana3.eu/ver-pelicula/clayface",
    );
    assert.equal(
      toCuevana3UpstreamUrl("/serie/cv3--tulsa-king#s1-e2"),
      "https://wv3.cuevana3.eu/ver-serie/tulsa-king",
    );
    assert.equal(
      toCuevana3UpstreamUrl("/episodio/tulsa-king-temporada-1-episodio-2"),
      "https://wv3.cuevana3.eu/episodio/tulsa-king-temporada-1-episodio-2",
    );
    assert.equal(
      getPlayerHref("/pelicula/cv3--clayface"),
      "/pelicula/cv3--clayface/player",
    );
    assert.equal(
      normalizeCuevana3PosterUrl("https://image.tmdb.org/t/p/original/abc.jpg"),
      "https://image.tmdb.org/t/p/w500/abc.jpg",
    );
  });

  it("GetAll parses __NEXT_DATA__ movies & series items, normalizes posters, and computes pagination", async () => {
    const html = wrapNextData({
      pages: 809,
      movies: [
        {
          TMDbId: "1400940",
          titles: { name: "Clayface" },
          images: { poster: "https://image.tmdb.org/t/p/original/clayface.jpg" },
          releaseDate: "2026-09-11T00:00:00.000Z",
          url: { slug: "movies/1400940/clayface" },
          slug: { name: "clayface" },
          rate: { average: 7.42 },
        },
        {
          TMDbId: "153312",
          titles: { name: "Tulsa King" },
          images: { poster: "https://image.tmdb.org/t/p/original/tulsa.jpg" },
          releaseDate: "2022-11-13T00:00:00.000Z",
          url: { slug: "series/153312/tulsa-king" },
          slug: { name: "tulsa-king" },
          rate: { average: 8.32 },
        },
      ],
    });

    const fakeFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;
    const getAll = new GetAll({ fetchFn: fakeFetch });
    const result = await getAll.operation("clayface", undefined, 1);

    assert.ok(result);
    assert.equal(result.movies.length, 2);
    assert.equal(result.lastPageNumber, 809);
    assert.equal(result.hasMore, true);
    assert.deepEqual(result.movies[0], {
      id: "/pelicula/cv3--clayface",
      link: "/pelicula/cv3--clayface",
      title: "Clayface",
      image: "https://image.tmdb.org/t/p/w500/clayface.jpg",
      year: "2026",
      rating: "7.4",
      type: "movie",
      provider: "cuevana3",
    });
    assert.equal(result.movies[1]?.link, "/serie/cv3--tulsa-king");
    assert.equal(result.movies[1]?.type, "serie");
  });

  it("GetDetail maps movie and series metadata, skipping empty Season 0 specials", async () => {
    const movieHtml = wrapNextData({
      thisMovie: {
        TMDbId: "1400940",
        titles: { name: "Clayface" },
        images: {
          poster: "https://image.tmdb.org/t/p/original/clayface.jpg",
          backdrop: "https://image.tmdb.org/t/p/original/clayface-bg.jpg",
        },
        overview: "Historia de origen de Clayface.",
        releaseDate: "2026-09-11T00:00:00.000Z",
        runtime: 108,
        rate: { average: 7.5 },
        genres: [{ name: "Terror" }, { name: "Drama" }],
      },
    });

    const serieHtml = wrapNextData({
      thisSerie: {
        TMDbId: "153312",
        titles: { name: "Tulsa King" },
        images: {
          poster: "https://image.tmdb.org/t/p/original/tulsa.jpg",
          backdrop: "https://image.tmdb.org/t/p/original/tulsa-bg.jpg",
        },
        overview: "Dwight Manfredi en Tulsa.",
        releaseDate: "2022-11-13T00:00:00.000Z",
        rate: { average: 8.3 },
        genres: [{ name: "Crimen" }],
        slug: { name: "tulsa-king" },
        seasons: [
          { number: 0, episodes: [] },
          {
            number: 1,
            episodes: [
              {
                title: "Tulsa King 1x1",
                number: 1,
                image: "https://image.tmdb.org/t/p/original/ep1.jpg",
                slug: { name: "tulsa-king", season: "1", episode: "1" },
              },
            ],
          },
        ],
      },
    });

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ver-pelicula/clayface")) {
        return new Response(movieHtml, { status: 200 });
      }
      if (url.includes("/ver-serie/tulsa-king")) {
        return new Response(serieHtml, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    const getDetail = new GetDetail({ fetchFn: fakeFetch });

    const movie = await getDetail.operation("/pelicula/cv3--clayface");
    assert.ok(movie);
    assert.equal(movie.title, "Clayface");
    assert.equal(movie.type, "movie");
    assert.equal(movie.duration, "108 min");
    assert.equal(movie.year, "2026");
    assert.equal(movie.rating, "7.5");
    assert.deepEqual(movie.tags, ["Terror", "Drama"]);
    assert.equal(movie.provider, "cuevana3");

    const serie = await getDetail.operation("/serie/cv3--tulsa-king");
    assert.ok(serie);
    assert.equal(serie.type, "serie");
    assert.equal(serie.episodes?.length, 1);
    assert.equal(serie.episodes?.[0]?.season, "1");
    assert.equal(
      serie.episodes?.[0]?.episodes[0]?.link,
      "/serie/cv3--tulsa-king#s1-e1",
    );
    assert.equal(
      serie.episodes?.[0]?.episodes[0]?.context?.episodeSlug,
      "tulsa-king-temporada-1-episodio-1",
    );
  });

  it("GetUrl resolves player.cuevana3.eu embeds, prioritizes Vidara + Streamwish for movies and episodes, and handles errors", async () => {
    const movieHtml = wrapNextData({
      thisMovie: {
        titles: { name: "Clayface" },
        videos: {
          latino: [
            {
              cyberlocker: "voesx",
              result: "https://player.cuevana3.eu/player.php?h=voe_lat",
            },
            {
              cyberlocker: "streamwish",
              result: "https://player.cuevana3.eu/player.php?h=sw_lat",
            },
            {
              cyberlocker: "vidara",
              result: "https://player.cuevana3.eu/player.php?h=vidara_lat",
            },
          ],
          english: [],
        },
      },
    });

    const episodeHtml = wrapNextData({
      episode: {
        title: "Tulsa King 1x2",
        videos: {
          latino: [
            {
              cyberlocker: "vidara",
              result: "https://player.cuevana3.eu/player.php?h=vidara_ep",
            },
          ],
        },
      },
    });

    const packedSw = `
      <script>
        eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c+'\\\\b','g'),k[c]);return p}('jwplayer("vplayer").setup({sources:[{file:"https://premilkyway.com/hls2/01/clayface/master.m3u8?t=tok"}]});',0,0,''.split('|')))
      </script>
    `;

    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "https://wv3.cuevana3.eu/ver-pelicula/clayface") {
        return new Response(movieHtml, { status: 200 });
      }
      if (url === "https://wv3.cuevana3.eu/episodio/tulsa-king-temporada-1-episodio-2") {
        return new Response(episodeHtml, { status: 200 });
      }
      if (url.includes("h=vidara_lat")) {
        return new Response("<script>var url = 'https://vidara.to/e/I2yUvL5dOTAdw';</script>", {
          status: 200,
        });
      }
      if (url.includes("h=vidara_ep")) {
        return new Response("<script>var url = 'https://vidara.to/e/EP102CODE';</script>", {
          status: 200,
        });
      }
      if (url.includes("h=sw_lat")) {
        return new Response("<script>var url = 'https://streamwish.to/e/3d0jbjp7jjz3';</script>", {
          status: 200,
        });
      }
      if (url === "https://vidara.to/api/stream") {
        return new Response(
          JSON.stringify({
            streaming_url: "https://s12.s1q2105.com/hls/clayface/master.m3u8",
          }),
          { status: 200 },
        );
      }
      if (url === "https://streamwish.to/e/3d0jbjp7jjz3") {
        return new Response(packedSw, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    }) as typeof fetch;

    assert.equal(
      await resolveCuevana3PlayerUrl(
        "https://player.cuevana3.eu/player.php?h=vidara_lat",
        "https://wv3.cuevana3.eu/ver-pelicula/clayface",
        fakeFetch,
      ),
      "https://vidara.to/e/I2yUvL5dOTAdw",
    );

    const directVidara = await extractCuevana3VidaraM3u8(
      "https://vidara.to/e/I2yUvL5dOTAdw",
      fakeFetch,
    );
    assert.equal(directVidara?.url, "https://s12.s1q2105.com/hls/clayface/master.m3u8");

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      healthChecker: async () => true,
    });

    const movieStream = await getUrl.operation("/pelicula/cv3--clayface");
    assert.ok(
      movieStream.url?.includes(
        encodeURIComponent("https://s12.s1q2105.com/hls/clayface/master.m3u8"),
      ),
    );
    assert.ok(
      movieStream.fallbackUrl?.includes(
        encodeURIComponent("https://premilkyway.com/hls2/01/clayface/master.m3u8?t=tok"),
      ),
    );
    assert.equal(movieStream.directSegments, false);

    const epStream = await getUrl.operation("/serie/cv3--tulsa-king#s1-e2");
    assert.ok(
      epStream.url?.includes(
        encodeURIComponent("https://s12.s1q2105.com/hls/clayface/master.m3u8"),
      ),
    );

    const epStreamViaContext = await getUrl.operation("/serie/cv3--tulsa-king", {
      detailContext: { episodeSlug: "tulsa-king-temporada-1-episodio-2" },
    });
    assert.ok(
      epStreamViaContext.url?.includes(
        encodeURIComponent("https://s12.s1q2105.com/hls/clayface/master.m3u8"),
      ),
    );

    const emptyGetUrl = new GetUrl({
      fetchFn: (async () =>
        new Response(wrapNextData({ thisMovie: { videos: {} } }), {
          status: 200,
        })) as typeof fetch,
    });
    await assert.rejects(
      () => emptyGetUrl.operation("/pelicula/cv3--empty"),
      (err: unknown) => err instanceof Cuevana3Error && err.statusCode === 404,
    );

    // Stops probing slow fallback candidates once primary is healthy and fallback budget is spent
    let currentNow = 1_000;
    let voeProbed = false;
    const budgetedGetUrl = new GetUrl({
      fetchFn: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("h=vidara_lat")) {
          currentNow += 9_000;
        }
        if (url.includes("h=voe_lat")) {
          voeProbed = true;
        }
        return fakeFetch(input);
      }) as typeof fetch,
      healthChecker: async () => true,
      nowFn: () => currentNow,
    });
    const budgetedStream = await budgetedGetUrl.operation("/pelicula/cv3--clayface");
    assert.ok(budgetedStream.url);
    assert.equal(budgetedStream.fallbackUrl, undefined);
    assert.equal(voeProbed, false);
  });

  it("registers cuevana3 in MovieContextFactory, DriverRegistry, and inferProviderFromLink and unregisters pelisforte", () => {
    const ctx = MovieContextFactory.driver("cuevana3");
    assert.equal(ctx.id, "cuevana3");
    assert.equal(ctx.name, "Cuevana 3");

    const availableIds = DriverRegistry.getAvailableProviders().map((p) => p.id);
    assert.ok(availableIds.includes("cuevana3"));
    assert.equal(availableIds.includes("pelisforte"), false);

    assert.equal(inferProviderFromLink("/pelicula/cv3--clayface"), "cuevana3");
    assert.equal(inferProviderFromLink("https://wv3.cuevana3.eu/ver-serie/tulsa-king"), "cuevana3");
  });
});
