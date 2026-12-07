import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetAll,
  parsePelis182Catalog,
  resolvePelis182ListPath,
} from "../../../strategies/pelis182/get-all.operation.ts";

const SAMPLE_CATALOG_HTML = `
<html>
  <body>
    <article class="p182-card">
      <a href="https://pelis182.net/hope-el-primer-impacto/" aria-label="Hope: El primer impacto">
        <div class="p182-card__image">
          <img src="https://image.tmdb.org/t/p/w500/poster1.jpg" alt="Póster de Hope: El primer impacto" />
          <span class="p182-card__play">▶</span>
        </div>
        <h3>Hope: El primer impacto</h3>
        <div class="p182-card__meta"><span>2026</span><span>6.9</span></div>
      </a>
    </article>
    <article class="p182-card">
      <a href="https://pelis182.net/hope-el-primer-impacto/" aria-label="Duplicate">
        <div class="p182-card__image">
          <img src="https://image.tmdb.org/t/p/w500/poster1.jpg" />
        </div>
        <h3>Hope Duplicate</h3>
        <div class="p182-card__meta"><span>2026</span><span>6.9</span></div>
      </a>
    </article>
    <article class="p182-card">
      <a href="https://pelis182.net/nocturno-temporada-1/" aria-label="Nocturno – Temporada 1">
        <div class="p182-card__image">
          <img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" data-src="https://image.tmdb.org/t/p/w500/poster2.jpg" alt="Póster de Nocturno" />
          <span class="p182-card__badge">SERIE</span>
        </div>
        <h3>Nocturno – Temporada 1</h3>
        <div class="p182-card__meta"><span>2026</span><span>7.6</span></div>
      </a>
    </article>
    <nav class="pagination">
      <ul class="page-numbers">
        <li><span class="page-numbers current">1</span></li>
        <li><a class="page-numbers" href="https://pelis182.net/catalogo/page/2/">2</a></li>
        <li><a class="page-numbers" href="https://pelis182.net/catalogo/page/121/">121</a></li>
        <li><a class="next page-numbers" href="https://pelis182.net/catalogo/page/2/">Siguientes →</a></li>
      </ul>
    </nav>
  </body>
</html>
`;

test("resolvePelis182ListPath routes movies, series, genres, and search with pagination", () => {
  assert.deepEqual(resolvePelis182ListPath(), { path: "/catalogo/", isSeriesRoute: false });
  assert.deepEqual(resolvePelis182ListPath({ slug: "peliculas", page: 2 }), {
    path: "/catalogo/page/2/",
    isSeriesRoute: false,
  });
  assert.deepEqual(resolvePelis182ListPath({ slug: "movies" }), {
    path: "/catalogo/",
    isSeriesRoute: false,
  });
  assert.deepEqual(resolvePelis182ListPath({ slug: "series" }), {
    path: "/category/series/",
    isSeriesRoute: true,
  });
  assert.deepEqual(resolvePelis182ListPath({ slug: "series", page: 3 }), {
    path: "/category/series/page/3/",
    isSeriesRoute: true,
  });
  assert.deepEqual(resolvePelis182ListPath({ slug: "generos/accion", page: 2 }), {
    path: "/category/accion/page/2/",
    isSeriesRoute: false,
  });
  assert.deepEqual(resolvePelis182ListPath({ search: "the batman", page: 1 }), {
    path: "/?s=the%20batman",
    isSeriesRoute: false,
  });
  assert.deepEqual(resolvePelis182ListPath({ search: "the batman", page: 2 }), {
    path: "/page/2/?s=the%20batman",
    isSeriesRoute: false,
  });
});

test("parsePelis182Catalog classifies movies vs series, skips data: placeholder src, deduplicates, and parses pagination", () => {
  const result = parsePelis182Catalog(SAMPLE_CATALOG_HTML, 1, false);
  assert.equal(result.movies.length, 2);
  assert.equal(result.hasMore, true);
  assert.equal(result.lastPageNumber, 121);

  const [movie, serie] = result.movies;
  assert.equal(movie.title, "Hope: El primer impacto");
  assert.equal(movie.link, "/pelicula/hope-el-primer-impacto");
  assert.equal(movie.type, "movie");
  assert.equal(movie.year, "2026");
  assert.equal(movie.rating, "6.9");
  assert.equal(movie.image, "https://image.tmdb.org/t/p/w500/poster1.jpg");
  assert.equal(movie.provider, "pelis182");
  assert.deepEqual(movie.context, { provider: "pelis182", slug: "hope-el-primer-impacto" });

  assert.equal(serie.title, "Nocturno – Temporada 1");
  assert.equal(serie.link, "/serie/nocturno-temporada-1");
  assert.equal(serie.type, "serie");
  assert.equal(serie.image, "https://image.tmdb.org/t/p/w500/poster2.jpg");
  assert.equal(serie.year, "2026");
  assert.equal(serie.rating, "7.6");
  assert.equal(serie.provider, "pelis182");
});

test("GetAll.operation treats HTTP 404 on paginated search page > 1 as clean end-of-results", async () => {
  const getAll = new GetAll((async () => new Response("Not Found", { status: 404 })) as typeof fetch);
  const res = await getAll.operation("batman", undefined, 2);
  assert.deepEqual(res, { movies: [], hasMore: false, lastPageNumber: 1 });
});

test("GetAll.operation fetches catalog and returns undefined on non-404 errors", async () => {
  let capturedUrl = "";
  const okGetAll = new GetAll((async (input: string | URL | Request) => {
    capturedUrl = String(input);
    return new Response(SAMPLE_CATALOG_HTML, { status: 200 });
  }) as typeof fetch);

  const res = await okGetAll.operation(undefined, "peliculas", 2);
  assert.equal(capturedUrl, "https://pelis182.net/catalogo/page/2/");
  assert.equal(res?.movies.length, 2);

  const failing = new GetAll((async () => new Response("Error", { status: 500 })) as typeof fetch);
  assert.equal(await failing.operation(undefined, "peliculas", 1), undefined);
});
