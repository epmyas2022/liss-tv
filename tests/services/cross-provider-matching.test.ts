import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyProviderMatch,
  findAlternateProviders,
  getMatchPriority,
} from "@/services/cross-provider.service";
import type { MovieDriver } from "@/types/movie";

describe("classifyProviderMatch", () => {
  it("returns high confidence for exact imdb_id match with same type", () => {
    const res = classifyProviderMatch(
      { title: "Fight Club", year: "1999", type: "movie", imdbId: "tt0137523" },
      {
        title: "El club de la lucha",
        year: "1999",
        type: "movie",
        context: { imdbId: "tt0137523" },
      },
    );
    assert.equal(res.confidence, "high");
    assert.equal(res.reason, "imdb_id");
  });

  it("returns high confidence for exact tmdb_id match with same type", () => {
    const res = classifyProviderMatch(
      { title: "Breaking Bad", year: "2008", type: "serie", tmdbId: 1396 },
      {
        title: "Breaking Bad",
        year: "2008",
        type: "serie",
        context: { tmdbId: "1396" },
      },
    );
    assert.equal(res.confidence, "high");
    assert.equal(res.reason, "tmdb_id");
  });

  it("returns high confidence for exact normalized title or originalTitle within +-1 year", () => {
    const res = classifyProviderMatch(
      {
        title: "El club de la pelea",
        originalTitle: "Fight Club",
        year: "1999",
        type: "movie",
      },
      { title: "Fight Club", year: "2000", type: "movie" },
    );
    assert.equal(res.confidence, "high");
    assert.equal(res.reason, "title_year");
  });

  it("rejects Jumanji 1995 vs Jumanji 2017 and iCarly 2007 vs 2021 by year mismatch", () => {
    const jumanji = classifyProviderMatch(
      { title: "Jumanji", year: "1995", type: "movie" },
      { title: "Jumanji", year: "2017", type: "movie" },
    );
    assert.equal(jumanji.confidence, "rejected");
    assert.equal(jumanji.reason, "year_mismatch");

    const icarly = classifyProviderMatch(
      { title: "iCarly", year: "2007", type: "serie" },
      { title: "iCarly", year: "2021", type: "serie" },
    );
    assert.equal(icarly.confidence, "rejected");
    assert.equal(icarly.reason, "year_mismatch");
  });

  it("rejects movie vs serie with identical title and year", () => {
    const res = classifyProviderMatch(
      { title: "Halo", year: "2022", type: "serie" },
      { title: "Halo", year: "2022", type: "movie" },
    );
    assert.equal(res.confidence, "rejected");
    assert.equal(res.reason, "type_mismatch");
  });

  it("returns medium confidence for strong fuzzy title match when year is absent or compatible", () => {
    const res = classifyProviderMatch(
      { title: "Jumanji: Bienvenidos a la jungla", year: "2017", type: "movie" },
      { title: "Jumanji: En la jungla", year: "", type: "movie" },
    );
    assert.equal(res.confidence, "medium");
    assert.equal(res.reason, "fuzzy");
  });

  it("rejects mismatched tmdbId or imdbId even when title and year match", () => {
    const wrongTmdb = classifyProviderMatch(
      { title: "La venganza", year: "2026", type: "movie", tmdbId: 1620334 },
      { title: "La venganza", year: "2026", type: "movie", context: { tmdbId: "399173" } },
    );
    assert.equal(wrongTmdb.confidence, "rejected");
    assert.equal(wrongTmdb.reason, "id_mismatch");

    const wrongImdb = classifyProviderMatch(
      { title: "La venganza", year: "2026", type: "movie", imdbId: "tt39384188" },
      { title: "La venganza", year: "2026", type: "movie", context: { imdbId: "TT99999999" } },
    );
    assert.equal(wrongImdb.confidence, "rejected");
    assert.equal(wrongImdb.reason, "id_mismatch");
  });

  it("demotes exact title without candidate year to medium title_unverified when target has year", () => {
    const res = classifyProviderMatch(
      { title: "Harry Potter", year: "2026", type: "serie", tmdbId: 224377 },
      { title: "Harry Potter", year: "", type: "serie" },
    );
    assert.equal(res.confidence, "medium");
    assert.equal(res.reason, "title_unverified");
  });

  it("matches alternativeTitles (English) and candidate context.originalTitle with confirmed year as high", () => {
    const viaAlt = classifyProviderMatch(
      {
        title: "La venganza",
        originalTitle: "Zemsta",
        alternativeTitles: ["Revenge"],
        year: "2026",
        type: "movie",
      },
      { title: "Revenge", year: "2026", type: "movie" },
    );
    assert.equal(viaAlt.confidence, "high");
    assert.equal(viaAlt.reason, "title_year");

    const viaCandidateOriginal = classifyProviderMatch(
      {
        title: "La venganza",
        originalTitle: "Zemsta",
        year: "2026",
        type: "movie",
      },
      {
        title: "Otro titulo local",
        year: "2026",
        type: "movie",
        context: { originalTitle: "Zemsta" },
      },
    );
    assert.equal(viaCandidateOriginal.confidence, "high");
    assert.equal(viaCandidateOriginal.reason, "title_year");
  });

  it("rejects unrelated titles that merely contain a short query substring", () => {
    for (const [title, year] of [
      ["Bambi: La venganza", "2025"],
      ["Sisu: Camino a la venganza", "2025"],
      ["La venganza del Charro Negro", "2026"],
    ] as const) {
      const res = classifyProviderMatch(
        { title: "La venganza", originalTitle: "Zemsta", year: "2026", type: "movie" },
        { title, year, type: "movie" },
      );
      assert.equal(res.confidence, "rejected", `Expected rejection for "${title}"`);
    }
  });

  it("ranks external ID match above title_year and selects exact tmdbId among homonymous PoseidonHD items", async () => {
    assert.ok(
      getMatchPriority({ confidence: "high", matchReason: "tmdb_id" }) >
        getMatchPriority({ confidence: "high", matchReason: "title_year" }),
    );
    assert.ok(
      getMatchPriority({ confidence: "high", matchReason: "title_year" }) >
        getMatchPriority({ confidence: "medium", matchReason: "title_unverified" }),
    );
    assert.ok(
      getMatchPriority({ confidence: "medium", matchReason: "title_unverified" }) >
        getMatchPriority({ confidence: "medium", matchReason: "fuzzy" }),
    );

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
              id: "726897",
              title: "La Venganza",
              link: "/pelicula/ph-726897--la-venganza",
              image: "",
              rating: "",
              year: "",
              type: "movie",
              context: { provider: "poseidonhd", tmdbId: "726897" },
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

    const result = await findAlternateProviders(
      {
        title: "La venganza",
        originalTitle: "Zemsta",
        year: "2026",
        tmdbId: 1620334,
        type: "movie",
      },
      {
        getAvailableProviders: () => [{ id: "poseidonhd", name: "PoseidonHD" }],
        resolveDriver: () => poseidonDriver,
      },
    );

    assert.equal(result.alternatives.length, 1);
    assert.equal(result.alternatives[0].link, "/pelicula/ph-1620334--la-venganza");
    assert.equal(result.alternatives[0].confidence, "high");
    assert.equal(result.alternatives[0].matchReason, "tmdb_id");
  });
});
