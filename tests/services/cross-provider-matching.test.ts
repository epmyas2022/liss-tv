import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyProviderMatch } from "@/services/cross-provider.service";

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
});
