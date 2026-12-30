import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  deleteCustomSource,
  getCustomSourceById,
  getCustomSourceCountsByEpisode,
  listAllCustomSources,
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

  it("migrates legacy custom_sources table idempotently and filters global library & episode counts", () => {
    const db = new Database(":memory:");
    // Simulate legacy schema before quality/library columns existed
    db.exec(`
      CREATE TABLE custom_sources (
        id TEXT PRIMARY KEY,
        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'serie')),
        tmdb_id INTEGER NOT NULL,
        season INTEGER NOT NULL DEFAULT 0,
        episode INTEGER NOT NULL DEFAULT 0,
        source_url TEXT NOT NULL,
        host_name TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'Latino',
        label TEXT NOT NULL,
        video_title TEXT NOT NULL DEFAULT '',
        duration_seconds INTEGER,
        created_by TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        UNIQUE(media_type, tmdb_id, season, episode, source_url)
      );
      INSERT INTO custom_sources (
        id, media_type, tmdb_id, season, episode, source_url, host_name,
        language, label, video_title, duration_seconds, created_by, created_at
      ) VALUES (
        'legacy-1', 'movie', 33217, 0, 0, 'https://ok.ru/videoembed/4736989530741', 'OK.ru',
        'Latino', 'OK.ru · Latino', 'Legacy Video', 5580, 'admin@liss.tv', 1000
      );
    `);

    const migrated = listAllCustomSources({}, { db });
    assert.equal(migrated.length, 1);
    assert.equal(migrated[0].id, "legacy-1");
    assert.equal(migrated[0].maxQualityHeight, null);
    assert.deepEqual(migrated[0].availableQualities, []);
    assert.equal(migrated[0].mediaTitle, "");
    assert.equal(migrated[0].mediaYear, "");
    assert.equal(migrated[0].posterUrl, "");

    // Insert new rows with full quality + snapshot metadata
    upsertCustomSource(
      {
        mediaType: "movie",
        tmdbId: 550,
        sourceUrl: "https://ok.ru/videoembed/9999999999991",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
        videoTitle: "Fight Club 1080p",
        durationSeconds: 8340,
        maxQualityHeight: 1080,
        availableQualities: ["360p", "480p", "720p", "1080p"],
        mediaTitle: "El club de la pelea",
        mediaYear: "1999",
        posterUrl: "https://image.tmdb.org/t/p/w500/fc.jpg",
      },
      { db, now: 3000 },
    );
    upsertCustomSource(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        sourceUrl: "https://ok.ru/videoembed/9999999999992",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
        maxQualityHeight: 720,
        availableQualities: ["480p", "720p"],
        mediaTitle: "Dexter",
        mediaYear: "2006",
      },
      { db, now: 4000 },
    );
    upsertCustomSource(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        sourceUrl: "https://ok.ru/videoembed/9999999999993",
        hostName: "OK.ru",
        language: "Sub",
        label: "OK.ru · Sub",
        maxQualityHeight: 360,
        availableQualities: ["360p"],
        mediaTitle: "Dexter",
        mediaYear: "2006",
      },
      { db, now: 5000 },
    );
    upsertCustomSource(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 9,
        sourceUrl: "https://ok.ru/videoembed/9999999999994",
        hostName: "OK.ru",
        language: "Latino",
        label: "OK.ru · Latino",
        maxQualityHeight: 720,
        availableQualities: ["720p"],
        mediaTitle: "Dexter",
        mediaYear: "2006",
      },
      { db, now: 6000 },
    );

    // Filter by minQualityHeight excludes NULL and 360p
    const hdOnly = listAllCustomSources({ minQualityHeight: 720 }, { db });
    assert.equal(hdOnly.length, 3);
    assert.ok(hdOnly.every((r) => (r.maxQualityHeight ?? 0) >= 720));

    // Filter by search & mediaType
    const fightClub = listAllCustomSources({ search: "pelea", mediaType: "movie" }, { db });
    assert.equal(fightClub.length, 1);
    assert.equal(fightClub[0].tmdbId, 550);
    assert.deepEqual(fightClub[0].availableQualities, ["360p", "480p", "720p", "1080p"]);
    assert.equal(fightClub[0].posterUrl, "https://image.tmdb.org/t/p/w500/fc.jpg");

    // Episode counts for Dexter
    const counts = getCustomSourceCountsByEpisode(1405, { db });
    assert.deepEqual(counts, { "8:8": 2, "8:9": 1 });

    // Other TMDB ID returns empty counts
    assert.deepEqual(getCustomSourceCountsByEpisode(99999, { db }), {});

    db.close();
  });
});
