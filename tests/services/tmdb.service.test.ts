import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  TMDB_LINK_PREFIX,
  formatTmdbLink,
  getTmdbCatalog,
  getTmdbDetail,
  getTmdbSeasonEpisodes,
  parseTmdbLink,
} from "@/services/tmdb.service";

describe("TMDB service", () => {
  it("formats and parses canonical tmdb-- links", () => {
    assert.equal(TMDB_LINK_PREFIX, "tmdb--");
    assert.equal(formatTmdbLink("movie", 550), "pelicula/tmdb--550");
    assert.equal(formatTmdbLink("serie", 1396), "serie/tmdb--1396");
    assert.deepEqual(parseTmdbLink("pelicula/tmdb--550"), { type: "movie", tmdbId: 550 });
    assert.deepEqual(parseTmdbLink("/serie/tmdb--1396#s1-e2"), { type: "serie", tmdbId: 1396 });
    assert.equal(parseTmdbLink("pelicula/pph--jumanji-fx0"), null);
  });

  it("maps trending, filter, and search results excluding person entries", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("/search/multi")) {
        return new Response(
          JSON.stringify({
            page: 1,
            total_pages: 3,
            results: [
              { id: 1, media_type: "person", name: "Actor X" },
              {
                id: 8844,
                media_type: "movie",
                title: "Jumanji",
                release_date: "1995-12-15",
                vote_average: 7.24,
                poster_path: "/jumanji.jpg",
              },
              {
                id: 1396,
                media_type: "tv",
                name: "Breaking Bad",
                first_air_date: "2008-01-20",
                vote_average: 8.9,
                poster_path: "/bb.jpg",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          page: 1,
          total_pages: 10,
          results: [
            {
              id: 550,
              title: "El club de la pelea",
              release_date: "1999-10-15",
              vote_average: 8.43,
              poster_path: "/fc.jpg",
            },
          ],
        }),
        { status: 200 },
      );
    };

    const searchRes = await getTmdbCatalog(
      { search: "jumanji", page: 1 },
      { fetchFn: mockFetch, token: "fake-token" },
    );
    assert.equal(searchRes.movies.length, 2);
    assert.equal(searchRes.movies[0].link, "pelicula/tmdb--8844");
    assert.equal(searchRes.movies[0].year, "1995");
    assert.equal(searchRes.movies[0].rating, "7.2");
    assert.equal(searchRes.movies[0].image, "https://image.tmdb.org/t/p/w500/jumanji.jpg");
    assert.equal(searchRes.movies[1].link, "serie/tmdb--1396");
    assert.equal(searchRes.movies[1].type, "serie");
    assert.equal(searchRes.hasMore, true);

    const seriesRes = await getTmdbCatalog(
      { filter: "series", page: 2 },
      { fetchFn: mockFetch, token: "fake-token" },
    );
    assert.ok(requestedUrls.some((u) => u.includes("/tv/popular")));
    assert.equal(seriesRes.movies[0].type, "serie");
  });

  it("maps movie detail, caps tags at 4, and falls back to en-US overview when empty", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("language=en-US")) {
        return new Response(JSON.stringify({ overview: "English fallback overview." }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          id: 550,
          title: "El club de la pelea",
          original_title: "Fight Club",
          overview: "",
          release_date: "1999-10-15",
          vote_average: 8.4,
          runtime: 139,
          poster_path: "/fc.jpg",
          backdrop_path: "/fc-bg.jpg",
          genres: [
            { id: 1, name: "Drama" },
            { id: 2, name: "Suspenso" },
            { id: 3, name: "Acción" },
            { id: 4, name: "Crimen" },
            { id: 5, name: "Misterio" },
          ],
          external_ids: { imdb_id: "tt0137523" },
        }),
        { status: 200 },
      );
    };

    const detail = await getTmdbDetail("movie", 550, {
      fetchFn: mockFetch,
      token: "fake-token",
    });
    assert.equal(detail.title, "El club de la pelea");
    assert.equal(detail.caption, "English fallback overview.");
    assert.equal(detail.tags?.length, 4);
    assert.equal(detail.year, "1999");
    assert.equal(detail.context?.imdbId, "tt0137523");
    assert.equal(detail.context?.tmdbId, 550);
    assert.equal(detail.context?.originalTitle, "Fight Club");
  });

  it("maps season episodes with tmdb-- hash links and coordinates", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          name: "Temporada 1",
          episodes: [
            {
              episode_number: 1,
              name: "Piloto",
              overview: "Primer episodio",
              still_path: "/ep1.jpg",
            },
          ],
        }),
        { status: 200 },
      );

    const season = await getTmdbSeasonEpisodes(1396, 1, "Breaking Bad", {
      fetchFn: mockFetch,
      token: "fake-token",
    });
    assert.equal(season.season, "Temporada 1");
    assert.equal(season.episodes.length, 1);
    assert.equal(season.episodes[0].link, "serie/tmdb--1396#s1-e1");
    assert.equal(season.episodes[0].numberEpisode, "1x01");
    assert.equal(season.episodes[0].context?.tmdbId, 1396);
    assert.equal(season.episodes[0].context?.season, 1);
    assert.equal(season.episodes[0].context?.episode, 1);
  });

  it("extracts English alternativeTitles from TMDB translations without extra requests", async () => {
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seenUrls.push(String(input));
      return new Response(
        JSON.stringify({
          id: 1620334,
          title: "La venganza",
          original_title: "Zemsta",
          overview: "Una mujer y la examante...",
          release_date: "2026-04-01",
          external_ids: { imdb_id: "tt39384188" },
          translations: {
            translations: [
              { iso_639_1: "fr", iso_3166_1: "FR", data: { title: "La Vengeance" } },
              { iso_639_1: "en", iso_3166_1: "GB", data: { title: "Payback" } },
              { iso_639_1: "en", iso_3166_1: "US", data: { title: "Revenge" } },
            ],
          },
        }),
        { status: 200 },
      );
    };

    const detail = await getTmdbDetail("movie", 1620334, {
      fetchFn: mockFetch,
      token: "fake-token",
    });
    assert.equal(seenUrls.length, 1);
    assert.ok(seenUrls[0].includes("append_to_response=external_ids%2Ctranslations"));
    assert.deepEqual(detail.context?.alternativeTitles, ["Revenge"]);
  });

  it("omits alternativeTitles cleanly when translations are missing, empty, or duplicate", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 550,
          title: "El club de la pelea",
          original_title: "Fight Club",
          overview: "Sinopsis",
          release_date: "1999-10-15",
          translations: {
            translations: [
              { iso_639_1: "en", iso_3166_1: "US", data: { title: "Fight Club" } },
              { iso_639_1: "en", iso_3166_1: "GB", data: { title: "   " } },
            ],
          },
        }),
        { status: 200 },
      );

    const detail = await getTmdbDetail("movie", 550, {
      fetchFn: mockFetch,
      token: "fake-token",
    });
    assert.equal(detail.context?.alternativeTitles, undefined);
  });

  it("propagates show imdbId, year, originalTitle, and alternativeTitles into series episode context", async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/season/8")) {
        return new Response(
          JSON.stringify({
            name: "Temporada 8",
            episodes: [
              {
                episode_number: 8,
                name: "¿Ya llegamos?",
                overview: "Episodio 8",
                still_path: "/ep8.jpg",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: 1405,
          name: "Dexter",
          original_name: "Dexter",
          overview: "Sinopsis",
          first_air_date: "2006-10-01",
          external_ids: { imdb_id: "tt0773262" },
          seasons: [{ season_number: 8, episode_count: 12 }],
          translations: {
            translations: [
              { iso_639_1: "en", iso_3166_1: "US", data: { name: "Dexter (US)" } },
            ],
          },
        }),
        { status: 200 },
      );
    };

    const detail = await getTmdbDetail("serie", 1405, {
      fetchFn: mockFetch,
      token: "fake-token",
    });

    const ep = detail.episodes?.[0]?.episodes?.[0];
    assert.ok(ep);
    assert.equal(ep.context?.imdbId, "tt0773262");
    assert.equal(ep.context?.year, "2006");
    assert.equal(ep.context?.originalTitle, "Dexter");
    assert.deepEqual(ep.context?.alternativeTitles, ["Dexter (US)"]);
  });

  it("extracts both en-US and es-ES distinct translation titles capped at 2", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 33217,
          title: "El diario de un chico en apuros",
          original_title: "Diary of a Wimpy Kid",
          overview: "Greg Heffley...",
          release_date: "2010-03-19",
          external_ids: { imdb_id: "tt1196141" },
          translations: {
            translations: [
              { iso_639_1: "es", iso_3166_1: "ES", data: { title: "El diario de Greg" } },
              { iso_639_1: "en", iso_3166_1: "US", data: { title: "Diary of a Wimpy Kid" } },
              { iso_639_1: "en", iso_3166_1: "GB", data: { title: "Wimpy Kid UK" } },
            ],
          },
        }),
        { status: 200 },
      );

    const detail = await getTmdbDetail("movie", 33217, {
      fetchFn: mockFetch,
      token: "fake-token",
    });

    assert.deepEqual(detail.context?.alternativeTitles, ["Wimpy Kid UK", "El diario de Greg"]);
  });
});
