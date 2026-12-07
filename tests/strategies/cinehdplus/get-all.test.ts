import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetAll,
  parseCineHdPlusCatalog,
  resolveCineHdPlusListPath,
} from "../../../strategies/cinehdplus/get-all.operation.ts";

const SAMPLE_CATALOG_HTML = `
<html>
  <body>
    <div class="wrap">
      <div class="grid">
        <a class="cv" href="/film/1096831-ver-maserati-the-brothers-online" title="Maserati: The Brothers">
          <div class="cv-art">
            <img src="https://img.cinehdplus.stream/t/p/w342/poster1.jpg" alt="Maserati: The Brothers" />
            <span class="rate">★ <!-- -->5,3</span>
          </div>
          <div class="cv-t">Maserati: The Brothers</div>
          <div class="cv-m">2026</div>
        </a>
        <a class="cv" href="/film/1096831-ver-maserati-the-brothers-online/" title="Maserati Duplicate">
          <div class="cv-art">
            <img src="https://img.cinehdplus.stream/t/p/w342/poster1.jpg" alt="Duplicate" />
          </div>
          <div class="cv-t">Maserati Duplicate</div>
          <div class="cv-m">2026</div>
        </a>
        <a class="cv" href="/serie/1622-ver-supernatural-online" title="Supernatural">
          <div class="cv-art">
            <img data-src="//img.cinehdplus.stream/t/p/w342/poster2.jpg" alt="Supernatural" />
            <span class="rate">★ 8,4</span>
          </div>
          <div class="cv-t">Supernatural</div>
          <div class="cv-m">2005</div>
        </a>
      </div>
      <div class="carica">
        <span class="filo"></span>
        <a href="/film?page=2">más títulos</a>
      </div>
    </div>
  </body>
</html>
`;

test("resolveCineHdPlusListPath routes movies, peliculas, series, genres, and search with pagination", () => {
  assert.equal(resolveCineHdPlusListPath(), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "" }), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "home" }), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "movies" }), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "movie" }), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "peliculas", page: 2 }), "/film?page=2");
  assert.equal(resolveCineHdPlusListPath({ slug: "pelicula" }), "/film");
  assert.equal(resolveCineHdPlusListPath({ slug: "film", page: 3 }), "/film?page=3");

  assert.equal(resolveCineHdPlusListPath({ slug: "series" }), "/series");
  assert.equal(resolveCineHdPlusListPath({ slug: "serie", page: 3 }), "/series?page=3");
  assert.equal(resolveCineHdPlusListPath({ slug: "tv", page: 2 }), "/series?page=2");

  assert.equal(resolveCineHdPlusListPath({ slug: "genero/accion" }), "/genero/accion");
  assert.equal(
    resolveCineHdPlusListPath({ slug: "generos/accion", page: 2 }),
    "/genero/accion?page=2",
  );

  assert.equal(
    resolveCineHdPlusListPath({ search: "the batman", page: 1 }),
    "/buscar?q=the%20batman",
  );
  assert.equal(
    resolveCineHdPlusListPath({ search: "the batman", page: 2 }),
    "/buscar?q=the%20batman&page=2",
  );
});

test("parseCineHdPlusCatalog extracts movies and series, normalizes links/ratings, deduplicates, and parses pagination", () => {
  const result = parseCineHdPlusCatalog(SAMPLE_CATALOG_HTML, 1);

  assert.equal(result.movies.length, 2);
  assert.equal(result.hasMore, true);
  assert.equal(result.lastPageNumber, 2);

  const [movie, serie] = result.movies;
  assert.equal(movie.title, "Maserati: The Brothers");
  assert.equal(movie.link, "/pelicula/1096831-ver-maserati-the-brothers-online");
  assert.equal(movie.type, "movie");
  assert.equal(movie.year, "2026");
  assert.equal(movie.rating, "5.3");
  assert.equal(movie.image, "https://img.cinehdplus.stream/t/p/w342/poster1.jpg");
  assert.equal(movie.provider, "cinehdplus");
  assert.deepEqual(movie.context, {
    provider: "cinehdplus",
    slug: "1096831-ver-maserati-the-brothers-online",
    upstreamPath: "/film/1096831-ver-maserati-the-brothers-online",
  });

  assert.equal(serie.title, "Supernatural");
  assert.equal(serie.link, "/serie/1622-ver-supernatural-online");
  assert.equal(serie.type, "serie");
  assert.equal(serie.year, "2005");
  assert.equal(serie.rating, "8.4");
  assert.equal(serie.image, "https://img.cinehdplus.stream/t/p/w342/poster2.jpg");
  assert.equal(serie.provider, "cinehdplus");
  assert.deepEqual(serie.context, {
    provider: "cinehdplus",
    slug: "1622-ver-supernatural-online",
    upstreamPath: "/serie/1622-ver-supernatural-online",
  });
});

test("parseCineHdPlusCatalog sets hasMore false when no next page link exists", () => {
  const noNextHtml = SAMPLE_CATALOG_HTML.replace(/<div class="carica">[\s\S]*?<\/div>/, "");
  const result = parseCineHdPlusCatalog(noNextHtml, 3);
  assert.equal(result.hasMore, false);
  assert.equal(result.lastPageNumber, 3);
});

test("GetAll.operation fetches resolved path and returns undefined cleanly on error", async () => {
  let capturedUrl = "";
  const okFetch = (async (input: string | URL | Request) => {
    capturedUrl = String(input);
    return new Response(SAMPLE_CATALOG_HTML, { status: 200 });
  }) as typeof fetch;

  const getAll = new GetAll(okFetch);
  const res = await getAll.operation(undefined, "peliculas", 2);
  assert.equal(capturedUrl, "https://cinehdplus.stream/film?page=2");
  assert.equal(res?.movies.length, 2);

  const failingGetAll = new GetAll((async () => {
    throw new Error("timeout");
  }) as typeof fetch);
  const failRes = await failingGetAll.operation(undefined, "series", 1);
  assert.equal(failRes, undefined);
});
