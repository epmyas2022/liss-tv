import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildRetrotveListPath,
  parseRetrotveCatalog,
  GetAll,
} from "@/strategies/retrotve/get-all.operation";
import {
  parseRetrotveDetail,
  toRetrotveUpstreamUrl,
} from "@/strategies/retrotve/get-detail.operation";
import { extractSendvidMp4 } from "@/strategies/retrotve/extractors";
import { GetUrl, parseRetrotveTrembedUrls } from "@/strategies/retrotve/get-url.operation";
import { RetrotveError } from "@/strategies/retrotve/client";

const SAMPLE_CATALOG_HTML = `
<div>
  <article class="TPost C">
    <a href="https://retrotve.com/pelicula/criaturas-rastreras/">
      <div class="Image"><img src="//image.tmdb.org/t/p/w185/criaturas.jpg" alt="Criaturas Rastreras"></div>
      <h3 class="Title">Criaturas Rastreras</h3>
      <span class="Year">2006</span>
    </a>
  </article>
  <article class="TPost C">
    <a href="https://retrotve.com/serie/los-picapiedra/">
      <div class="Image"><img data-src="https://retrotve.com/wp-content/uploads/pica.webp" alt="Los Picapiedra"></div>
      <h3 class="Title">Los Picapiedra</h3>
      <span class="Year">1960</span>
    </a>
  </article>
</div>
<div class="pagination"><a href="https://retrotve.com/peliculas/page/2/">2</a><a href="https://retrotve.com/peliculas/page/13/">13</a></div>
`;

const SAMPLE_SERIES_DETAIL_HTML = `
<html>
  <h1 class="Title">Los Picapiedra</h1>
  <div class="Image"><img src="https://retrotve.com/wp-content/uploads/pica.webp"></div>
  <div class="Description"><p>La familia prehistórica de Piedradura.</p></div>
  <span class="Date">1960</span>
  <div class="Wdgt AABox">
    <div class="Title">Season 1</div>
    <table>
      <tr>
        <td><span class="Num">1</span></td>
        <td class="MvTbImg B"><a href="https://retrotve.com/seriestv/los-picapiedra-1x1/"><img src="//image.tmdb.org/t/p/w185/ep1.jpg"></a></td>
        <td class="MvTbTtl"><a href="https://retrotve.com/seriestv/los-picapiedra-1x1/">El Pica-Avión</a><span>1960</span></td>
      </tr>
    </table>
  </div>
</html>
`;

const SAMPLE_EPISODE_HTML = `
<html>
  <div class="TPlayer">
    <iframe src="https://retrotve.com/?trembed=0&amp;trid=10872&amp;trtype=2"></iframe>
  </div>
</html>
`;

describe("RetroTVE provider", () => {
  it("builds list, series, genre, pagination, and search paths", () => {
    assert.equal(buildRetrotveListPath(), "/peliculas/");
    assert.equal(buildRetrotveListPath(undefined, "peliculas", 2), "/peliculas/page/2/");
    assert.equal(buildRetrotveListPath(undefined, "series"), "/lista-de-series/");
    assert.equal(buildRetrotveListPath(undefined, "series", 3), "/lista-de-series/page/3/");
    assert.equal(buildRetrotveListPath("picapiedra", undefined, 1), "/?s=picapiedra");
    assert.equal(buildRetrotveListPath("picapiedra", undefined, 2), "/page/2/?s=picapiedra");
  });

  it("parses movie and series cards, normalizes protocol-relative images, and reads pagination", () => {
    const res = parseRetrotveCatalog(SAMPLE_CATALOG_HTML, 1);
    assert.equal(res.movies.length, 2);
    assert.equal(res.lastPageNumber, 13);
    assert.equal(res.hasMore, true);
    assert.equal(res.movies[0].link, "/pelicula/rtv--criaturas-rastreras");
    assert.equal(res.movies[0].type, "movie");
    assert.equal(res.movies[0].image, "https://image.tmdb.org/t/p/w185/criaturas.jpg");
    assert.equal(res.movies[1].link, "/serie/rtv--los-picapiedra");
    assert.equal(res.movies[1].type, "serie");
    assert.equal(res.movies[1].provider, "retrotve");
  });

  it("parses series detail seasons and episode slugs cleanly", () => {
    assert.equal(
      toRetrotveUpstreamUrl("/serie/rtv--los-picapiedra"),
      "https://retrotve.com/serie/los-picapiedra/",
    );
    const detail = parseRetrotveDetail(SAMPLE_SERIES_DETAIL_HTML, "/serie/rtv--los-picapiedra");
    assert.ok(detail);
    assert.equal(detail.title, "Los Picapiedra");
    assert.equal(detail.type, "serie");
    assert.equal(detail.episodes?.length, 1);
    assert.equal(detail.episodes?.[0].episodes[0].title, "El Pica-Avión");
    assert.equal(detail.episodes?.[0].episodes[0].image, "https://image.tmdb.org/t/p/w185/ep1.jpg");
    assert.equal(detail.episodes?.[0].episodes[0].context?.episodeSlug, "los-picapiedra-1x1");
  });

  it("extracts direct MP4 URL from sendvid embed HTML", async () => {
    const svHtml = `<html><source src="https://videos2.sendvid.com/83/06/f74vmi10.mp4?hash=abc" type="video/mp4"></html>`;
    const mp4 = await extractSendvidMp4(
      "https://sendvid.com/embed/f74vmi10",
      (async () => new Response(svHtml, { status: 200 })) as typeof fetch,
    );
    assert.equal(mp4, "https://videos2.sendvid.com/83/06/f74vmi10.mp4?hash=abc");
  });

  it("resolves ToroPlay trembed iframe -> sendvid -> direct video proxy URL", async () => {
    const trembeds = parseRetrotveTrembedUrls(SAMPLE_EPISODE_HTML);
    assert.deepEqual(trembeds, ["https://retrotve.com/?trembed=0&trid=10872&trtype=2"]);

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/seriestv/los-picapiedra-1x1/")) {
        return new Response(SAMPLE_EPISODE_HTML, { status: 200 });
      }
      if (url.includes("trembed=0")) {
        return new Response(`<iframe src="//sendvid.com/embed/f74vmi10"></iframe>`, { status: 200 });
      }
      if (url.includes("sendvid.com/embed/f74vmi10")) {
        return new Response(
          `<source src="https://videos2.sendvid.com/83/06/f74vmi10.mp4?hash=abc">`,
          { status: 200 },
        );
      }
      return new Response("", { status: 404 });
    }) as typeof fetch;

    const getUrl = new GetUrl({ fetchFn: mockFetch, healthChecker: async () => true });
    const stream = await getUrl.operation("/serie/rtv--los-picapiedra#s1-e1", {
      detailContext: { episodeSlug: "los-picapiedra-1x1" },
    });

    assert.ok(stream.url?.startsWith("/api/video?"));
    assert.ok(stream.url?.includes("videos2.sendvid.com"));
    assert.equal(stream.directSegments, false);
  });

  it("throws typed RetrotveError when no trembed exists and returns undefined on GetAll error", async () => {
    const getUrl = new GetUrl({
      fetchFn: (async () => new Response("<html></html>", { status: 200 })) as typeof fetch,
      healthChecker: async () => false,
    });
    await assert.rejects(
      () => getUrl.operation("/pelicula/rtv--missing"),
      (err: unknown) => {
        assert.ok(err instanceof RetrotveError);
        assert.equal(err.statusCode, 404);
        return true;
      },
    );

    const getAll = new GetAll(async () => {
      throw new Error("network down");
    });
    assert.equal(await getAll.operation("picapiedra"), undefined);
  });
});
