import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  countPendingReviews,
  dismissPendingReview,
  listPendingReviews,
  markPendingReviewResolved,
  recordPendingReview,
} from "@/services/pending-review.store";

describe("pending-review.store", () => {
  it("records movie failures, deduplicates by target, increments failureCount, and preserves metadata", () => {
    const db = new Database(":memory:");

    const first = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 33217,
        mediaTitle: "El diario de un chico en apuros",
        mediaYear: "2010",
        posterUrl: "https://image.tmdb.org/t/p/w500/diary.jpg",
        reason: "only_unverified_matches",
        lastError: "Solo coincidencias similares: Gnula",
      },
      { db, now: 1_700_000_000_000 },
    );

    assert.ok(first);
    assert.equal(first.mediaType, "movie");
    assert.equal(first.tmdbId, 33217);
    assert.equal(first.season, 0);
    assert.equal(first.episode, 0);
    assert.equal(first.failureCount, 1);
    assert.equal(first.status, "pending");
    assert.equal(first.firstFailedAt, 1_700_000_000_000);
    assert.equal(first.lastFailedAt, 1_700_000_000_000);
    assert.equal(first.resolvedAt, null);

    // Repeat failure without title/poster preserves existing non-empty metadata
    const second = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 33217,
        reason: "traditional_providers_failed",
        lastError: "poseidonhd: timeout",
      },
      { db, now: 1_700_000_060_000 },
    );

    assert.ok(second);
    assert.equal(second.id, first.id);
    assert.equal(second.failureCount, 2);
    assert.equal(second.status, "pending");
    assert.equal(second.reason, "traditional_providers_failed");
    assert.equal(second.lastError, "poseidonhd: timeout");
    assert.equal(second.mediaTitle, "El diario de un chico en apuros");
    assert.equal(second.mediaYear, "2010");
    assert.equal(second.posterUrl, "https://image.tmdb.org/t/p/w500/diary.jpg");
    assert.equal(second.firstFailedAt, 1_700_000_000_000);
    assert.equal(second.lastFailedAt, 1_700_000_060_000);

    assert.equal(countPendingReviews({ db }), 1);
    db.close();
  });

  it("isolates series by season/episode and rejects invalid coordinates or tmdbId", () => {
    const db = new Database(":memory:");

    assert.equal(
      recordPendingReview(
        {
          mediaType: "movie",
          tmdbId: 0,
          reason: "no_traditional_sources",
        },
        { db },
      ),
      null,
    );

    assert.equal(
      recordPendingReview(
        {
          mediaType: "serie",
          tmdbId: 1405,
          reason: "no_traditional_sources",
        },
        { db },
      ),
      null,
    );

    assert.equal(
      recordPendingReview(
        {
          mediaType: "serie",
          tmdbId: 1405,
          season: 8,
          episode: 0,
          reason: "no_traditional_sources",
        },
        { db },
      ),
      null,
    );

    const ep8 = recordPendingReview(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        mediaTitle: "Dexter",
        mediaYear: "2006",
        reason: "no_traditional_sources",
      },
      { db, now: 1_000 },
    );
    const ep9 = recordPendingReview(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 9,
        mediaTitle: "Dexter",
        mediaYear: "2006",
        reason: "traditional_providers_failed",
      },
      { db, now: 2_000 },
    );

    assert.ok(ep8 && ep9);
    assert.notEqual(ep8.id, ep9.id);
    assert.equal(countPendingReviews({ db }), 2);

    const items = listPendingReviews({}, { db });
    assert.deepEqual(
      items.map((item) => item.episode),
      [9, 8],
    );
    db.close();
  });

  it("reopens resolved rows on new failure, but keeps dismissed rows dismissed", () => {
    const db = new Database(":memory:");

    const movie = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 100,
        mediaTitle: "Swindle",
        reason: "no_traditional_sources",
      },
      { db, now: 1_000 },
    );
    const serie = recordPendingReview(
      {
        mediaType: "serie",
        tmdbId: 200,
        season: 1,
        episode: 2,
        mediaTitle: "Show X",
        reason: "traditional_providers_failed",
      },
      { db, now: 1_500 },
    );
    assert.ok(movie && serie);

    // Mark movie resolved
    assert.equal(
      markPendingReviewResolved({ mediaType: "movie", tmdbId: 100 }, { db, now: 2_000 }),
      true,
    );
    assert.equal(
      markPendingReviewResolved({ mediaType: "movie", tmdbId: 100 }, { db, now: 2_100 }),
      false,
    );
    assert.equal(countPendingReviews({ db }), 1);

    // Dismiss serie
    assert.equal(dismissPendingReview(serie.id, { db }), true);
    assert.equal(dismissPendingReview("non-existent", { db }), false);
    assert.equal(countPendingReviews({ db }), 0);

    // New failure on resolved movie -> reopens to pending and clears resolvedAt
    const reopened = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 100,
        reason: "playback_error",
        lastError: "Custom source returned 404",
      },
      { db, now: 3_000 },
    );
    assert.ok(reopened);
    assert.equal(reopened.status, "pending");
    assert.equal(reopened.resolvedAt, null);
    assert.equal(reopened.failureCount, 2);
    assert.equal(reopened.reason, "playback_error");

    // New failure on dismissed serie -> remains dismissed
    const stillDismissed = recordPendingReview(
      {
        mediaType: "serie",
        tmdbId: 200,
        season: 1,
        episode: 2,
        reason: "traditional_providers_failed",
      },
      { db, now: 4_000 },
    );
    assert.ok(stillDismissed);
    assert.equal(stillDismissed.status, "dismissed");
    assert.equal(stillDismissed.failureCount, 2);
    assert.equal(countPendingReviews({ db }), 1);

    db.close();
  });

  it("filters pending reviews by mediaType, search query, and status", () => {
    const db = new Database(":memory:");

    recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 1196141,
        mediaTitle: "Swindle",
        mediaYear: "2013",
        reason: "no_traditional_sources",
        lastError: "Sin coincidencias en proveedores tradicionales",
      },
      { db, now: 1_000 },
    );
    recordPendingReview(
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        mediaTitle: "Dexter",
        mediaYear: "2006",
        reason: "traditional_providers_failed",
        lastError: "poseidonhd: timeout",
      },
      { db, now: 2_000 },
    );

    assert.equal(listPendingReviews({ mediaType: "movie" }, { db }).length, 1);
    assert.equal(listPendingReviews({ mediaType: "serie" }, { db }).length, 1);
    assert.equal(listPendingReviews({ search: "swind" }, { db }).length, 1);
    assert.equal(listPendingReviews({ search: "timeout" }, { db }).length, 1);
    assert.equal(listPendingReviews({ search: "1405" }, { db }).length, 1);
    assert.equal(listPendingReviews({ search: "nope" }, { db }).length, 0);

    db.close();
  });

  it("fills missing metadata on conflict without overwriting existing non-empty metadata", () => {
    const db = new Database(":memory:");

    const initial = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 555,
        mediaTitle: "Canonical TMDB Title",
        mediaYear: "",
        posterUrl: "https://image.tmdb.org/t/p/w500/canonical.jpg",
        reason: "no_traditional_sources",
      },
      { db, now: 1_000 },
    );
    assert.ok(initial);

    const updated = recordPendingReview(
      {
        mediaType: "movie",
        tmdbId: 555,
        mediaTitle: "Viewer Spoofed Title",
        mediaYear: "2013",
        posterUrl: "https://attacker.example/beacon.png",
        reason: "playback_error",
      },
      { db, now: 2_000 },
    );
    assert.ok(updated);
    assert.equal(updated.mediaTitle, "Canonical TMDB Title");
    assert.equal(updated.mediaYear, "2013");
    assert.equal(updated.posterUrl, "https://image.tmdb.org/t/p/w500/canonical.jpg");

    db.close();
  });
});
