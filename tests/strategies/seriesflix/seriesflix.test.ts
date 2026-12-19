import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import { buildProviderInfoList } from "@/services/cross-provider.service";
import { SeriesflixError } from "@/strategies/seriesflix/client";
import {
  GetAll,
  buildSeriesflixCanonicalLink,
  normalizeSeriesflixImageUrl,
  resolveSeriesflixListPath,
} from "@/strategies/seriesflix/get-all.operation";
import {
  GetDetail,
  extractSeriesflixSeasonLinks,
  parseSeriesflixSeasonEpisodes,
  toSeriesflixUpstreamUrl,
} from "@/strategies/seriesflix/get-detail.operation";
import {
  GetUrl,
  parseSeriesflixEmbedOptions,
} from "@/strategies/seriesflix/get-url.operation";
import {
  decodeNuploadHlsFromHtml,
  extractIframeFallbackFromNuploadUrl,
  extractIframeFromNuploadHtml,
  extractNuploadM3u8,
  extractNuploadWatchTarget,
} from "@/strategies/seriesflix/nupload.extractor";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

function encodeNuploadHost(hostUrl: string, offset: number): string[] {
  return Array.from(hostUrl).map((ch) => {
    const num = ch.charCodeAt(0) + offset;
    return Buffer.from(`x${num}y`, "utf8").toString("base64");
  });
}

describe("SeriesFlix provider strategies", () => {
  it("resolves catalog, genre, and search paths, canonical sf-- links, and provider inference", () => {
    assert.equal(resolveSeriesflixListPath({ page: 1 }), "/series-online/");
    assert.equal(resolveSeriesflixListPath({ slug: "series", page: 2 }), "/series-online/page/2/");
    assert.equal(resolveSeriesflixListPath({ slug: "comedia", page: 3 }), "/genero/comedia/page/3/");
    assert.equal(resolveSeriesflixListPath({ search: "breaking bad", page: 1 }), "/?s=breaking%20bad");
    assert.equal(
      resolveSeriesflixListPath({ search: "breaking bad", page: 2 }),
      "/page/2/?s=breaking%20bad",
    );

    assert.equal(
      buildSeriesflixCanonicalLink("https://seriesflixhd.homes/serie/breaking-bad/"),
      "/serie/sf--breaking-bad",
    );
    assert.equal(
      buildSeriesflixCanonicalLink("/serie/sf--the-office/"),
      "/serie/sf--the-office",
    );
    assert.equal(buildSeriesflixCanonicalLink("/episodio/breaking-bad-1x1/"), null);

    assert.equal(
      toSeriesflixUpstreamUrl("/serie/sf--breaking-bad#s1-e1"),
      "https://seriesflixhd.homes/serie/breaking-bad/",
    );
    assert.equal(
      toSeriesflixUpstreamUrl("/episodio/sf--breaking-bad-1x1"),
      "https://seriesflixhd.homes/episodio/breaking-bad-1x1/",
    );
    assert.equal(
      normalizeSeriesflixImageUrl("//image.tmdb.org/t/p/w300/abc.jpg"),
      "https://image.tmdb.org/t/p/w300/abc.jpg",
    );
    assert.equal(
      normalizeSeriesflixImageUrl("/wp-content/uploads/poster.jpg"),
      "https://seriesflixhd.homes/wp-content/uploads/poster.jpg",
    );
    assert.equal(inferProviderFromLink("/serie/sf--breaking-bad"), "seriesflix");
    assert.equal(
      getPlayerHref("/serie/sf--breaking-bad#s1-e1"),
      "/serie/sf--breaking-bad/player",
    );
  });

  it("GetAll parses series cards, strips 'Serie ' prefix, deduplicates, and computes pagination", async () => {
    const html = `
      <html><body>
        <ul class="MovieList">
          <li>
            <article class="TPost">
              <a href="https://seriesflixhd.homes/serie/breaking-bad/">
                <img data-src="//image.tmdb.org/t/p/w300/bb.jpg" />
                <h2 class="Title">Serie Breaking Bad</h2>
                <span class="Qlty Yr">2008</span>
                <span class="Vote">8.9</span>
              </a>
            </article>
          </li>
          <li>
            <article class="TPost">
              <a href="https://seriesflixhd.homes/serie/breaking-bad/">
                <h2 class="Title">Serie Breaking Bad</h2>
              </a>
            </article>
          </li>
          <li>
            <article class="TPost">
              <a href="https://seriesflixhd.homes/serie/the-office/">
                <img src="https://image.tmdb.org/t/p/w300/office.jpg" />
                <h2 class="Title">The Office</h2>
                <span class="Info"><span class="Date">2005</span></span>
              </a>
            </article>
          </li>
        </ul>
        <div class="nav-links">
          <a href="https://seriesflixhd.homes/series-online/page/2/">2</a>
          <a href="https://seriesflixhd.homes/series-online/page/100/">100</a>
        </div>
      </body></html>
    `;
    const fakeFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

    const strategy = new GetAll({ fetchFn: fakeFetch });
    const result = await strategy.operation(undefined, "series", 1);

    assert.ok(result);
    assert.equal(result.movies.length, 2);
    assert.equal(result.lastPageNumber, 100);
    assert.equal(result.hasMore, true);
    assert.equal(result.movies[0]?.title, "Breaking Bad");
    assert.equal(result.movies[0]?.link, "/serie/sf--breaking-bad");
    assert.equal(result.movies[0]?.image, "https://image.tmdb.org/t/p/w300/bb.jpg");
    assert.equal(result.movies[0]?.year, "2008");
    assert.equal(result.movies[0]?.rating, "8.9");
    assert.equal(result.movies[0]?.type, "serie");
    assert.equal(result.movies[0]?.provider, "seriesflix");
    assert.equal(result.movies[1]?.title, "The Office");
  });

  it("GetAll returns undefined when upstream fails", async () => {
    const fakeFetch = (async () => new Response("Server Error", { status: 500 })) as typeof fetch;
    const strategy = new GetAll({ fetchFn: fakeFetch });
    const result = await strategy.operation(undefined, undefined, 1);
    assert.equal(result, undefined);
  });

  it("GetDetail parses series metadata and fetches multiple season pages in order", async () => {
    const serieHtml = `
      <html><body>
        <article class="TPost">
          <h1 class="Title">Serie Breaking Bad</h1>
          <div class="Image"><figure><img src="//image.tmdb.org/t/p/w300/bb-poster.jpg" /></figure></div>
          <div class="TPostBg"><img src="//image.tmdb.org/t/p/w1280/bb-bg.jpg" /></div>
          <div class="Description"><p>Un profesor de química se convierte en fabricante.</p></div>
          <div class="Info"><span class="Date">2008</span><span class="Vote">8.9</span></div>
          <div class="Genre"><a href="/genero/drama/">Drama</a><a href="/genero/crimen/">Crimen</a></div>
          <div class="Seasons">
            <a href="https://seriesflixhd.homes/temporada/breaking-bad-2/">Temporada 2</a>
            <a href="https://seriesflixhd.homes/temporada/breaking-bad-1/">Temporada 1</a>
          </div>
        </article>
      </body></html>
    `;

    const season1Html = `
      <table class="TPTblCn"><tbody>
        <tr>
          <td><span class="Num">2</span></td>
          <td class="MvTbImg"><img src="//image.tmdb.org/t/p/w300/ep12.jpg" /></td>
          <td class="MvTbTtl"><a href="https://seriesflixhd.homes/episodio/breaking-bad-1x2/">El gato está en la bolsa</a></td>
        </tr>
        <tr>
          <td><span class="Num">1</span></td>
          <td class="MvTbImg"><img data-src="//image.tmdb.org/t/p/w300/ep11.jpg" /></td>
          <td class="MvTbTtl"><a href="https://seriesflixhd.homes/episodio/breaking-bad-1x1/">Piloto</a></td>
        </tr>
      </tbody></table>
    `;

    const season2Html = `
      <table class="TPTblCn"><tbody>
        <tr>
          <td><span class="Num">1</span></td>
          <td class="MvTbTtl"><a href="https://seriesflixhd.homes/episodio/breaking-bad-2x1/">Siete treinta y siete</a></td>
        </tr>
      </tbody></table>
    `;

    assert.deepEqual(
      extractSeriesflixSeasonLinks(serieHtml).map((s) => s.season),
      [1, 2],
    );
    assert.equal(
      parseSeriesflixSeasonEpisodes(season1Html, 1, "breaking-bad", "fallback.jpg").length,
      2,
    );

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/temporada/breaking-bad-1")) return new Response(season1Html, { status: 200 });
      if (url.includes("/temporada/breaking-bad-2")) return new Response(season2Html, { status: 200 });
      if (url.includes("/serie/breaking-bad")) return new Response(serieHtml, { status: 200 });
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const detail = await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/sf--breaking-bad");
    assert.ok(detail);
    assert.equal(detail.title, "Breaking Bad");
    assert.equal(detail.caption, "Un profesor de química se convierte en fabricante.");
    assert.equal(detail.year, "2008");
    assert.equal(detail.rating, "8.9");
    assert.deepEqual(detail.tags, ["Drama", "Crimen"]);
    assert.equal(detail.episodes?.length, 2);
    assert.equal(detail.episodes?.[0]?.season, "1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.numberEpisode, "1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.title, "Piloto");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.link, "/serie/sf--breaking-bad#s1-e1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.context?.episodeSlug, "breaking-bad-1x1");
    assert.equal(detail.episodes?.[1]?.season, "2");
    assert.equal(
      detail.episodes?.[1]?.episodes[0]?.image,
      "https://image.tmdb.org/t/p/w300/bb-poster.jpg",
    );

    const missing = await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/sf--missing");
    assert.equal(missing, undefined);
  });

  it("decodes nupload obfuscated HLS URLs and extracts iframe fallbacks", async () => {
    const targetHost = "https://sj2.ibra.lat/";
    const offset = 4215;
    const encodedArr = encodeNuploadHost(targetHost, offset);
    const nuploadHtml = `
      <html><body><script>
        var _0xabc = ${JSON.stringify(encodedArr)};
        var out = "";
        _0xabc.forEach(function(v){ out += String.fromCharCode(parseInt(atob(v).replace(/\\D/g,'')) - ${offset}); });
        var sesz = "tok_12345_abc";
      </script></body></html>
    `;

    assert.equal(
      decodeNuploadHlsFromHtml(nuploadHtml),
      "https://sj2.ibra.lat/?s=tok_12345_abc",
    );
    assert.equal(decodeNuploadHlsFromHtml("<html>no player</html>"), null);

    assert.equal(
      extractIframeFallbackFromNuploadUrl(
        "https://nupload.my/iframe/?url=https%3A%2F%2Fdood.li%2Fe%2Fabc123",
      ),
      "https://dood.li/e/abc123",
    );
    assert.equal(extractIframeFallbackFromNuploadUrl("https://nupload.my/watch/xyz"), null);

    const fakeFetch = (async () => new Response(nuploadHtml, { status: 200 })) as typeof fetch;
    const extracted = await extractNuploadM3u8("https://nupload.my/watch/test123", fakeFetch);
    assert.deepEqual(extracted, {
      url: "https://sj2.ibra.lat/?s=tok_12345_abc",
      referer: "https://nupload.my/",
    });

    const iframeWatchHtml = `<html><body><iframe src="https://voe.sx/e/abc123def456"></iframe></body></html>`;
    assert.equal(extractIframeFromNuploadHtml(iframeWatchHtml), "https://voe.sx/e/abc123def456");
    const iframeTarget = await extractNuploadWatchTarget(
      "https://nupload.my/watch/wrapped1",
      (async () => new Response(iframeWatchHtml, { status: 200 })) as typeof fetch,
    );
    assert.deepEqual(iframeTarget, {
      kind: "iframe",
      iframeUrl: "https://voe.sx/e/abc123def456",
      referer: "https://nupload.my/",
    });
  });

  it("GetUrl decodes base64 player options, prioritizes language + /watch/, and returns proxied HLS with directSegments=false", async () => {
    const watchEsp = Buffer.from("https://nupload.my/watch/esp1", "utf8").toString("base64");
    const iframeLat = Buffer.from(
      "https://nupload.my/iframe/?url=https%3A%2F%2Funknown.host%2Fe%2F1",
      "utf8",
    ).toString("base64");
    const watchLat = Buffer.from("https://nupload.my/watch/lat1", "utf8").toString("base64");

    const episodeHtml = `
      <html><body>
        <button class="Button sgty" data-url="${watchEsp}">01 CASTELLANOHD • Principal</button>
        <button class="Button sgty" data-url="${iframeLat}">02 LATINOHD • Waaw</button>
        <button class="Button sgty" data-url="${watchLat}">03 LATINOHD • Principal</button>
      </body></html>
    `;

    const parsedOptions = parseSeriesflixEmbedOptions(episodeHtml);
    assert.equal(parsedOptions.length, 3);
    assert.equal(parsedOptions[0]?.language, "ESP");
    assert.equal(parsedOptions[2]?.language, "LAT");
    assert.equal(parsedOptions[2]?.decodedUrl, "https://nupload.my/watch/lat1");

    const latHtml = `<script>var a = ${JSON.stringify(encodeNuploadHost("https://sj2.ibra.lat/", 1000))}; parseInt(atob(x).replace(/\\D/g,'')) - 1000; var sesz = "latTok";</script>`;
    const espHtml = `<script>var a = ${JSON.stringify(encodeNuploadHost("https://sj3.ibra.lat/", 1000))}; parseInt(atob(x).replace(/\\D/g,'')) - 1000; var sesz = "espTok";</script>`;

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/episodio/breaking-bad-1x1")) {
        return new Response(episodeHtml, { status: 200 });
      }
      if (url === "https://nupload.my/watch/lat1") {
        return new Response(latHtml, { status: 200 });
      }
      if (url === "https://nupload.my/watch/esp1") {
        return new Response(espHtml, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const strategy = new GetUrl({
      fetchFn: fakeFetch,
      healthChecker: async () => true,
    });

    const result = await strategy.operation("/serie/sf--breaking-bad#s1-e1", {
      detailContext: { episodeSlug: "breaking-bad-1x1" },
    });

    assert.equal(result.directSegments, false);
    assert.equal(result.referer, "https://nupload.my/");
    assert.ok(result.url);
    assert.ok(result.url.startsWith("/api/video/m3u8?url="));
    assert.ok(result.url.includes(encodeURIComponent("https://sj2.ibra.lat/?s=latTok")));
    assert.ok(result.fallbackUrl?.includes(encodeURIComponent("https://sj3.ibra.lat/?s=espTok")));
  });

  it("GetUrl throws SeriesflixError(404) when no options exist and 422 when all streams fail health checks", async () => {
    const emptyFetch = (async () => new Response("<html><body>Empty</body></html>", { status: 200 })) as typeof fetch;
    await assert.rejects(
      () => new GetUrl({ fetchFn: emptyFetch }).operation("/serie/sf--empty#s1-e1"),
      (err: unknown) => err instanceof SeriesflixError && err.statusCode === 404,
    );

    const watchLat = Buffer.from("https://nupload.my/watch/dead1", "utf8").toString("base64");
    const epHtml = `<button class="Button sgty" data-url="${watchLat}">01 LATINOHD • Principal</button>`;
    const nuploadHtml = `<script>var a = ${JSON.stringify(encodeNuploadHost("https://sj2.ibra.lat/", 500))}; parseInt(atob(x).replace(/\\D/g,'')) - 500; var sesz = "deadTok";</script>`;
    const deadFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/episodio/")) return new Response(epHtml, { status: 200 });
      return new Response(nuploadHtml, { status: 200 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        new GetUrl({
          fetchFn: deadFetch,
          healthChecker: async () => false,
        }).operation("/serie/sf--dead#s1-e1"),
      (err: unknown) => err instanceof SeriesflixError && err.statusCode === 422,
    );
  });

  it("wires SeriesFlix into MovieContextFactory, DriverRegistry, and series-only capabilities", () => {
    const context = MovieContextFactory.driver("seriesflix");
    assert.equal(context.id, "seriesflix");
    assert.equal(context.name, "SeriesFlix");

    const available = DriverRegistry.getAvailableProviders();
    assert.ok(available.some((p) => p.id === "seriesflix"));

    const infoList = buildProviderInfoList(available);
    const sfInfo = infoList.find((p) => p.id === "seriesflix");
    assert.ok(sfInfo);
    assert.equal(sfInfo.enabled, true);
    assert.equal(sfInfo.supportsMovies, false);
    assert.equal(sfInfo.supportsSeries, true);
  });
});
