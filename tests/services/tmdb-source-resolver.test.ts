import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { MovieDriver } from "@/types/movie";
import {
  getCachedTmdbSources,
  saveTmdbSources,
} from "@/services/tmdb-source-cache.store";
import {
  TmdbNoPlayableSourceError,
  resolveTmdbSources,
  resolveTmdbStream,
} from "@/services/tmdb-source-resolver.service";

function makeTmdbFetch(): typeof fetch {
  return async () =>
    new Response(
      JSON.stringify({
        id: 8844,
        title: "Jumanji",
        original_title: "Jumanji",
        release_date: "1995-12-15",
        overview: "Un juego mágico.",
        poster_path: "/j.jpg",
        backdrop_path: "/jb.jpg",
        genres: [{ id: 1, name: "Aventura" }],
        external_ids: { imdb_id: "tt0113497" },
      }),
      { status: 200 },
    );
}

describe("TMDB source cache & resolver", () => {
  it("respects 24h positive TTL and 15m negative TTL in SQLite cache", () => {
    const db = new Database(":memory:");
    const baseTime = 1_700_000_000_000;

    saveTmdbSources("movie:1", [], { db, now: baseTime });
    assert.deepEqual(
      getCachedTmdbSources("movie:1", { db, now: baseTime + 10 * 60 * 1000 }),
      [],
    );
    assert.equal(
      getCachedTmdbSources("movie:1", { db, now: baseTime + 20 * 60 * 1000 }),
      null,
    );

    saveTmdbSources(
      "movie:2",
      [
        {
          provider: "poseidonhd",
          providerName: "PoseidonHD",
          link: "pelicula/ph-1--jumanji",
          title: "Jumanji",
          year: "1995",
          image: null,
          confidence: "high",
          matchReason: "title_year",
          score: 1,
          context: null,
        },
      ],
      { db, now: baseTime },
    );
    assert.equal(
      getCachedTmdbSources("movie:2", { db, now: baseTime + 2 * 60 * 60 * 1000 })?.length,
      1,
    );
    assert.equal(
      getCachedTmdbSources("movie:2", { db, now: baseTime + 25 * 60 * 60 * 1000 }),
      null,
    );
  });

  it("uses cache hit without querying providers", async () => {
    let calls = 0;
    const cache = {
      get: () => [
        {
          provider: "peliplayhd",
          providerName: "PeliPlayHD",
          link: "pelicula/pph--jumanji-fx0",
          title: "Jumanji",
          year: "1995",
          image: null,
          confidence: "high" as const,
          matchReason: "title_year" as const,
          score: 1,
          context: null,
        },
      ],
      set: () => {},
    };
    const results = await resolveTmdbSources(
      { type: "movie", tmdbId: 8844, title: "Jumanji", year: "1995" },
      {
        cache,
        getAvailableProviders: () => {
          calls++;
          return [];
        },
      },
    );
    assert.equal(calls, 0);
    assert.equal(results[0].provider, "peliplayhd");
  });

  it("falls back automatically to the second high-confidence source when the first fails", async () => {
    const driverA: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-1--jumanji",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        throw new Error("mirror down");
      },
    };
    const driverB: MovieDriver = {
      id: "peliplayhd",
      name: "PeliPlayHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/pph--jumanji-fx0",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return { url: "/api/video/m3u8?url=https%3A%2F%2Fok.test%2Fmaster.m3u8" };
      },
    };

    const drivers: Record<string, MovieDriver> = { poseidonhd: driverA, peliplayhd: driverB };
    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const cache = {
      get: (k: string) => mem.get(k) ?? null,
      set: (k: string, v: NonNullable<ReturnType<typeof getCachedTmdbSources>>) => {
        mem.set(k, v);
      },
    };

    const url = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        cache,
        getAvailableProviders: () => [
          { id: "poseidonhd", name: "PoseidonHD" },
          { id: "peliplayhd", name: "PeliPlayHD" },
        ],
        resolveDriver: (id) => drivers[id],
      },
    );
    assert.ok(url.url?.includes("ok.test"));
  });

  it("never auto-plays a medium-confidence source without explicit user selection", async () => {
    const mediumDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji Special Edition",
              link: "pelicula/ph-9--jumanji-special",
              image: "",
              rating: "",
              year: "",
              type: "movie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return { url: "/should-not-autoplay" };
      },
    };

    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const cache = {
      get: (k: string) => mem.get(k) ?? null,
      set: (k: string, v: NonNullable<ReturnType<typeof getCachedTmdbSources>>) => {
        mem.set(k, v);
      },
    };

    await assert.rejects(
      () =>
        resolveTmdbStream(
          { type: "movie", tmdbId: 8844 },
          {
            fetchFn: makeTmdbFetch(),
            token: "fake",
            cache,
            getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
            resolveDriver: () => mediumDriver,
          },
        ),
      (err) => err instanceof TmdbNoPlayableSourceError,
    );
  });

  it("retries with originalTitle and short title when primary Spanish query finds no match", async () => {
    const queriesSeen: string[] = [];
    const driver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll(query) {
        const search = query?.search ?? "";
        queriesSeen.push(search);
        if (search === "Georgie y Mandy") {
          return {
            movies: [
              {
                title: "Georgie y Mandy: Primer matrimonio",
                link: "serie/ph-243875--georgie-y-mandy",
                image: "",
                rating: "",
                year: "2024",
                type: "serie",
              },
            ],
            lastPageNumber: 1,
          };
        }
        return { movies: [], lastPageNumber: 1 };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return {};
      },
    };

    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const cache = {
      get: (k: string) => mem.get(k) ?? null,
      set: (k: string, v: NonNullable<ReturnType<typeof getCachedTmdbSources>>) => {
        mem.set(k, v);
      },
    };

    const matches = await resolveTmdbSources(
      {
        type: "serie",
        tmdbId: 243875,
        title: "Georgie y Mandy: Primer matrimonio",
        originalTitle: "Georgie & Mandy's First Marriage",
        year: "2024",
        forceRefresh: true,
      },
      {
        cache,
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => driver,
      },
    );

    assert.ok(queriesSeen.includes("Georgie y Mandy: Primer matrimonio"));
    assert.ok(queriesSeen.includes("Georgie & Mandy's First Marriage"));
    assert.ok(queriesSeen.includes("Georgie y Mandy"));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].confidence, "high");
  });
});
