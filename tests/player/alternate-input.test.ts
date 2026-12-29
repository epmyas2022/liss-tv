import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAlternateProvidersInputFromPreview } from "@/utils/player-alternatives";

describe("buildAlternateProvidersInputFromPreview", () => {
  it("forwards TMDB alternativeTitles along with tmdbId, originalTitle, year, and imdbId", () => {
    const input = buildAlternateProvidersInputFromPreview({
      preview: {
        title: "La venganza",
        link: "pelicula/tmdb--1620334",
        context: {
          provider: "tmdb",
          tmdbId: 1620334,
          originalTitle: "Zemsta",
          alternativeTitles: ["Revenge", "", 123],
          year: "2026",
          imdbId: "tt39384188",
        },
      },
      currentProvider: "tmdb",
    });

    assert.equal(input.title, "La venganza");
    assert.equal(input.type, "movie");
    assert.equal(input.tmdbId, 1620334);
    assert.equal(input.originalTitle, "Zemsta");
    assert.deepEqual(input.alternativeTitles, ["Revenge"]);
    assert.equal(input.year, "2026");
    assert.equal(input.imdbId, "tt39384188");
  });

  it("omits alternativeTitles when absent or empty", () => {
    const input = buildAlternateProvidersInputFromPreview({
      preview: {
        title: "Breaking Bad",
        link: "/serie/tmdb--1396#s1-e1",
        context: { provider: "tmdb", tmdbId: 1396 },
      },
      currentProvider: "tmdb",
      season: 1,
      episode: 1,
    });

    assert.equal(input.type, "serie");
    assert.equal(input.alternativeTitles, undefined);
    assert.equal(input.season, 1);
    assert.equal(input.episode, 1);
  });
});
