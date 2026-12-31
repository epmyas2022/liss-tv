import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import type { MovieDriver } from "@/types/movie";
import {
  resolveAlternateStream,
} from "@/services/cross-provider.service";
import {
  getCachedTmdbSources,
  saveTmdbSources,
} from "@/services/tmdb-source-cache.store";
import {
  type RecordPendingReviewInput,
} from "@/services/pending-review.store";
import {
  TmdbNoPlayableSourceError,
  resolveAlternateProvidersForAction,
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
        recordPendingReview: () => {},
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
            recordPendingReview: () => {},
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

  it("resolves La venganza (1620334) accurately via tmdbId and English alternativeTitle while rejecting noise and using v2 cache key", async () => {
    const poseidonDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              id: "399173",
              title: "La venganza",
              link: "/pelicula/ph-399173--la-venganza",
              image: "",
              rating: "",
              year: "",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "399173" },
            },
            {
              id: "1620334",
              title: "La venganza",
              link: "/pelicula/ph-1620334--la-venganza",
              image: "",
              rating: "",
              year: "",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "1620334", originalTitle: "Zemsta" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return {};
      },
    };

    const gnulaDriver: MovieDriver = {
      id: "gnula",
      name: "Gnula HD",
      async getAll(query) {
        if (query?.search === "Revenge") {
          return {
            movies: [
              {
                title: "Revenge",
                link: "/pelicula/revenge-2026",
                image: "",
                rating: "",
                year: "2026",
                type: "movie",
              },
            ],
            lastPageNumber: 1,
          };
        }
        return {
          movies: [
            {
              title: "La venganza del Charro Negro",
              link: "/pelicula/la-venganza-del-charro-negro",
              image: "",
              rating: "",
              year: "2026",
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
        return {};
      },
    };

    const peliplayDriver: MovieDriver = {
      id: "peliplayhd",
      name: "PeliPlayHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Bambi: La venganza",
              link: "pelicula/pph--bambi-la-venganza-fx0",
              image: "",
              rating: "",
              year: "2025",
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
        return {};
      },
    };

    const savedKeys: string[] = [];
    const drivers: Record<string, MovieDriver> = {
      poseidonhd: poseidonDriver,
      gnula: gnulaDriver,
      peliplayhd: peliplayDriver,
    };

    const matches = await resolveTmdbSources(
      {
        type: "movie",
        tmdbId: 1620334,
        title: "La venganza",
        originalTitle: "Zemsta",
        alternativeTitles: ["Revenge"],
        year: "2026",
        imdbId: "tt39384188",
        forceRefresh: true,
      },
      {
        cache: {
          get: () => null,
          set: (key) => {
            savedKeys.push(key);
          },
        },
        getAvailableProviders: () => [
          { id: "poseidonhd", name: "PoseidonHD" },
          { id: "gnula", name: "Gnula HD" },
          { id: "peliplayhd", name: "PeliPlayHD" },
        ],
        resolveDriver: (id) => drivers[id],
      },
    );

    assert.equal(savedKeys[0], "v2:movie:1620334");
    assert.equal(matches.length, 2);
    assert.equal(matches[0].provider, "poseidonhd");
    assert.equal(matches[0].link, "/pelicula/ph-1620334--la-venganza");
    assert.equal(matches[0].confidence, "high");
    assert.equal(matches[0].matchReason, "tmdb_id");

    assert.equal(matches[1].provider, "gnula");
    assert.equal(matches[1].link, "/pelicula/revenge-2026");
    assert.equal(matches[1].confidence, "high");
    assert.equal(matches[1].matchReason, "title_year");
  });

  it("verifies yearless exact matches via getDetail: promotes matching year, discards mismatched year, and keeps medium on timeout", async () => {
    const seriesflixDriver: MovieDriver = {
      id: "seriesflix",
      name: "SeriesFlix",
      async getAll() {
        return {
          movies: [
            {
              title: "iCarly",
              link: "/serie/sf--icarly",
              image: "",
              rating: "",
              year: "",
              type: "serie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return { title: "iCarly", year: "2021", type: "serie" };
      },
      async getUrl() {
        return {};
      },
    };

    const lacartoonsDriver: MovieDriver = {
      id: "lacartoons",
      name: "LACartoons",
      async getAll() {
        return {
          movies: [
            {
              title: "iCarly",
              link: "/serie/lc--10",
              image: "",
              rating: "",
              year: "",
              type: "serie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return { title: "iCarly", year: "2007", type: "serie" };
      },
      async getUrl() {
        return {};
      },
    };

    const danimadosDriver: MovieDriver = {
      id: "danimados",
      name: "Danimados",
      async getAll() {
        return {
          movies: [
            {
              title: "iCarly",
              link: "serie/da--icarly",
              image: "",
              rating: "",
              year: "",
              type: "serie",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return await new Promise((resolve) => setTimeout(() => resolve(undefined), 300));
      },
      async getUrl() {
        return {};
      },
    };

    const drivers: Record<string, MovieDriver> = {
      seriesflix: seriesflixDriver,
      lacartoons: lacartoonsDriver,
      danimados: danimadosDriver,
    };

    const matches = await resolveTmdbSources(
      {
        type: "serie",
        tmdbId: 12345,
        title: "iCarly",
        year: "2021",
        forceRefresh: true,
      },
      {
        detailVerifyTimeoutMs: 40,
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [
          { id: "seriesflix", name: "SeriesFlix" },
          { id: "lacartoons", name: "LACartoons" },
          { id: "danimados", name: "Danimados" },
        ],
        resolveDriver: (id) => drivers[id],
      },
    );

    const sf = matches.find((m) => m.provider === "seriesflix");
    const lc = matches.find((m) => m.provider === "lacartoons");
    const da = matches.find((m) => m.provider === "danimados");

    assert.ok(sf);
    assert.equal(sf.confidence, "high");
    assert.equal(sf.matchReason, "title_year");
    assert.equal(sf.year, "2021");

    assert.equal(lc, undefined, "Mismatched year in getDetail must discard candidate");

    assert.ok(da);
    assert.equal(da.confidence, "medium");
    assert.equal(da.matchReason, "title_unverified");
  });

  it("falls back automatically to Stremio HTTP addons when local providers fail", async () => {
    const emptyDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return { movies: [], lastPageNumber: 1 };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        throw new Error("unavailable");
      },
    };

    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const url = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        recordPendingReview: () => {},
        cache: {
          get: (k) => mem.get(k) ?? null,
          set: (k, v) => {
            mem.set(k, v);
          },
        },
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => emptyDriver,
        resolveStremioStream: async (target) => {
          assert.equal(target.imdbId, "tt0113497");
          assert.equal(target.type, "movie");
          return {
            url: "/api/video/m3u8?url=https%3A%2F%2Fstremio.test%2Flatino.m3u8",
            referer: "https://stremio.test/",
          };
        },
      },
    );

    assert.ok(url.url?.includes("stremio.test"));
  });

  it("appends ephemeral Stremio streams to resolveTmdbSources without persisting them in 24h cache, and skips series without coords", async () => {
    let stremioCalls = 0;
    const savedBatches: unknown[][] = [];

    const noCoordsSeries = await resolveTmdbSources(
      {
        type: "serie",
        tmdbId: 1405,
        title: "Dexter",
        year: "2006",
        imdbId: "tt0773262",
        forceRefresh: true,
      },
      {
        cache: {
          get: () => null,
          set: (_k, v) => {
            savedBatches.push(v);
          },
        },
        getAvailableProviders: () => [],
        queryStremioStreams: async () => {
          stremioCalls++;
          return [];
        },
      },
    );
    assert.equal(stremioCalls, 0, "Must not query Stremio series streams without season/episode");
    assert.equal(noCoordsSeries.length, 0);

    const withCoords = await resolveTmdbSources(
      {
        type: "serie",
        tmdbId: 1405,
        title: "Dexter",
        year: "2006",
        imdbId: "tt0773262",
        season: 8,
        episode: 8,
        forceRefresh: true,
      },
      {
        cache: {
          get: () => null,
          set: (_k, v) => {
            savedBatches.push(v);
          },
        },
        getAvailableProviders: () => [],
        queryStremioStreams: async (target) => {
          stremioCalls++;
          assert.equal(target.season, 8);
          assert.equal(target.episode, 8);
          return [
            {
              addonId: "nuvio",
              addonName: "Nuvio HTTP",
              url: "https://cdn.nuvio.test/dexter-8x08.m3u8",
              label: "1080p · Latino",
              languageScore: 40,
              qualityScore: 10,
              totalScore: 50,
              mediaType: "hls",
              referer: "https://nuvio.test/",
              headers: { Referer: "https://nuvio.test/" },
            },
          ];
        },
      },
    );

    assert.equal(stremioCalls, 1);
    assert.equal(withCoords.length, 1);
    assert.ok(withCoords[0].provider.startsWith("stremio:nuvio:"));
    assert.equal(withCoords[0].confidence, "high");
    assert.equal(withCoords[0].matchReason, "imdb_id");
    assert.equal(savedBatches[savedBatches.length - 1].length, 0, "Ephemeral Stremio streams must not be persisted in 24h SQLite cache");

    const manualStream = await resolveAlternateStream({
      provider: withCoords[0].provider,
      link: withCoords[0].link,
      detailContext: withCoords[0].context ?? undefined,
    });
    assert.ok(manualStream.url?.includes(encodeURIComponent("https://cdn.nuvio.test/dexter-8x08.m3u8")));
    assert.equal(manualStream.referer, "https://nuvio.test/");
  });

  it("does not query Stremio addons when local movie provider succeeds and gives unique provider IDs per Stremio stream", async () => {
    let queryCalls = 0;
    let resolveCalls = 0;
    const localOkDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-8844--jumanji",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "8844" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return { url: "/api/video/m3u8?url=https%3A%2F%2Flocal.ok%2Fmaster.m3u8" };
      },
    };

    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const url = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        recordPendingReview: () => {},
        cache: {
          get: (k) => mem.get(k) ?? null,
          set: (k, v) => {
            mem.set(k, v);
          },
        },
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => localOkDriver,
        queryStremioStreams: async () => {
          queryCalls++;
          return [];
        },
        resolveStremioStream: async () => {
          resolveCalls++;
          return null;
        },
      },
    );

    assert.ok(url.url?.includes("local.ok"));
    assert.equal(queryCalls, 0, "resolveTmdbStream must not double-query Stremio before local playback");
    assert.equal(resolveCalls, 0);

    const multi = await resolveTmdbSources(
      {
        type: "movie",
        tmdbId: 8844,
        title: "Jumanji",
        year: "1995",
        imdbId: "tt0113497",
        forceRefresh: true,
      },
      {
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [],
        queryStremioStreams: async () => [
          {
            addonId: "nuvio",
            addonName: "Nuvio",
            url: "https://cdn.nuvio.test/1080p.m3u8",
            label: "1080p · Latino",
            languageScore: 40,
            qualityScore: 10,
            totalScore: 50,
            mediaType: "hls",
            headers: {},
          },
          {
            addonId: "nuvio",
            addonName: "Nuvio",
            url: "https://cdn.nuvio.test/720p.m3u8",
            label: "720p · Latino",
            languageScore: 40,
            qualityScore: 6,
            totalScore: 46,
            mediaType: "hls",
            headers: {},
          },
        ],
      },
    );
    assert.equal(multi.length, 2);
    assert.notEqual(multi[0].provider, multi[1].provider, "Each Stremio stream must have a distinct provider key for UI state isolation");
  });

  it("caps slow failing local provider with perProviderStreamTimeoutMs so fallback provider or Stremio still resolves", async () => {
    const slowDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-8844--jumanji",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "8844" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return { url: "/too-slow" };
      },
    };

    const fastFallbackDriver: MovieDriver = {
      id: "gnula",
      name: "Gnula HD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "/pelicula/jumanji",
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
        return { url: "/api/video/m3u8?url=https%3A%2F%2Fgnula.ok%2Fmaster.m3u8" };
      },
    };

    const drivers: Record<string, MovieDriver> = {
      poseidonhd: slowDriver,
      gnula: fastFallbackDriver,
    };
    const mem = new Map<string, ReturnType<typeof getCachedTmdbSources>>();
    const startedAt = Date.now();
    const url = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        perProviderStreamTimeoutMs: 50,
        recordPendingReview: () => {},
        cache: {
          get: (k) => mem.get(k) ?? null,
          set: (k, v) => {
            mem.set(k, v);
          },
        },
        getAvailableProviders: () => [
          { id: "poseidonhd", name: "PoseidonHD" },
          { id: "gnula", name: "Gnula HD" },
        ],
        resolveDriver: (id) => drivers[id],
      },
    );

    assert.ok(url.url?.includes("gnula.ok"));
    assert.ok(Date.now() - startedAt < 350, "Slow provider must time out before stalling the stream resolution");
  });

  it("resolveAlternateProvidersForAction hydrates missing imdbId/year on TMDB series episodes so Stremio addons appear", async () => {
    const dexterFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/season/")) {
        return new Response(JSON.stringify({ name: "Temporada 8", episodes: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: 1405,
          name: "Dexter",
          original_name: "Dexter",
          first_air_date: "2006-10-01",
          overview: "Sinopsis",
          external_ids: { imdb_id: "tt0773262" },
          seasons: [],
        }),
        { status: 200 },
      );
    };

    let seenImdbId: string | undefined;
    const result = await resolveAlternateProvidersForAction(
      {
        title: "Dexter - ¿Ya llegamos?",
        type: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
      },
      {
        fetchFn: dexterFetch,
        token: "fake",
        cache: {
          get: () => [
            {
              provider: "gnula",
              providerName: "Gnula HD",
              link: "/serie/dexter",
              title: "Dexter",
              year: "2006",
              image: null,
              confidence: "high",
              matchReason: "title_year",
              score: 1,
              context: null,
            },
          ],
          set: () => {},
        },
        queryStremioStreams: async (q) => {
          seenImdbId = q.imdbId;
          return [
            {
              addonId: "notorrent",
              addonName: "NoTorrent",
              url: "https://addon.notorrent.test/dexter-8x08.m3u8",
              label: "720p · Latino",
              languageScore: 40,
              qualityScore: 6,
              totalScore: 46,
              mediaType: "hls",
              headers: {},
            },
          ];
        },
      },
    );

    assert.equal(seenImdbId, "tt0773262");
    assert.ok(result.alternatives.some((a) => a.provider === "gnula"));
    const stremioAlt = result.alternatives.find((a) => a.provider === "stremio:notorrent:1");
    assert.ok(stremioAlt);
    assert.ok(
      stremioAlt.image && stremioAlt.image.length > 0,
      `Expected Stremio alternative to include a poster/fallback image, got: ${String(stremioAlt.image)}`,
    );
  });

  it("resolveAlternateProvidersForAction enriches legacy non-TMDB searches with Stremio streams when a matched provider exposes tmdbId", async () => {
    const dexterFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/season/")) {
        return new Response(JSON.stringify({ name: "Temporada 8", episodes: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: 1405,
          name: "Dexter",
          original_name: "Dexter",
          first_air_date: "2006-10-01",
          overview: "Sinopsis",
          external_ids: { imdb_id: "tt0773262" },
          seasons: [],
        }),
        { status: 200 },
      );
    };

    const poseidonDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Dexter",
              link: "/serie/ph-1405--dexter",
              image: "",
              rating: "",
              year: "",
              type: "serie",
              context: { provider: "poseidonhd", tmdbId: "1405" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return {};
      },
    };

    const result = await resolveAlternateProvidersForAction(
      {
        title: "Dexter - ¿Cuándo llegamos?",
        type: "serie",
        excludeProvider: "gnula",
        season: 8,
        episode: 8,
      },
      {
        fetchFn: dexterFetch,
        token: "fake",
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => poseidonDriver,
        queryStremioStreams: async (q) => {
          assert.equal(q.imdbId, "tt0773262");
          assert.equal(q.season, 8);
          assert.equal(q.episode, 8);
          return [
            {
              addonId: "notorrent",
              addonName: "NoTorrent",
              url: "https://addon.notorrent.test/dexter-8x08.m3u8",
              label: "720p · Latino",
              languageScore: 40,
              qualityScore: 6,
              totalScore: 46,
              mediaType: "hls",
              headers: {},
            },
          ];
        },
      },
    );

    assert.ok(result.alternatives.some((a) => a.provider === "poseidonhd"));
    assert.ok(result.alternatives.some((a) => a.provider === "stremio:notorrent:1"));
  });

  it("prioritizes saved custom sources first in resolveTmdbStream without calling local scrapers", async () => {
    let localGetUrlCalled = false;
    const localDriver: MovieDriver = {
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
        localGetUrlCalled = true;
        return { url: "/local-stream.m3u8" };
      },
    };

    const resolved = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        recordPendingReview: () => {},
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => localDriver,
        listCustomSources: () => [
          {
            id: "custom-okru-1",
            mediaType: "movie",
            tmdbId: 8844,
            season: 0,
            episode: 0,
            sourceUrl: "https://ok.ru/videoembed/4736989530741",
            hostName: "OK.ru",
            language: "Latino",
            label: "OK.ru · Latino",
            videoTitle: "Jumanji 1995",
            durationSeconds: 6200,
            maxQualityHeight: 720,
            availableQualities: ["480p", "720p"],
            mediaTitle: "Jumanji",
            mediaYear: "1995",
            posterUrl: "",
            createdBy: "admin@liss.tv",
            createdAt: 1000,
          },
        ],
        resolveCustomSource: async (sourceId) => {
          assert.equal(sourceId, "custom-okru-1");
          return {
            url: "/api/video/m3u8?url=https%3A%2F%2Fvd1.okcdn.ru%2Fjumanji.m3u8&referer=https%3A%2F%2Fok.ru%2F",
            directSegments: false,
            referer: "https://ok.ru/",
          };
        },
      },
    );

    assert.equal(localGetUrlCalled, false);
    assert.ok(resolved.url?.includes("okcdn.ru"));
  });

  it("prepends custom:<id> alternatives at index 0 with poster image without persisting into 24h cache", async () => {
    const cachedWrites: { key: string; providers: string[] }[] = [];
    const cache = {
      get: () => null,
      set: (key: string, sources: NonNullable<ReturnType<typeof getCachedTmdbSources>>) => {
        cachedWrites.push({ key, providers: sources.map((s) => s.provider) });
      },
    };

    const poseidonDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-1--jumanji",
              image: "https://img.test/jumanji.jpg",
              rating: "8.0",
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
        return {};
      },
    };

    const sources = await resolveTmdbSources(
      {
        type: "movie",
        tmdbId: 8844,
        title: "Jumanji",
        year: "1995",
        image: "https://image.tmdb.org/t/p/w500/jumanji.jpg",
        includeStremio: false,
      },
      {
        cache,
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => poseidonDriver,
        listCustomSources: () => [
          {
            id: "custom-okru-1",
            mediaType: "movie",
            tmdbId: 8844,
            season: 0,
            episode: 0,
            sourceUrl: "https://ok.ru/videoembed/4736989530741",
            hostName: "OK.ru",
            language: "Latino",
            label: "OK.ru · Latino",
            videoTitle: "Jumanji 1995",
            durationSeconds: 6200,
            maxQualityHeight: 720,
            availableQualities: ["480p", "720p"],
            mediaTitle: "Jumanji",
            mediaYear: "1995",
            posterUrl: "",
            createdBy: "admin@liss.tv",
            createdAt: 1000,
          },
        ],
      },
    );

    assert.equal(sources[0].provider, "custom:custom-okru-1");
    assert.equal(sources[0].providerName, "Mi fuente · OK.ru");
    assert.equal(sources[0].title, "720p · OK.ru · Latino");
    assert.equal(sources[0].image, "https://image.tmdb.org/t/p/w500/jumanji.jpg");
    assert.equal(sources[0].context?.tmdbId, 8844);
    assert.equal(sources[0].context?.year, "1995");
    assert.equal(sources[1].provider, "poseidonhd");
    assert.equal(cachedWrites.length, 1);
    assert.ok(!cachedWrites[0].providers.some((p) => p.startsWith("custom:")));
  });

  it("records pending review before Stremio fallback when no traditional source succeeds, and skips when custom or traditional succeeds", async () => {
    const emptyDriver: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return { movies: [], lastPageNumber: 1 };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        throw new Error("unavailable");
      },
    };

    // 1) Custom source succeeds -> no pending review recorded, tags provider as custom:<id>
    const customRecorded: RecordPendingReviewInput[] = [];
    const customStream = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [],
        listCustomSources: () => [
          {
            id: "custom-1",
            mediaType: "movie",
            tmdbId: 8844,
            season: 0,
            episode: 0,
            sourceUrl: "https://ok.ru/videoembed/123",
            hostName: "OK.ru",
            language: "Latino",
            label: "OK.ru · Latino",
            videoTitle: "Jumanji",
            durationSeconds: 6000,
            maxQualityHeight: 720,
            availableQualities: ["720p"],
            mediaTitle: "Jumanji",
            mediaYear: "1995",
            posterUrl: "",
            createdBy: "",
            createdAt: 1000,
          },
        ],
        resolveCustomSource: async () => ({
          url: "/api/video/m3u8?url=https%3A%2F%2Fokcdn.test%2Fv.m3u8",
        }),
        recordPendingReview: (entry) => {
          customRecorded.push(entry);
        },
      },
    );
    assert.equal(customRecorded.length, 0);
    assert.equal(customStream.provider, "custom:custom-1");

    // 2) Traditional provider succeeds -> no pending review recorded, tags traditional provider id
    const okTraditional: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-8844--jumanji",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "8844" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return { url: "/api/video/m3u8?url=https%3A%2F%2Ftrad.ok%2Fv.m3u8" };
      },
    };
    const traditionalOkRecorded: RecordPendingReviewInput[] = [];
    const traditionalStream = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => okTraditional,
        listCustomSources: () => [],
        recordPendingReview: (entry) => {
          traditionalOkRecorded.push(entry);
        },
      },
    );
    assert.equal(traditionalOkRecorded.length, 0);
    assert.equal(traditionalStream.provider, "poseidonhd");

    // 3) No traditional sources + Stremio addon succeeds -> STILL records no_traditional_sources & tags stremio:* provider
    const stremioFallbackRecorded: RecordPendingReviewInput[] = [];
    const stremioUrl = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => emptyDriver,
        listCustomSources: () => [],
        resolveStremioStream: async () => ({
          url: "/api/video/m3u8?url=https%3A%2F%2Fstremio.test%2Flatino.m3u8",
        }),
        recordPendingReview: (entry) => {
          stremioFallbackRecorded.push(entry);
        },
      },
    );
    assert.ok(stremioUrl.url?.includes("stremio.test"));
    assert.ok(
      stremioUrl.provider?.startsWith("stremio:"),
      "Automatic Stremio fallback stream must retain stremio:* provider identity",
    );
    assert.equal(stremioFallbackRecorded.length, 1);
    assert.equal(stremioFallbackRecorded[0].reason, "no_traditional_sources");
    assert.equal(stremioFallbackRecorded[0].mediaTitle, "Jumanji");
    assert.equal(stremioFallbackRecorded[0].mediaYear, "1995");
    assert.equal(stremioFallbackRecorded[0].tmdbId, 8844);

    // 4) Only medium/unverified matches -> records only_unverified_matches
    const similarDriver: MovieDriver = {
      id: "gnula",
      name: "Gnula HD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "/pelicula/jumanji-unverified",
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
        return { url: "/should-not-run" };
      },
    };
    const similarRecorded: RecordPendingReviewInput[] = [];
    await assert.rejects(
      () =>
        resolveTmdbStream(
          { type: "movie", tmdbId: 8844 },
          {
            fetchFn: makeTmdbFetch(),
            token: "fake",
            cache: { get: () => null, set: () => {} },
            getAvailableProviders: () => [{ id: "gnula", name: "Gnula HD" }],
            resolveDriver: () => similarDriver,
            listCustomSources: () => [],
            resolveStremioStream: async () => null,
            recordPendingReview: (entry) => {
              similarRecorded.push(entry);
            },
          },
        ),
      (err) => err instanceof TmdbNoPlayableSourceError,
    );
    assert.equal(similarRecorded.length, 1);
    assert.equal(similarRecorded[0].reason, "only_unverified_matches");

    // 5) Verified traditional provider fails -> records traditional_providers_failed
    const failingTraditional: MovieDriver = {
      id: "poseidonhd",
      name: "PoseidonHD",
      async getAll() {
        return {
          movies: [
            {
              title: "Jumanji",
              link: "pelicula/ph-8844--jumanji",
              image: "",
              rating: "",
              year: "1995",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "8844" },
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        throw new Error("no playable servers");
      },
    };
    const failedTradRecorded: RecordPendingReviewInput[] = [];
    await assert.rejects(
      () =>
        resolveTmdbStream(
          { type: "movie", tmdbId: 8844 },
          {
            fetchFn: makeTmdbFetch(),
            token: "fake",
            cache: { get: () => null, set: () => {} },
            getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
            resolveDriver: () => failingTraditional,
            listCustomSources: () => [],
            resolveStremioStream: async () => null,
            recordPendingReview: (entry) => {
              failedTradRecorded.push(entry);
            },
          },
        ),
      (err) => err instanceof TmdbNoPlayableSourceError,
    );
    assert.equal(failedTradRecorded.length, 1);
    assert.equal(failedTradRecorded[0].reason, "traditional_providers_failed");
    assert.ok(failedTradRecorded[0].lastError?.includes("poseidonhd"));

    // 6) Recorder throwing must NOT break Stremio fallback
    const resilientUrl = await resolveTmdbStream(
      { type: "movie", tmdbId: 8844 },
      {
        fetchFn: makeTmdbFetch(),
        token: "fake",
        cache: { get: () => null, set: () => {} },
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => emptyDriver,
        listCustomSources: () => [],
        resolveStremioStream: async () => ({
          url: "/api/video/m3u8?url=https%3A%2F%2Fstremio.resilient%2Fv.m3u8",
        }),
        recordPendingReview: () => {
          throw new Error("SQLITE_BUSY");
        },
      },
    );
    assert.ok(resilientUrl.url?.includes("stremio.resilient"));

    // 7) Series without valid positive season/episode must NOT record orphan 0:0 row
    const seriesNoCoordsRecorded: RecordPendingReviewInput[] = [];
    const seriesFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: 1405,
          name: "Dexter",
          original_name: "Dexter",
          first_air_date: "2006-10-01",
          overview: "Sinopsis",
          seasons: [],
          external_ids: {},
        }),
        { status: 200 },
      );
    await assert.rejects(
      () =>
        resolveTmdbStream(
          { type: "serie", tmdbId: 1405 },
          {
            fetchFn: seriesFetch,
            token: "fake",
            cache: { get: () => null, set: () => {} },
            getAvailableProviders: () => [],
            listCustomSources: () => [],
            recordPendingReview: (entry) => {
              seriesNoCoordsRecorded.push(entry);
            },
          },
        ),
      (err) => err instanceof TmdbNoPlayableSourceError,
    );
    assert.equal(seriesNoCoordsRecorded.length, 0);
  });
});
