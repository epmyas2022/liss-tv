import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetDetail,
  extractCineHdPlusImdbId,
  parseCineHdPlusDetail,
  toCineHdPlusUpstreamPath,
} from "../../../strategies/cinehdplus/get-detail.operation.ts";

const SAMPLE_MOVIE_HTML = `
<html>
  <head>
    <meta property="og:title" content="Ver The Batman Online Gratis en Español - CineHDPlus" />
    <meta property="og:image" content="https://img.cinehdplus.stream/t/p/w1280/backdrop1.jpg" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"VideoObject","name":"The Batman","embedUrl":"https://playlatinsrc.co/movie/tt1877830"}
    </script>
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"Movie","name":"The Batman","description":"Cuando un asesino acecha a la élite de Gotham."}
    </script>
  </head>
  <body>
    <div class="chh-cover">
      <img src="https://img.cinehdplus.stream/t/p/w500/poster1.jpg" alt="The Batman" />
      <b class="chh-voto">★ <!-- -->7,8</b>
    </div>
    <div class="chh-dati">
      <h1>The Batman<span class="chh-anno"> (<!-- -->2022<!-- -->)</span> <span class="chh-h1sub">online gratis en español</span></h1>
      <div class="chh-gen">
        <a class="chh-gpill" href="/genero/crimen">Crimen</a>
        <a class="chh-gpill" href="/genero/misterio">Misterio</a>
        <a class="chh-gpill" href="/genero/thriller">Thriller</a>
        <a class="chh-gpill" href="/genero/accion">Acción</a>
        <a class="chh-gpill" href="/genero/drama">Drama</a>
        <a class="chh-gpill" href="/genero/crimen">Crimen</a>
      </div>
    </div>
  </body>
</html>
`;

const SAMPLE_SERIES_HTML = `
<html>
  <head>
    <meta property="og:image" content="https://img.cinehdplus.stream/t/p/w1280/sbackdrop.jpg" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"VideoObject","name":"Supernatural","embedUrl":"https://playlatinsrc.co/serial/tt0460681"}
    </script>
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"TVSeries","name":"Supernatural","description":"Sam y Dean Winchester cazan monstruos."}
    </script>
  </head>
  <body>
    <div class="chh-cover">
      <img src="https://img.cinehdplus.stream/t/p/w500/sposter.jpg" alt="Supernatural" />
      <b class="chh-voto">★ 8.4</b>
    </div>
    <div class="chh-dati">
      <h1>Supernatural<span class="chh-anno"> (2005)</span> <span class="chh-h1sub">online gratis en español</span></h1>
      <div class="chh-gen">
        <a class="chh-gpill" href="/genero/drama">Drama</a>
        <a class="chh-gpill" href="/genero/misterio">Misterio</a>
      </div>
    </div>
    <aside class="ce" id="episodios">
      <ol class="ce-lista">
        <li>
          <a href="/serie/1622-ver-supernatural-online/temporada-1/episodio-1#ver">
            <span class="ce-foto"><img src="https://img.cinehdplus.stream/t/p/w300/ep1.jpg" /></span>
            <span class="ce-txt"><b>1x01<!-- --> · Piloto</b><small>46 min</small></span>
          </a>
        </li>
        <li>
          <a href="/serie/1622-ver-supernatural-online/temporada-1/episodio-2#ver">
            <span class="ce-foto"><img src="https://img.cinehdplus.stream/t/p/w300/ep2.jpg" /></span>
            <span class="ce-txt"><b>1x02 · Wendigo</b><small>44 min</small></span>
          </a>
        </li>
      </ol>
    </aside>
    <script>self.__next_f.push([1,${JSON.stringify(
      JSON.stringify({
        stagioni: [
          {
            season_number: 0,
            name: "Especiales",
            overview: "Extras",
            poster_path: null,
            disponibili: 1,
            totali: 1,
          },
          {
            season_number: 1,
            name: "Temporada 1",
            overview: 'Lo sobrenatural..."cita"',
            poster_path: "/s1poster.jpg",
            disponibili: 2,
            totali: 2,
          },
          {
            season_number: 2,
            name: "Temporada 2",
            overview: "Segunda temporada",
            poster_path: "/s2poster.jpg",
            disponibili: 3,
            totali: 3,
          },
        ],
      }),
    )}])</script>
  </body>
</html>
`;

test("toCineHdPlusUpstreamPath maps movie, series, hash, and absolute URLs", () => {
  assert.deepEqual(toCineHdPlusUpstreamPath("/pelicula/414906-ver-the-batman-online"), {
    upstreamPath: "/film/414906-ver-the-batman-online",
    slug: "414906-ver-the-batman-online",
    isSeries: false,
  });
  assert.deepEqual(toCineHdPlusUpstreamPath("/serie/1622-ver-supernatural-online#s2-e5"), {
    upstreamPath: "/serie/1622-ver-supernatural-online",
    slug: "1622-ver-supernatural-online",
    isSeries: true,
  });
  assert.deepEqual(
    toCineHdPlusUpstreamPath("https://cinehdplus.stream/film/414906-ver-the-batman-online"),
    {
      upstreamPath: "/film/414906-ver-the-batman-online",
      slug: "414906-ver-the-batman-online",
      isSeries: false,
    },
  );
});

test("parseCineHdPlusDetail parses movie metadata, JSON-LD, IMDb ID, tags cap, and leaves movieUrl undefined", () => {
  const detail = parseCineHdPlusDetail(
    SAMPLE_MOVIE_HTML,
    "/pelicula/414906-ver-the-batman-online",
  );
  assert.ok(detail);
  assert.equal(detail.title, "The Batman");
  assert.equal(detail.caption, "Cuando un asesino acecha a la élite de Gotham.");
  assert.equal(detail.image, "https://img.cinehdplus.stream/t/p/w500/poster1.jpg");
  assert.equal(
    detail.backgroundImage,
    "https://img.cinehdplus.stream/t/p/original/backdrop1.jpg",
  );
  assert.equal(detail.year, "2022");
  assert.equal(detail.rating, "7.8");
  assert.deepEqual(detail.tags, ["Crimen", "Misterio", "Thriller", "Acción"]);
  assert.equal(detail.movieUrl, undefined);
  assert.equal(detail.provider, "cinehdplus");
  assert.deepEqual(detail.context, {
    provider: "cinehdplus",
    slug: "414906-ver-the-batman-online",
    upstreamPath: "/film/414906-ver-the-batman-online",
    imdbId: "tt1877830",
    embedUrl: "https://playlatinsrc.co/movie/tt1877830",
    mediaType: "movie",
  });
});

test("parseCineHdPlusDetail rejects empty or site-name titles", () => {
  const invalid = parseCineHdPlusDetail(
    "<html><body><h1>CineHDPlus</h1></body></html>",
    "/pelicula/1-ver-x-online",
  );
  assert.equal(invalid, undefined);
});

test("parseCineHdPlusDetail parses multi-season RSC stagioni with escaped quotes and enriches Season 1 from ce-lista", () => {
  const detail = parseCineHdPlusDetail(
    SAMPLE_SERIES_HTML,
    "/serie/1622-ver-supernatural-online",
  );
  assert.ok(detail);
  assert.equal(detail.title, "Supernatural");
  assert.equal(detail.provider, "cinehdplus");
  assert.ok(detail.episodes);
  assert.equal(detail.episodes.length, 2);

  const [season1, season2] = detail.episodes;
  assert.equal(season1.season, "1");
  assert.equal(season1.episodes.length, 2);
  assert.equal(season1.episodes[0].numberEpisode, "1");
  assert.equal(season1.episodes[0].title, "Piloto");
  assert.equal(season1.episodes[0].image, "https://img.cinehdplus.stream/t/p/w300/ep1.jpg");
  assert.equal(season1.episodes[0].link, "/serie/1622-ver-supernatural-online#s1-e1");
  assert.deepEqual(season1.episodes[0].context, {
    provider: "cinehdplus",
    slug: "1622-ver-supernatural-online",
    imdbId: "tt0460681",
    embedUrl: "https://playlatinsrc.co/serial/tt0460681",
    season: 1,
    episode: 1,
  });
  assert.equal(season1.episodes[1].title, "Wendigo");

  assert.equal(season2.season, "2");
  assert.equal(season2.episodes.length, 3);
  assert.equal(season2.episodes[0].numberEpisode, "1");
  assert.equal(season2.episodes[0].title, "Episodio 1");
  assert.equal(season2.episodes[0].image, "https://img.cinehdplus.stream/t/p/w500/s2poster.jpg");
  assert.equal(season2.episodes[2].link, "/serie/1622-ver-supernatural-online#s2-e3");
});

test("parseCineHdPlusDetail falls back to ce-lista Season 1 when stagioni is absent", () => {
  const withoutStagioni = SAMPLE_SERIES_HTML.replace(/<script>self\.__next_f[\s\S]*?<\/script>/, "");
  const detail = parseCineHdPlusDetail(
    withoutStagioni,
    "/serie/1622-ver-supernatural-online",
  );
  assert.ok(detail?.episodes);
  assert.equal(detail.episodes.length, 1);
  assert.equal(detail.episodes[0].season, "1");
  assert.equal(detail.episodes[0].episodes.length, 2);
  assert.equal(detail.episodes[0].episodes[0].title, "Piloto");
});

test("extractCineHdPlusImdbId falls back to scanning raw HTML when JSON-LD is missing", () => {
  const res = extractCineHdPlusImdbId(
    '<iframe src="https://playlatinsrc.co/movie/tt0468569?lang=latino"></iframe>',
  );
  assert.equal(res.imdbId, "tt0468569");
  assert.equal(res.embedUrl, "https://playlatinsrc.co/movie/tt0468569?lang=latino");
});

test("extractCineHdPlusImdbId ignores non-IMDb trailer VideoObject and falls back to playlatinsrc HTML or second VideoObject", () => {
  const htmlWithTrailerAndIframe = `
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"VideoObject","name":"Trailer","embedUrl":"https://www.youtube.com/embed/dQw4w9WgXcQ"}
    </script>
    <iframe src="https://playlatinsrc.co/movie/tt1877830?lang=latino"></iframe>
  `;
  const fromFallback = extractCineHdPlusImdbId(htmlWithTrailerAndIframe);
  assert.equal(fromFallback.imdbId, "tt1877830");
  assert.equal(fromFallback.embedUrl, "https://playlatinsrc.co/movie/tt1877830?lang=latino");

  const htmlWithTwoVideoObjects = `
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"VideoObject","name":"Main","embedUrl":"https://playlatinsrc.co/movie/tt0468569"}
    </script>
    <script type="application/ld+json">
      {"@context":"https://schema.org","@type":"VideoObject","name":"Trailer","embedUrl":"https://www.youtube.com/embed/abc123"}
    </script>
  `;
  const fromPreferred = extractCineHdPlusImdbId(htmlWithTwoVideoObjects);
  assert.equal(fromPreferred.imdbId, "tt0468569");
  assert.equal(fromPreferred.embedUrl, "https://playlatinsrc.co/movie/tt0468569");
});

test("GetDetail.operation fetches upstream path and returns undefined on error", async () => {
  let fetchedUrl = "";
  const getDetail = new GetDetail((async (input: string | URL | Request) => {
    fetchedUrl = String(input);
    return new Response(SAMPLE_MOVIE_HTML, { status: 200 });
  }) as typeof fetch);

  const detail = await getDetail.operation("/pelicula/414906-ver-the-batman-online");
  assert.equal(fetchedUrl, "https://cinehdplus.stream/film/414906-ver-the-batman-online");
  assert.equal(detail?.title, "The Batman");

  const failing = new GetDetail((async () => {
    throw new Error("network down");
  }) as typeof fetch);
  assert.equal(await failing.operation("/pelicula/414906-ver-the-batman-online"), undefined);
});
