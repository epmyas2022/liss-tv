import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GetDetail,
  parsePelismartDetail,
} from "../../../strategies/pelismart/get-detail.operation.ts";

const MOVIE_HTML = `
<section class="section single" id="item-context" data-type="pelicula" data-slug="super-mario-bros-la-pelicula">
  <div class="backdrop"><img src="https://image.tmdb.org/t/p/w200/bg.jpg" /></div>
  <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/poster.jpg" /></figure></div>
  <div class="details__title"><h1>Super Mario Bros: La pelicula</h1><small>(2023)</small></div>
  <span class="rating-badge">8</span>
  <div class="details__text"><h2 class="details__text-content">Dos hermanos fontaneros de Brooklyn.</h2></div>
  <ul class="details__list">
    <li><span class="title">Género:</span>
      <a href="/generos/animacion">Animación</a>,
      <a href="/generos/aventura">Aventura</a>,
      <a href="/generos/familia">Familia</a>,
      <a href="/generos/fantasia">Fantasía</a>,
      <a href="/generos/comedia">Comedia</a>
    </li>
    <li><span class="title">Año:</span> <a href="/year/2023">2023</a></li>
  </ul>
  <button class="server-btn active" data-url="https://pelismart.mov/vidurl/tt6718170/" type="button">Embed69</button>
</section>
`;

const SERIE_HTML = `
<section class="section single" id="item-context" data-type="anime" data-slug="uruwashi-no-yoi-no-tsuki-tTlYph">
  <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/anime.jpg" /></figure></div>
  <div class="details__title"><h1>In the Clear Moonlit Dusk</h1><small>(2026)</small></div>
  <span class="rating-badge">8.4</span>
  <div class="details__text"><h2 class="details__text-content">Sinopsis anime.</h2></div>
  <div class="episodios-todos" id="season-1">
    <ul>
      <li>
        <aside class="epi_desc"><div>Episodio Uno</div><small>Episodio 1 - Temporada 1</small></aside>
        <a href="#s1-e1" data-season="1" data-episode="1" class="lnka episode-link" aria-label="Episodio Uno - Temporada 1"></a>
      </li>
    </ul>
  </div>
  <div class="episodios-todos d-none" id="season-2">
    <ul>
      <li>
        <aside class="epi_desc"><div></div><small>Episodio 1 - Temporada 2</small></aside>
        <a href="#s2-e1" data-season="2" data-episode="1" class="lnka episode-link" aria-label="Inicio T2 - Temporada 2"></a>
      </li>
    </ul>
  </div>
</section>
`;

test("parsePelismartDetail extracts movie metadata, upgrades TMDB backdrop, caps tags at 4, and stores vidurl in context", () => {
  const detail = parsePelismartDetail(MOVIE_HTML, "/pelicula/super-mario-bros-la-pelicula");
  assert.ok(detail);
  assert.equal(detail.title, "Super Mario Bros: La pelicula");
  assert.equal(detail.year, "2023");
  assert.equal(detail.rating, "8");
  assert.equal(detail.image, "https://image.tmdb.org/t/p/w300/poster.jpg");
  assert.equal(detail.backgroundImage, "https://image.tmdb.org/t/p/original/bg.jpg");
  assert.deepEqual(detail.tags, ["Animación", "Aventura", "Familia", "Fantasía"]);
  assert.equal(detail.type, "movie");
  assert.equal(detail.provider, "pelismart");
  assert.equal(detail.movieUrl, undefined);
  assert.deepEqual(detail.context, {
    provider: "pelismart",
    slug: "super-mario-bros-la-pelicula",
    vidurl: "https://pelismart.mov/vidurl/tt6718170/",
  });
});

test("parsePelismartDetail rejects empty or site-name title to protect CachedDriverDecorator", () => {
  const siteTitleHtml = `<div class="details__title"><h1>Pelismart</h1></div>`;
  assert.equal(parsePelismartDetail(siteTitleHtml, "/pelicula/broken"), undefined);

  const soft404OgHtml = `
    <html>
      <head><meta property="og:title" content="PELISMART: películas y series online en español latino" /></head>
      <body><h1>PELISMART: películas y series online</h1></body>
    </html>
  `;
  assert.equal(parsePelismartDetail(soft404OgHtml, "/pelicula/soft-404"), undefined);
});

test("parsePelismartDetail prioritizes .details__title h1 over preceding navbar h1 and strips query/hash from relative links", () => {
  const htmlWithNavbarH1 = `
    <header><h1>Pelismart</h1></header>
    <section class="section single" id="item-context" data-type="pelicula">
      <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/p.jpg" /></figure></div>
      <div class="details__title"><h1>Inception</h1><small>(2010)</small></div>
    </section>
  `;
  const detail = parsePelismartDetail(
    htmlWithNavbarH1,
    "/pelicula/inception-abc123?provider=pelismart#top",
  );
  assert.ok(detail);
  assert.equal(detail.title, "Inception");
  assert.deepEqual(detail.context, {
    provider: "pelismart",
    slug: "inception-abc123",
  });
});

test("GetDetail falls back from /serie/<slug> to /anime/<slug> on soft-404 and preserves anime upstreamType without #item-context", async () => {
  const soft404Html = `<html><body><h1>PELISMART: películas y series online</h1></body></html>`;
  const animeHtmlWithoutContext = `
    <div class="details__cover"><figure><img src="https://image.tmdb.org/t/p/w300/a.jpg" /></figure></div>
    <div class="details__title"><h1>Castlevania</h1><small>(2017)</small></div>
    <div class="episodios-todos" id="season-1">
      <ul>
        <li>
          <aside class="epi_desc"><div>Witchbottle</div></aside>
          <a href="#s1-e1" data-season="1" data-episode="1" class="episode-link"></a>
        </li>
      </ul>
    </div>
  `;

  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/serie/castlevania")) {
      return new Response(soft404Html, { status: 200 });
    }
    return new Response(animeHtmlWithoutContext, { status: 200 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  const detail = await op.operation("/serie/castlevania?provider=pelismart");

  assert.ok(detail);
  assert.deepEqual(seenUrls, [
    "https://pelismart.mov/serie/castlevania",
    "https://pelismart.mov/anime/castlevania",
  ]);
  assert.equal(detail.context?.upstreamType, "anime");
  assert.equal(detail.episodes?.[0].episodes[0].context?.upstreamType, "anime");
});

test("GetDetail falls back from /serie/<slug> to /anime/<slug> and parses multi-season episodes", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/serie/uruwashi-no-yoi-no-tsuki-tTlYph")) {
      return new Response("Not Found", { status: 404 });
    }
    return new Response(SERIE_HTML, { status: 200 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  const detail = await op.operation("/serie/uruwashi-no-yoi-no-tsuki-tTlYph");

  assert.ok(detail);
  assert.deepEqual(seenUrls, [
    "https://pelismart.mov/serie/uruwashi-no-yoi-no-tsuki-tTlYph",
    "https://pelismart.mov/anime/uruwashi-no-yoi-no-tsuki-tTlYph",
  ]);
  assert.equal(detail.type, "serie");
  assert.equal(detail.backgroundImage, "https://image.tmdb.org/t/p/original/anime.jpg");
  assert.equal(detail.episodes?.length, 2);
  assert.equal(detail.episodes?.[0].season, "1");
  assert.equal(
    detail.episodes?.[0].episodes[0].link,
    "/serie/uruwashi-no-yoi-no-tsuki-tTlYph#s1-e1",
  );
  assert.equal(detail.episodes?.[0].episodes[0].title, "Episodio Uno");
  assert.deepEqual(detail.episodes?.[0].episodes[0].context, {
    season: 1,
    episode: 1,
    slug: "uruwashi-no-yoi-no-tsuki-tTlYph",
    provider: "pelismart",
    upstreamType: "anime",
  });
  assert.equal(detail.episodes?.[1].episodes[0].title, "Inicio T2");
});
