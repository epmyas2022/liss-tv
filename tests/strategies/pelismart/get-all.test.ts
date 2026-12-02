import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetAll,
  parsePelismartCatalog,
} from "../../../strategies/pelismart/get-all.operation.ts";

const SAMPLE_CATALOG_HTML = `
<div class="card">
  <div class="card__cover">
    <a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">
      <img src="https://image.tmdb.org/t/p/w200/poster1.jpg" alt="Bob Esponja" />
      <div class="card__info-movies">
        <span class="quality">Película</span>
        <span class="year">2026</span>
      </div>
      <span class="card__rate">7</span>
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">Bob Esponja</a></h3>
  </div>
</div>
<div class="card">
  <div class="card__cover">
    <a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">
      <img src="https://image.tmdb.org/t/p/w200/poster1.jpg" alt="Bob Esponja" />
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U">Bob Esponja</a></h3>
  </div>
</div>
<div class="card">
  <div class="card__cover">
    <a href="https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1">
      <img data-src="//image.tmdb.org/t/p/w200/anime1.jpg" alt="In the Clear Moonlit Dusk" />
      <div class="card__info-movies">
        <span class="quality">Anime</span>
        <span class="year">2026</span>
      </div>
      <span class="card__rate">8.5</span>
    </a>
  </div>
  <div class="card__content">
    <h3 class="card__title"><a href="https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1">In the Clear Moonlit Dusk</a></h3>
  </div>
</div>
<ul class="catalog__paginator">
  <li class="active"><a href="/peliculas?page=1">1</a></li>
  <li><a href="/peliculas?page=2">2</a></li>
  <li><a href="/peliculas?page=3">3</a></li>
  <li><a href="/peliculas?page=2"><svg></svg></a></li>
</ul>
`;

test("parsePelismartCatalog parses cards, strips anime hash fragments, deduplicates links, and computes pagination", () => {
  const result = parsePelismartCatalog(SAMPLE_CATALOG_HTML, 1);

  assert.equal(result.movies.length, 2);
  assert.deepEqual(result.movies[0], {
    id: "bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    link: "/pelicula/bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    title: "Bob Esponja",
    image: "https://image.tmdb.org/t/p/w200/poster1.jpg",
    year: "2026",
    rating: "7",
    type: "movie",
    provider: "pelismart",
    context: {
      provider: "pelismart",
      slug: "bob-esponja-feliz-navidad-sr-p-2Pbe1U",
    },
  });
  assert.equal(result.movies[1].link, "/serie/uruwashi-no-yoi-no-tsuki-tTlYph");
  assert.equal(result.movies[1].type, "serie");
  assert.equal(result.movies[1].image, "https://image.tmdb.org/t/p/w200/anime1.jpg");
  assert.deepEqual(result.movies[1].context, {
    provider: "pelismart",
    slug: "uruwashi-no-yoi-no-tsuki-tTlYph",
    upstreamType: "anime",
  });
  assert.equal(result.lastPageNumber, 3);
  assert.equal(result.hasMore, true);
});

test("GetAll routes search, series, animes, genre slug, and default movies endpoints", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(input.toString());
    return new Response(SAMPLE_CATALOG_HTML, { status: 200 });
  }) as typeof fetch;

  const op = new GetAll(mockFetch);
  await op.operation(undefined, undefined, 2);
  await op.operation(undefined, "series", 1);
  await op.operation(undefined, "animes", 3);
  await op.operation(undefined, "generos/dorama", 1);
  await op.operation("batman", "series", 2);

  assert.deepEqual(seenUrls, [
    "https://pelismart.mov/peliculas?page=2",
    "https://pelismart.mov/series?page=1",
    "https://pelismart.mov/animes?page=3",
    "https://pelismart.mov/generos/dorama?page=1",
    "https://pelismart.mov/search?s=batman&page=2",
  ]);
});

test("GetAll returns empty catalog on empty search results and undefined on upstream failure", async () => {
  const emptyOp = new GetAll(
    (async () => new Response("<main></main>", { status: 200 })) as typeof fetch,
  );
  const emptyRes = await emptyOp.operation("zzzzz", undefined, 1);
  assert.deepEqual(emptyRes, { movies: [], lastPageNumber: 1, hasMore: false });

  const failOp = new GetAll(
    (async () => new Response("Error", { status: 503 })) as typeof fetch,
  );
  const failRes = await failOp.operation(undefined, undefined, 1);
  assert.equal(failRes, undefined);
});
