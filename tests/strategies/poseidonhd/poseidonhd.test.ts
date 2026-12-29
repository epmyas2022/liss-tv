import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import type { HosterExtractor } from "@/strategies/_shared/extractors/index";
import {
  extractEmbedUrlFromPlayerHtml,
  PoseidonHdError,
} from "@/strategies/poseidonhd/client";
import {
  buildPoseidonCanonicalLink,
  GetAll,
  resolvePoseidonListPath,
} from "@/strategies/poseidonhd/get-all.operation";
import {
  GetDetail,
  toPoseidonUpstreamUrl,
} from "@/strategies/poseidonhd/get-detail.operation";
import {
  collectPrioritizedVideoCandidates,
  GetUrl,
} from "@/strategies/poseidonhd/get-url.operation";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

function wrapNextData(pageProps: Record<string, unknown>): string {
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
    props: { pageProps },
  })}</script></body></html>`;
}

describe("PoseidonHD provider strategies", () => {
  it("resolves catalog, series, genre, and search paths and builds canonical links", () => {
    assert.deepEqual(resolvePoseidonListPath({ slug: "", page: 1 }), {
      path: "/peliculas",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolvePoseidonListPath({ slug: "peliculas", page: 3 }), {
      path: "/peliculas/page/3",
      isSeriesRoute: false,
    });
    assert.deepEqual(resolvePoseidonListPath({ slug: "series", page: 2 }), {
      path: "/series/page/2",
      isSeriesRoute: true,
    });
    assert.deepEqual(resolvePoseidonListPath({ search: "matrix", page: 1 }), {
      path: "/search?q=matrix",
      isSeriesRoute: false,
    });
    assert.deepEqual(
      buildPoseidonCanonicalLink("movies/1286656/yo-soy-rocky", false),
      {
        link: "/pelicula/ph-1286656--yo-soy-rocky",
        type: "movie",
      },
    );
    assert.deepEqual(
      buildPoseidonCanonicalLink("series/312359/dragon-ball", false),
      {
        link: "/serie/ph-312359--dragon-ball",
        type: "serie",
      },
    );
    assert.equal(
      toPoseidonUpstreamUrl("/pelicula/ph-1286656--yo-soy-rocky"),
      "https://www.poseidonhd2.co/pelicula/1286656/yo-soy-rocky",
    );
    assert.equal(
      toPoseidonUpstreamUrl("/serie/ph-312359--dragon-ball#s1-e2"),
      "https://www.poseidonhd2.co/serie/312359/dragon-ball",
    );
    assert.equal(
      getPlayerHref("/pelicula/ph-1286656--yo-soy-rocky"),
      "/pelicula/ph-1286656--yo-soy-rocky/player",
    );
  });

  it("GetAll maps __NEXT_DATA__ items, pagination, and deduplicates links", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        wrapNextData({
          pages: 808,
          movies: [
            {
              TMDbId: 1286656,
              titles: { name: "Yo soy Rocky" },
              images: { poster: "https://image.tmdb.org/t/p/w342/rocky.jpg" },
              releaseDate: "2026-01-10",
              rate: { average: 7.8 },
              url: { slug: "movies/1286656/yo-soy-rocky" },
            },
            {
              TMDbId: 1286656,
              titles: { name: "Yo soy Rocky" },
              images: { poster: "https://image.tmdb.org/t/p/w342/rocky.jpg" },
              url: { slug: "movies/1286656/yo-soy-rocky" },
            },
            {
              TMDbId: 99,
              titles: { name: "Sheriff Country" },
              images: { poster: "https://image.tmdb.org/t/p/w342/sheriff.jpg" },
              releaseDate: "2025-10-01",
              rate: { average: 8.1 },
              url: { slug: "series/99/sheriff-country" },
            },
          ],
        }),
        { status: 200 },
      );

    const strategy = new GetAll({ fetchFn: fakeFetch });
    const result = await strategy.operation(undefined, "peliculas", 1);

    assert.ok(result);
    assert.equal(result.movies.length, 2);
    assert.equal(result.lastPageNumber, 808);
    assert.equal(result.hasMore, true);
    assert.equal(result.movies[0]?.title, "Yo soy Rocky");
    assert.equal(result.movies[0]?.type, "movie");
    assert.equal(result.movies[0]?.year, "2026");
    assert.equal(result.movies[0]?.rating, "7.8");
    assert.equal(result.movies[0]?.provider, "poseidonhd");
    assert.equal(result.movies[1]?.type, "serie");
  });

  it("GetAll populates context.tmdbId and context.originalTitle when available", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        wrapNextData({
          pages: 1,
          movies: [
            {
              TMDbId: 1620334,
              titles: { name: "La venganza", original: { name: "Zemsta" } },
              images: { poster: "https://image.tmdb.org/t/p/w342/z.jpg" },
              url: { slug: "movies/1620334/la-venganza" },
            },
            {
              TMDbId: 399173,
              titles: { name: "La venganza", original: { name: "La venganza" } },
              url: { slug: "movies/399173/la-venganza" },
            },
          ],
        }),
        { status: 200 },
      );

    const strategy = new GetAll({ fetchFn: fakeFetch });
    const result = await strategy.operation("La venganza", undefined, 1);

    assert.ok(result);
    assert.equal(result.movies[0]?.context?.provider, "poseidonhd");
    assert.equal(result.movies[0]?.context?.tmdbId, "1620334");
    assert.equal(result.movies[0]?.context?.originalTitle, "Zemsta");
    assert.equal(result.movies[1]?.context?.tmdbId, "399173");
    assert.equal(result.movies[1]?.context?.originalTitle, undefined);
  });

  it("GetDetail maps both movie detail and series seasons/episodes", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/pelicula/")) {
        return new Response(
          wrapNextData({
            thisMovie: {
              titles: { name: "Mary Poppins" },
              images: {
                poster: "https://image.tmdb.org/p.jpg",
                backdrop: "https://image.tmdb.org/b.jpg",
              },
              overview: "Classic film",
              releaseDate: "1964-08-27",
              runtime: 139,
              rate: { average: 7.6 },
              genres: [{ name: "Fantasía" }, { name: "Familia" }],
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        wrapNextData({
          thisSerie: {
            titles: { name: "Sheriff Country" },
            images: { poster: "https://image.tmdb.org/s.jpg" },
            overview: "Drama",
            releaseDate: "2025-10-01",
            seasons: [
              {
                number: 1,
                episodes: [
                  {
                    number: 1,
                    title: "Pilot",
                    overview: "First episode",
                    image: "https://image.tmdb.org/ep1.jpg",
                  },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      );
    };

    const detail = new GetDetail({ fetchFn: fakeFetch });
    const movie = await detail.operation(
      "https://www.poseidonhd2.co/pelicula/433/mary-poppins",
    );
    assert.equal(movie?.title, "Mary Poppins");
    assert.equal(movie?.duration, "139 min");
    assert.deepEqual(movie?.tags, ["Fantasía", "Familia"]);
    assert.equal(movie?.type, "movie");

    const serie = await detail.operation("/serie/ph-99--sheriff-country");
    assert.equal(serie?.title, "Sheriff Country");
    assert.equal(serie?.type, "serie");
    assert.equal(serie?.episodes?.length, 1);
    assert.equal(serie?.episodes?.[0]?.season, "1");
    assert.equal(
      serie?.episodes?.[0]?.episodes[0]?.link,
      "/serie/ph-99--sheriff-country#s1-e1",
    );
  });

  it("GetUrl prioritizes latino supported hosters, resolves player redirects, checks health, and returns primary + fallback", async () => {
    assert.equal(
      extractEmbedUrlFromPlayerHtml(`<script>var url = 'https://streamwish.to/e/abc';</script>`),
      "https://streamwish.to/e/abc",
    );

    const mockExtractors: HosterExtractor[] = [
      {
        name: "streamwish",
        priority: 1,
        canHandle: (server, url = "") =>
          server.toLowerCase().includes("streamwish") || url.includes("streamwish"),
        extract: async (url) =>
          url.includes("good1")
            ? "https://hanerix.com/stream/1/master.m3u8"
            : url.includes("good2")
              ? "https://hanerix.com/stream/2/master.m3u8"
              : null,
      },
    ];

    const prioritized = collectPrioritizedVideoCandidates(
      {
        latino: [
          { cyberlocker: "doodstream", result: "https://player.poseidonhd2.co/p?h=dood" },
          { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=good1" },
        ],
        english: [
          { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=good2" },
        ],
      },
      mockExtractors,
    );
    assert.equal(prioritized.length, 2);
    assert.equal(prioritized[0]?.playerUrl, "https://player.poseidonhd2.co/p?h=good1");

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/pelicula/")) {
        return new Response(
          wrapNextData({
            thisMovie: {
              videos: {
                latino: [
                  { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=good1" },
                ],
                english: [
                  { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=good2" },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("h=good1")) {
        return new Response(`<script>var url = 'https://streamwish.to/e/good1';</script>`, {
          status: 200,
        });
      }
      if (url.includes("h=good2")) {
        return new Response(`<script>var url = 'https://streamwish.to/e/good2';</script>`, {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    };

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      extractors: mockExtractors,
      healthChecker: async () => true,
    });

    const stream = await getUrl.operation(
      "https://www.poseidonhd2.co/pelicula/1286656/yo-soy-rocky",
    );
    assert.ok(stream.url?.includes(encodeURIComponent("https://hanerix.com/stream/1/master.m3u8")));
    assert.equal(stream.url?.includes("directSegments=true"), false);
    assert.ok(
      stream.fallbackUrl?.includes(encodeURIComponent("https://hanerix.com/stream/2/master.m3u8")),
    );
    assert.equal(stream.directSegments, false);
  });

  it("throws PoseidonHdError when no playable sources exist and wires cleanly into registry & navigation", async () => {
    const emptyFetch: typeof fetch = async () =>
      new Response(wrapNextData({ thisMovie: { videos: {} } }), { status: 200 });
    const getUrl = new GetUrl({ fetchFn: emptyFetch });

    await assert.rejects(
      () => getUrl.operation("https://www.poseidonhd2.co/pelicula/1/empty"),
      (err: unknown) => err instanceof PoseidonHdError && err.statusCode === 404,
    );

    const ctx = MovieContextFactory.driver("poseidonhd");
    assert.equal(ctx.id, "poseidonhd");
    assert.equal(ctx.name, "PoseidonHD");

    const providers = DriverRegistry.getAvailableProviders();
    assert.ok(providers.some((p) => p.id === "poseidonhd" && p.name === "PoseidonHD"));
    assert.equal(
      inferProviderFromLink("/pelicula/ph-1286656--yo-soy-rocky"),
      "poseidonhd",
    );
    assert.equal(
      inferProviderFromLink("/serie/ph-99--sheriff-country#s1-e1"),
      "poseidonhd",
    );
  });

  it("GetUrl iterates extractCandidates when primary link has dead segments and falls back to transient candidate", async () => {
    const validTs = new Uint8Array(188 * 3);
    validTs[0] = 0x47;
    validTs[188] = 0x47;
    validTs[376] = 0x47;

    const multiCandidateExtractor: HosterExtractor = {
      name: "streamwish",
      priority: 0,
      canHandle: (server) => server.toLowerCase().includes("streamwish"),
      extract: async () => "https://hanerix.com/stream/dead/master.m3u8",
      extractCandidates: async (url) =>
        url.includes("ep-transient")
          ? ["https://cdn-centaurus.example/hls2/transient.m3u8"]
          : [
              "https://hanerix.com/stream/dead/master.m3u8",
              "https://premilkyway.example/hls2/healthy.m3u8",
            ],
    };

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/episodio/2")) {
        return new Response(
          wrapNextData({
            episode: {
              videos: {
                latino: [
                  { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=ep2" },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/episodio/3")) {
        return new Response(
          wrapNextData({
            episode: {
              videos: {
                latino: [
                  { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=ep3" },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("h=ep2")) {
        return new Response(`<script>var url = 'https://streamwish.to/e/ep2';</script>`, {
          status: 200,
        });
      }
      if (url.includes("h=ep3")) {
        return new Response(`<script>var url = 'https://streamwish.to/e/ep-transient';</script>`, {
          status: 200,
        });
      }
      if (url.includes("dead/master.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.image\n", { status: 200 });
      }
      if (url.includes("seg0.image")) {
        return new Response("not found", { status: 404 });
      }
      if (url.includes("healthy.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.ts\n", { status: 200 });
      }
      if (url.includes("seg0.ts")) {
        return new Response(validTs, { status: 206 });
      }
      if (url.includes("transient.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:4.0,\nseg-ok.ts\n#EXTINF:4.0,\nseg-502.ts\n", {
          status: 200,
        });
      }
      if (url.includes("seg-ok.ts")) {
        return new Response(validTs, { status: 206 });
      }
      if (url.includes("seg-502.ts")) {
        return new Response("Bad Gateway", { status: 502 });
      }
      return new Response("not found", { status: 404 });
    };

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      extractors: [multiCandidateExtractor],
    });

    const ep2 = await getUrl.operation("/serie/ph-124364--from#s1-e2");
    assert.ok(
      ep2.url?.includes(encodeURIComponent("https://premilkyway.example/hls2/healthy.m3u8")),
      `Expected second candidate after dead first, got ${ep2.url}`,
    );

    const ep3 = await getUrl.operation("/serie/ph-124364--from#s1-e3");
    assert.ok(
      ep3.url?.includes(encodeURIComponent("https://cdn-centaurus.example/hls2/transient.m3u8")),
      `Expected transient fallback instead of 422, got ${ep3.url}`,
    );
  });

  it("GetUrl resolves Doodstream direct MP4 via /api/video proxy and promotes healthy MP4 over transient HLS", async () => {
    const mp4Bytes = new Uint8Array(64);
    mp4Bytes.set([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70], 0);

    const mockExtractors: HosterExtractor[] = [
      {
        name: "streamwish",
        priority: 0,
        mediaType: "hls",
        canHandle: (server) => server.toLowerCase().includes("streamwish"),
        extract: async () => "https://cdn-centaurus.example/hls2/flaky.m3u8",
      },
      {
        name: "doodstream",
        priority: 1,
        mediaType: "mp4",
        canHandle: (server) => server.toLowerCase().includes("dood"),
        extract: async () => "https://ck601fl.cloudatacdn.com/u5kj/video~abcdefghij?token=tok&expiry=1",
      },
    ];

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/episodio/3")) {
        return new Response(
          wrapNextData({
            episode: {
              videos: {
                latino: [
                  { cyberlocker: "streamwish", result: "https://player.poseidonhd2.co/p?h=sw" },
                  { cyberlocker: "doodstream", result: "https://player.poseidonhd2.co/p?h=dood" },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("h=sw")) {
        return new Response(`<script>var url = 'https://streamwish.to/e/sw';</script>`, { status: 200 });
      }
      if (url.includes("h=dood")) {
        return new Response(`<script>var url = 'https://doodstream.com/e/dood';</script>`, { status: 200 });
      }
      if (url.includes("flaky.m3u8")) {
        return new Response("Bad Gateway", { status: 502 });
      }
      if (url.includes("cloudatacdn.com")) {
        return new Response(mp4Bytes, {
          status: 206,
          headers: { "content-type": "video/mp4", "content-range": "bytes 0-63/382572738" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      extractors: mockExtractors,
    });

    const result = await getUrl.operation("/serie/ph-124364--from#s1-e3");
    assert.ok(result.url?.startsWith("/api/video?url="), `Expected /api/video MP4 proxy URL, got ${result.url}`);
    assert.equal(result.url?.includes("m3u8"), false);
    assert.equal(result.directSegments, false);
    assert.ok(result.url?.includes(encodeURIComponent("https://doodstream.com/")));
  });
});
