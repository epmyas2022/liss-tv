import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetDetail,
  parsePelis182Detail,
  parsePelis182PlayerTargets,
  toPelis182UpstreamPath,
} from "../../../strategies/pelis182/get-detail.operation.ts";

const SAMPLE_MOVIE_HTML = `
<html>
  <head>
    <meta property="og:image" content="https://image.tmdb.org/t/p/w1280/backdrop1.jpg" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"Movie","name":"Clayface","description":"Fallback sinopsis."}]}
    </script>
  </head>
  <body>
    <img src="https://image.tmdb.org/t/p/w500/poster1.jpg" alt="Clayface" />
    <header>
      <h1 class="watch-title">Clayface</h1>
      <div class="watch-meta">
        <span>2026</span>
        <span>109 min</span>
        <span class="watch-rating"><span aria-hidden="true">★</span> 7.6<small>/10 · TMDb</small></span>
      </div>
      <nav class="watch-genres">
        <a href="https://pelis182.net/category/terror/">Terror</a>
        <span>Suspense</span>
        <a href="https://pelis182.net/category/ciencia-ficcion/">Ciencia ficción</a>
        <span>Drama</span>
        <span>Acción</span>
        <span>Terror</span>
      </nav>
    </header>
    <section class="theater" id="p182-theater">
      <div class="theater__screen">
        <iframe src="https://paulinito.com/player/LdKA3WKlkgOYBUb/" title="Reproductor"></iframe>
      </div>
      <div class="server-row">
        <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/BackupServer99/&quot;&gt;&lt;/iframe&gt;">Servidor 2</button>
      </div>
    </section>
    <section id="sinopsis">
      <p class="p182ms-text">Matt Hagen es un prometedor actor cuya vida cambia drásticamente.</p>
    </section>
  </body>
</html>
`;

const SAMPLE_SERIES_HTML = `
<html>
  <head>
    <meta property="og:image" content="https://image.tmdb.org/t/p/w1280/sbackdrop.jpg" />
    <script type="application/ld+json">
      {"@context":"https://schema.org","@graph":[{"@type":"TVSeason","name":"Nocturno – Temporada 1","description":"Un misterio nocturno."}]}
    </script>
  </head>
  <body>
    <img src="https://image.tmdb.org/t/p/w500/sposter.jpg" alt="Nocturno" />
    <h1 class="watch-title">Nocturno – Temporada 1</h1>
    <div class="watch-meta"><span>2026</span><span class="watch-rating">★ 7.8</span></div>
    <nav class="watch-genres"><a href="/category/drama/">Drama</a><span>Misterio</span></nav>
    <section class="theater">
      <div class="theater__screen">
        <iframe src="https://paulinito.com/player/a1Qu7DTHCWTHCa8/"></iframe>
      </div>
      <div class="server-row episode-row">
        <span>Selecciona un episodio:</span>
        <div role="group" aria-label="Episodios">
          <button type="button" class="server-button is-active" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/a1Qu7DTHCWTHCa8/&quot; width=&quot;1280&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X1" data-pending="false"><span class="p182-episode-label">T1X1</span></button>
          <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/aS0tFGlVGgaqqbf/&quot; width=&quot;1280&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X2" data-pending="false"><span class="p182-episode-label">T1X2</span></button>
          <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/PendingEp3/&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X3" data-pending="true"><span class="p182-episode-label">T1X3</span></button>
        </div>
      </div>
    </section>
  </body>
</html>
`;

test("toPelis182UpstreamPath maps canonical movie, series, hash, and absolute URLs to flat WP root path", () => {
  assert.deepEqual(toPelis182UpstreamPath("/pelicula/clayface"), {
    upstreamPath: "/clayface/",
    slug: "clayface",
    hintIsSeries: false,
  });
  assert.deepEqual(toPelis182UpstreamPath("/serie/nocturno-temporada-1#s1-e2"), {
    upstreamPath: "/nocturno-temporada-1/",
    slug: "nocturno-temporada-1",
    hintIsSeries: true,
  });
  assert.deepEqual(toPelis182UpstreamPath("https://pelis182.net/clayface/"), {
    upstreamPath: "/clayface/",
    slug: "clayface",
    hintIsSeries: false,
  });
});

test("parsePelis182Detail parses movie metadata, tags cap, multiple server URLs, and leaves movieUrl undefined", () => {
  const detail = parsePelis182Detail(SAMPLE_MOVIE_HTML, "/pelicula/clayface");
  assert.ok(detail);
  assert.equal(detail.title, "Clayface");
  assert.equal(detail.year, "2026");
  assert.equal(detail.rating, "7.6");
  assert.equal(detail.duration, "109 min");
  assert.equal(detail.caption, "Matt Hagen es un prometedor actor cuya vida cambia drásticamente.");
  assert.equal(detail.image, "https://image.tmdb.org/t/p/w500/poster1.jpg");
  assert.equal(detail.backgroundImage, "https://image.tmdb.org/t/p/original/backdrop1.jpg");
  assert.deepEqual(detail.tags, ["Terror", "Suspense", "Ciencia ficción", "Drama"]);
  assert.equal(detail.type, "movie");
  assert.equal(detail.movieUrl, undefined);
  assert.equal(detail.provider, "pelis182");
  assert.deepEqual(detail.context, {
    provider: "pelis182",
    slug: "clayface",
    playerUrl: "https://paulinito.com/player/LdKA3WKlkgOYBUb/",
    playerUrls: [
      "https://paulinito.com/player/LdKA3WKlkgOYBUb/",
      "https://paulinito.com/player/BackupServer99/",
    ],
    mediaType: "movie",
  });
});

test("parsePelis182Detail rejects empty or site-name titles", () => {
  assert.equal(
    parsePelis182Detail("<html><body><h1>Pelis182</h1></body></html>", "/pelicula/x"),
    undefined,
  );
});

test("parsePelis182Detail and parsePelis182PlayerTargets parse series episodes, decode data-iframe, and skip data-pending=true", () => {
  const targets = parsePelis182PlayerTargets(SAMPLE_SERIES_HTML, "nocturno-temporada-1");
  assert.equal(targets.episodes.length, 2);
  assert.deepEqual(targets.episodes[0], {
    season: 1,
    episode: 1,
    label: "T1X1",
    playerUrl: "https://paulinito.com/player/a1Qu7DTHCWTHCa8/",
  });
  assert.deepEqual(targets.episodes[1], {
    season: 1,
    episode: 2,
    label: "T1X2",
    playerUrl: "https://paulinito.com/player/aS0tFGlVGgaqqbf/",
  });

  const detail = parsePelis182Detail(SAMPLE_SERIES_HTML, "/serie/nocturno-temporada-1");
  assert.ok(detail?.episodes);
  assert.equal(detail.type, "serie");
  assert.equal(detail.episodes.length, 1);
  assert.equal(detail.episodes[0].season, "1");
  assert.equal(detail.episodes[0].episodes.length, 2);
  assert.equal(detail.episodes[0].episodes[0].link, "/serie/nocturno-temporada-1#s1-e1");
  assert.equal(detail.episodes[0].episodes[0].numberEpisode, "1");
  assert.equal(detail.episodes[0].episodes[0].title, "Episodio 1");
  assert.equal(detail.episodes[0].episodes[0].caption, "T1X1");
  assert.deepEqual(detail.episodes[0].episodes[0].context, {
    provider: "pelis182",
    slug: "nocturno-temporada-1",
    playerUrl: "https://paulinito.com/player/a1Qu7DTHCWTHCa8/",
    season: 1,
    episode: 1,
  });
});

test("GetDetail.operation fetches upstream path and returns undefined on error", async () => {
  let fetchedUrl = "";
  const getDetail = new GetDetail((async (input: string | URL | Request) => {
    fetchedUrl = String(input);
    return new Response(SAMPLE_MOVIE_HTML, { status: 200 });
  }) as typeof fetch);

  const res = await getDetail.operation("/pelicula/clayface");
  assert.equal(fetchedUrl, "https://pelis182.net/clayface/");
  assert.equal(res?.title, "Clayface");

  const failing = new GetDetail((async () => {
    throw new Error("timeout");
  }) as typeof fetch);
  assert.equal(await failing.operation("/pelicula/clayface"), undefined);
});

test("parsePelis182Detail picks the movie's own poster from JSON-LD or main DOM instead of related-movies w500 cards", () => {
  const htmlWithRelated = `
    <html>
      <head>
        <meta property="og:image" content="https://image.tmdb.org/t/p/w1280/main-backdrop.jpg" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "Movie",
                "name": "Cómo robar un banco",
                "image": [
                  "https://image.tmdb.org/t/p/w1280/main-backdrop.jpg",
                  "https://image.tmdb.org/t/p/w500/correct-poster.jpg"
                ]
              }
            ]
          }
        </script>
      </head>
      <body>
        <img src="https://image.tmdb.org/t/p/w185/correct-poster.jpg" alt="Póster de Cómo robar un banco" width="185" height="278" />
        <h1 class="watch-title">Cómo robar un banco</h1>
        <section class="related">
          <article class="p182-card">
            <img src="https://image.tmdb.org/t/p/w500/wrong-related-poster.jpg" alt="Póster de Contra Todos" />
          </article>
        </section>
      </body>
    </html>
  `;

  const detail = parsePelis182Detail(htmlWithRelated, "/pelicula/como-robar-un-banco");
  assert.ok(detail);
  assert.equal(detail.image, "https://image.tmdb.org/t/p/w500/correct-poster.jpg");
  assert.equal(
    detail.backgroundImage,
    "https://image.tmdb.org/t/p/original/main-backdrop.jpg",
  );

  // Also verify DOM fallback when JSON-LD has no image: upgrades main w185 poster to w500 and ignores related p182-card w500
  const htmlWithoutLdImage = htmlWithRelated.replace(
    /"image":\s*\[[\s\S]*?\]/,
    '"description": "Sinopsis"',
  );
  const domFallbackDetail = parsePelis182Detail(
    htmlWithoutLdImage,
    "/pelicula/como-robar-un-banco",
  );
  assert.ok(domFallbackDetail);
  assert.equal(
    domFallbackDetail.image,
    "https://image.tmdb.org/t/p/w500/correct-poster.jpg",
  );
});
