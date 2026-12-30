import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  deleteCustomSource,
  getCustomSourceById,
  listCustomSources,
  upsertCustomSource,
} from "@/services/custom-source.store";

describe("custom-source.store", () => {
  it("stores, lists, fetches by id, upserts duplicate URLs without duplicating rows, and deletes cleanly", () => {
    const db = new Database(":memory:");

    const created = upsertCustomSource(
      {
        mediaType: "movie",
        tmdbId: 33217,
        sourceUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
        videoTitle: "El diario de un chico en apuros 1 (2010)",
        durationSeconds: 5580,
        createdBy: "admin@liss.tv",
      },
      { db, now: 1_700_000_000_000 },
    );

    assert.ok(created.id.length > 0);
    assert.equal(created.season, 0);
    assert.equal(created.episode, 0);
    assert.equal(created.durationSeconds, 5580);

    const fetched = getCustomSourceById(created.id, { db });
    assert.deepEqual(fetched, created);

    // Upsert same (mediaType, tmdbId, season, episode, sourceUrl) updates in place
    const updated = upsertCustomSource(
      {
        mediaType: "movie",
        tmdbId: 33217,
        sourceUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        language: "Español",
        label: "OK.ru · Español HD",
        videoTitle: "El diario de Greg (2010)",
        durationSeconds: 5590,
        createdBy: "admin@liss.tv",
      },
      { db, now: 1_700_000_005_000 },
    );

    assert.equal(updated.id, created.id);
    assert.equal(updated.label, "OK.ru · Español HD");
    assert.equal(updated.language, "Español");

    const listed = listCustomSources({ mediaType: "movie", tmdbId: 33217 }, { db });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, created.id);

    assert.equal(deleteCustomSource(created.id, { db }), true);
    assert.equal(deleteCustomSource(created.id, { db }), false);
    assert.equal(getCustomSourceById(created.id, { db }), null);
    assert.deepEqual(listCustomSources({ mediaType: "movie", tmdbId: 33217 }, { db }), []);
  });

  it("isolates series episode sources strictly by season and episode", () => {
    const db = new Database(":memory:");

    upsertCustomSource(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        sourceUrl: "https://ok.ru/videoembed/111111111111",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
      },
      { db, now: 1000 },
    );
    upsertCustomSource(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 9,
        sourceUrl: "https://ok.ru/videoembed/222222222222",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
      },
      { db, now: 2000 },
    );

    const ep8 = listCustomSources({ mediaType: "serie", tmdbId: 1405, season: 8, episode: 8 }, { db });
    const ep9 = listCustomSources({ mediaType: "serie", tmdbId: 1405, season: 8, episode: 9 }, { db });
    const movie = listCustomSources({ mediaType: "movie", tmdbId: 1405 }, { db });

    assert.equal(ep8.length, 1);
    assert.equal(ep8[0].sourceUrl, "https://ok.ru/videoembed/111111111111");
    assert.equal(ep9.length, 1);
    assert.equal(ep9[0].sourceUrl, "https://ok.ru/videoembed/222222222222");
    assert.equal(movie.length, 0);
  });
});
