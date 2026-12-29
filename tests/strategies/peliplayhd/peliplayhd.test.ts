import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  findHosterExtractor,
} from "@/strategies/_shared/extractors/index";
import {
  GetAll,
  GetDetail,
  GetUrl,
  buildPeliplayhdListPath,
  extractIframeSrcFromHtml,
  extractSeasonButtons,
  extractTrembedUrls,
  parsePeliplayhdCatalogHtml,
  parsePeliplayhdDetailHtml,
  parsePeliplayhdEpisodesFragment,
  toPeliplayhdUpstreamPath,
} from "@/strategies/peliplayhd/index";

const SAMPLE_CATALOG_HTML = `
<html><body>
  <article class="post dfx fcl movies">
    <header class="entry-header">
      <h2 class="entry-title">Halo</h2>
      <div class="entry-meta"><span class="vote"><span>TMDB</span> 8.299</span></div>
    </header>
    <div class="post-thumbnail or-1">
      <figure><img src="//image.tmdb.org/t/p/w500/halo.jpg" alt="Image Halo"></figure>
      <span class="year">2022</span>
    </div>
    <a href="https://peliplayhd.com/series/halo/" class="lnk-blk"></a>
  </article>
  <article class="post dfx fcl movies">
    <header class="entry-header">
      <h2 class="entry-title">Jumanji</h2>
    </header>
    <div class="post-thumbnail or-1">
      <figure><img src="https://image.tmdb.org/t/p/w500/jumanji.jpg" alt="Image Jumanji"></figure>
      <span class="year">1995</span>
    </div>
    <a href="https://peliplayhd.com/peliculas/jumanji-fx0/" class="lnk-blk"></a>
  </article>
  <a href="https://peliplayhd.com/peliculas/page/2/">2</a>
  <a href="https://peliplayhd.com/peliculas/page/507/">507</a>
</body></html>
`;

const SAMPLE_SERIES_DETAIL_HTML = `
<html>
<head>
  <meta property="og:image" content="https://peliplayhd.com/uploads/halo.jpg">
</head>
<body>
  <h1>Halo</h1>
  <span class="year">2022</span>
  <div class="description">La humanidad lucha contra el Pacto.</div>
  <div class="genres">
    <a href="/category/accion/">Acción</a>
    <a href="/category/sci-fi/">Sci-Fi</a>
    <a href="/category/drama/">Drama</a>
    <a href="/category/aventura/">Aventura</a>
    <a href="/category/fantasia/">Fantasía</a>
  </div>
  <a data-post="123" data-season="1">Temporada 1</a>
  <a data-post="123" data-season="2">Temporada 2</a>
  <li>
    <a href="https://peliplayhd.com/capitulos/halo-temporada-1-capitulo-1/">
      <h2 class="entry-title">Contacto</h2>
    </a>
  </li>
</body></html>
`;

const SAMPLE_PLAYER_PAGE_HTML = `
<html><body>
  <iframe src="https://peliplayhd.com/?trembed=0&#038;trid=9840&trtype=1"></iframe>
  <iframe src="https://peliplayhd.com/?trembed=1&#038;trid=9840&trtype=1"></iframe>
</body></html>
`;

const SAMPLE_TREMBED_HTML = `
<html><body><iframe src="https://fastream.to/embed-test123.html"></iframe></body></html>
`;

const SAMPLE_FASTREAM_HTML = `
<html><body><script>
const sources = [{file: "https://s40.fastream.to/hls2/01/test/master.m3u8?t=abc"}];
</script></body></html>
`;

describe("PeliPlayHD provider", () => {
  it("builds list, series, genre, pagination, and search paths", () => {
    assert.equal(buildPeliplayhdListPath(), "/peliculas/");
    assert.equal(buildPeliplayhdListPath(undefined, undefined, 4), "/peliculas/page/4/");
    assert.equal(buildPeliplayhdListPath(undefined, "series", 2), "/series/page/2/");
    assert.equal(buildPeliplayhdListPath("jumanji"), "/?s=jumanji");
    assert.equal(buildPeliplayhdListPath("jumanji", undefined, 2), "/page/2/?s=jumanji");
    assert.equal(toPeliplayhdUpstreamPath("pelicula/pph--jumanji-fx0"), "/peliculas/jumanji-fx0/");
    assert.equal(toPeliplayhdUpstreamPath("serie/pph--halo#s1-e1"), "/series/halo/");
  });

  it("parses movie and series cards with pph-- prefix, rating, and pagination", () => {
    const result = parsePeliplayhdCatalogHtml(SAMPLE_CATALOG_HTML, 1);
    assert.equal(result.movies.length, 2);
    assert.equal(result.movies[0].title, "Halo");
    assert.equal(result.movies[0].link, "serie/pph--halo");
    assert.equal(result.movies[0].type, "serie");
    assert.equal(result.movies[0].rating, "8.3");
    assert.equal(result.movies[0].image, "https://image.tmdb.org/t/p/w500/halo.jpg");
    assert.equal(result.movies[1].link, "pelicula/pph--jumanji-fx0");
    assert.equal(result.movies[1].type, "movie");
    assert.equal(result.lastPageNumber, 507);
    assert.equal(result.hasMore, true);
  });

  it("parses series detail, caps tags at 4, and extracts season buttons", () => {
    const detail = parsePeliplayhdDetailHtml(SAMPLE_SERIES_DETAIL_HTML, "serie/pph--halo");
    assert.equal(detail.title, "Halo");
    assert.equal(detail.type, "serie");
    assert.equal(detail.tags?.length, 4);
    assert.deepEqual(extractSeasonButtons(SAMPLE_SERIES_DETAIL_HTML), [
      { postId: "123", season: 1 },
      { postId: "123", season: 2 },
    ]);
    const eps = parsePeliplayhdEpisodesFragment(SAMPLE_SERIES_DETAIL_HTML, "halo", 1, "");
    assert.equal(eps.length, 1);
    assert.equal(eps[0].title, "Contacto");
    assert.equal(eps[0].numberEpisode, "1x01");
  });

  it("extracts trembed URLs, fastream embed, and resolves proxied HLS stream", async () => {
    const trembeds = extractTrembedUrls(SAMPLE_PLAYER_PAGE_HTML);
    assert.deepEqual(trembeds, [
      "https://peliplayhd.com/?trembed=0&trid=9840&trtype=1",
      "https://peliplayhd.com/?trembed=1&trid=9840&trtype=1",
    ]);
    assert.equal(
      extractIframeSrcFromHtml(SAMPLE_TREMBED_HTML),
      "https://fastream.to/embed-test123.html",
    );

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("trembed=")) {
        return new Response(SAMPLE_TREMBED_HTML, { status: 200 });
      }
      if (url.includes("fastream.to/embed-")) {
        return new Response(SAMPLE_FASTREAM_HTML, { status: 200 });
      }
      if (url.includes("master.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:6,\nseg1.ts\n", { status: 200 });
      }
      if (url.includes("seg1.ts")) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response(SAMPLE_PLAYER_PAGE_HTML, { status: 200 });
    };

    const getUrl = new GetUrl({ fetchFn: mockFetch });
    const resolved = await getUrl.operation("pelicula/pph--jumanji-fx0");
    assert.ok(resolved.url?.includes("/api/video/m3u8?"));
    assert.ok(resolved.url?.includes(encodeURIComponent("https://s40.fastream.to/hls2/01/test/master.m3u8?t=abc")));
    assert.equal(resolved.headers?.Referer, "https://fastream.to/");
  });

  it("loads all seasons via admin-ajax when fetching series detail", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("admin-ajax.php")) {
        return new Response(
          `<li><a href="https://peliplayhd.com/capitulos/halo-temporada-2-capitulo-1/"><h2 class="entry-title">Santuario</h2></a></li>`,
          { status: 200 },
        );
      }
      return new Response(SAMPLE_SERIES_DETAIL_HTML, { status: 200 });
    };
    const getDetail = new GetDetail({ fetchFn: mockFetch });
    const detail = await getDetail.operation("serie/pph--halo");
    assert.equal(detail?.episodes?.length, 2);
  });

  it("returns undefined cleanly when GetAll fails", async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error("timeout");
    };
    const getAll = new GetAll({ fetchFn: failingFetch });
    assert.equal(await getAll.operation("jumanji"), undefined);
  });

  it("includes Vidara, Fastream, Dropload, and Supervideo in DEFAULT_HOSTER_EXTRACTORS and resolves non-fastream embeds in PeliPlayHD", async () => {
    assert.equal(findHosterExtractor("", "https://vidara.to/e/abc123", DEFAULT_HOSTER_EXTRACTORS)?.name, "vidara");
    assert.equal(findHosterExtractor("", "https://fastream.to/embed-abc.html", DEFAULT_HOSTER_EXTRACTORS)?.name, "fastream");
    assert.equal(findHosterExtractor("", "https://dropload.io/e/abc", DEFAULT_HOSTER_EXTRACTORS)?.name, "dropload");
    assert.equal(findHosterExtractor("", "https://supervideo.cc/e/abc", DEFAULT_HOSTER_EXTRACTORS)?.name, "supervideo");

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("trembed=")) {
        return new Response(
          `<html><body><iframe src="https://vidara.to/e/pphVidara1"></iframe></body></html>`,
          { status: 200 },
        );
      }
      if (url === "https://vidara.to/api/stream") {
        return new Response(
          JSON.stringify({ streaming_url: "https://cdn.vidara.test/hls/pph/master.m3u8" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("master.m3u8")) {
        return new Response("#EXTM3U\n#EXTINF:6,\nseg1.ts\n", { status: 200 });
      }
      if (url.includes("seg1.ts")) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response(SAMPLE_PLAYER_PAGE_HTML, { status: 200 });
    };

    const getUrl = new GetUrl({ fetchFn: mockFetch });
    const resolved = await getUrl.operation("pelicula/pph--dexter");
    assert.ok(resolved.url?.includes(encodeURIComponent("https://cdn.vidara.test/hls/pph/master.m3u8")));
    assert.equal(resolved.headers?.Referer, "https://vidara.to/");
  });
});
