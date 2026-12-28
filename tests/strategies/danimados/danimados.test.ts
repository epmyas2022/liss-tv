import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GetAll,
  GetUrl,
  buildDanimadosListPath,
  extractDanimadosPlayerOptions,
  parseDanimadosCatalogHtml,
  parseDanimadosDetailHtml,
  toArchiveDirectMp4Url,
} from "@/strategies/danimados/index";

const SAMPLE_CATALOG_HTML = `
<html><body>
  <article>
    <div class="image"><a href="https://danimados.cc/series/los-picapiedra/"><img src="https://image.tmdb.org/t/p/w92/fp.jpg" alt="Los Picapiedra"></a></div>
    <div class="details">
      <div class="title"><a href="https://danimados.cc/series/los-picapiedra/">Los Picapiedra</a></div>
      <div class="meta"><span class="rating">IMDb 8.0</span><span class="year">1960</span></div>
    </div>
  </article>
  <a href="https://danimados.cc/series/page/4/">4</a>
</body></html>
`;

const SAMPLE_DETAIL_HTML = `
<html>
<head><meta property="og:image" content="https://image.tmdb.org/t/p/w500/fp.jpg"></head>
<body>
  <h1>Los Picapiedra</h1>
  <span class="date">1960</span>
  <div class="wp-content"><p>Una familia moderna en la Edad de Piedra.</p></div>
  <div class="sgeneros"><a href="/genero/animacion/">Animación</a><a href="/genero/comedia/">Comedia</a></div>
  <ul>
    <li>
      <a href="https://danimados.cc/episodios/los-picapiedra-1x1/"><img src="https://image.tmdb.org/t/p/w185/ep1.jpg"></a>
      <div class="episodiotitle"><a href="https://danimados.cc/episodios/los-picapiedra-1x1/">El Pica-Avión</a></div>
    </li>
  </ul>
</body></html>
`;

const SAMPLE_EPISODE_HTML = `
<li data-type="tv" data-post="8594" data-nume="1">Opción 1</li>
`;

describe("Danimados provider", () => {
  it("builds list, genre, pagination, and search paths", () => {
    assert.equal(buildDanimadosListPath(), "/series/");
    assert.equal(buildDanimadosListPath(undefined, undefined, 2), "/series/page/2/");
    assert.equal(buildDanimadosListPath("picapiedra"), "/?s=picapiedra");
    assert.equal(buildDanimadosListPath("picapiedra", undefined, 2), "/page/2/?s=picapiedra");
  });

  it("parses series cards with dn-- prefix and upgrades small TMDB thumbnails", () => {
    const res = parseDanimadosCatalogHtml(SAMPLE_CATALOG_HTML, 1);
    assert.equal(res.movies.length, 1);
    assert.equal(res.movies[0].link, "serie/dn--los-picapiedra");
    assert.equal(res.movies[0].image, "https://image.tmdb.org/t/p/w500/fp.jpg");
    assert.equal(res.movies[0].rating, "8.0");
    assert.equal(res.movies[0].year, "1960");
    assert.equal(res.lastPageNumber, 4);
  });

  it("parses detail page episodes grouped by season", () => {
    const detail = parseDanimadosDetailHtml(SAMPLE_DETAIL_HTML, "serie/dn--los-picapiedra");
    assert.equal(detail.title, "Los Picapiedra");
    assert.equal(detail.episodes?.length, 1);
    assert.equal(detail.episodes?.[0].episodes[0].title, "El Pica-Avión");
    assert.equal(detail.episodes?.[0].episodes[0].numberEpisode, "1x01");
  });

  it("extracts DooPlay options and resolves Archive.org direct MP4", async () => {
    assert.deepEqual(extractDanimadosPlayerOptions(SAMPLE_EPISODE_HTML), [
      { postId: "8594", nume: "1", type: "tv" },
    ]);
    assert.equal(
      toArchiveDirectMp4Url("https://archive.org/embed/item/ep1.mp4"),
      "https://archive.org/download/item/ep1.mp4",
    );

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("admin-ajax.php")) {
        return new Response(
          JSON.stringify({ embed_url: "https://archive.org/embed/item/ep1.mp4" }),
          { status: 200 },
        );
      }
      if (url.includes("archive.org/download")) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { "content-type": "video/mp4" },
        });
      }
      return new Response(SAMPLE_EPISODE_HTML, { status: 200 });
    };

    const getUrl = new GetUrl({ fetchFn: mockFetch });
    const resolved = await getUrl.operation("serie/dn--los-picapiedra#s1-e1");
    assert.ok(resolved.url?.includes("/api/video?"));
    assert.equal(resolved.headers?.Referer, "https://archive.org/");
  });

  it("returns undefined cleanly when GetAll fails", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("timeout");
    };
    assert.equal(await new GetAll({ fetchFn: failingFetch }).operation("x"), undefined);
  });
});
