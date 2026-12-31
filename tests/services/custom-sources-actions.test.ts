import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  addCustomSourceForManager,
  canManageCustomSources,
  dismissPendingReviewForManager,
  getCustomSourceEpisodeCountsForManager,
  getTmdbTargetForCustomSourcesManager,
  isCustomSourceAdminEmail,
  listAllCustomSourcesForManager,
  listCustomSourcesForManager,
  listPendingReviewsForManager,
  previewCustomSourceForManager,
  removeCustomSourceForManager,
  reportPlaybackFailureForUser,
  searchOkRuForManager,
  searchTmdbForCustomSourcesManager,
} from "@/services/custom-source.manager";
import {
  listPendingReviews,
  recordPendingReview,
} from "@/services/pending-review.store";

describe("custom-source.manager", () => {
  it("evaluates CUSTOM_SOURCES_ADMIN_EMAILS case-insensitively and allows any authenticated user when unset", () => {
    assert.equal(isCustomSourceAdminEmail("anyone@liss.tv", ""), true);
    assert.equal(isCustomSourceAdminEmail("anyone@liss.tv", undefined), true);
    assert.equal(isCustomSourceAdminEmail(undefined, ""), true);

    assert.equal(
      isCustomSourceAdminEmail("ADMIN@liss.tv", "admin@liss.tv, owner@liss.tv"),
      true,
    );
    assert.equal(
      isCustomSourceAdminEmail("user@liss.tv", "admin@liss.tv, owner@liss.tv"),
      false,
    );
    assert.equal(
      isCustomSourceAdminEmail(undefined, "admin@liss.tv"),
      false,
    );
  });

  it("rejects unauthenticated requests across canManage, add, remove, list, and search", async () => {
    const db = new Database(":memory:");
    const deps = {
      db,
      verifySession: async () => ({ valid: false }),
      adminEmailsEnv: "",
    };

    const canManageNull = await canManageCustomSources(null, deps);
    assert.equal(canManageNull.allowed, false);

    const canManageBad = await canManageCustomSources("bad-token", deps);
    assert.equal(canManageBad.allowed, false);

    const addRes = await addCustomSourceForManager(
      null,
      {
        mediaType: "movie",
        tmdbId: 33217,
        rawInput: "https://ok.ru/video/4736989530741",
        language: "Latino",
      },
      deps,
    );
    assert.ok("error" in addRes);

    const removeRes = await removeCustomSourceForManager("bad-token", "id-1", deps);
    assert.ok("error" in removeRes);

    const searchRes = await searchOkRuForManager(
      "bad-token",
      { title: "El diario de un chico en apuros", mediaType: "movie" },
      deps,
    );
    assert.ok("error" in searchRes);

    db.close();
  });

  it("blocks non-admin authenticated users when CUSTOM_SOURCES_ADMIN_EMAILS is configured and allows matching admin email", async () => {
    const db = new Database(":memory:");
    const nonAdminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "user@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
    };

    const nonAdminAccess = await canManageCustomSources("valid-user-token", nonAdminDeps);
    assert.equal(nonAdminAccess.allowed, false);

    const blockedAdd = await addCustomSourceForManager(
      "valid-user-token",
      {
        mediaType: "movie",
        tmdbId: 33217,
        rawInput: "https://ok.ru/video/4736989530741",
        language: "Latino",
      },
      nonAdminDeps,
    );
    assert.ok("error" in blockedAdd);

    const blockedSearch = await searchOkRuForManager(
      "valid-user-token",
      { title: "Dexter", mediaType: "serie", season: 8, episode: 8 },
      nonAdminDeps,
    );
    assert.ok("error" in blockedSearch);

    const adminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "ADMIN@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
      validateAndProbe: async () => ({
        normalizedUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        mediaType: "hls" as const,
        videoTitle: "El diario de un chico en apuros (2010)",
        durationSeconds: 5580,
        maxQualityHeight: 1080,
        availableQualities: ["480p", "720p", "1080p"],
      }),
      searchOkRu: async () => ({
        suggestions: [
          {
            videoId: "4736989530741",
            embedUrl: "https://ok.ru/videoembed/4736989530741",
            title: "El diario de un chico en apuros (2010)",
            durationSeconds: 5580,
            hasHls: true,
            maxQualityHeight: 1080,
            availableQualities: ["480p", "720p", "1080p"],
          },
        ],
      }),
    };

    const adminAccess = await canManageCustomSources("valid-admin-token", adminDeps);
    assert.equal(adminAccess.allowed, true);
    assert.equal(adminAccess.email, "ADMIN@liss.tv");

    // Full add -> list -> remove round-trip
    const added = await addCustomSourceForManager(
      "valid-admin-token",
      {
        mediaType: "movie",
        tmdbId: 33217,
        rawInput: "https://ok.ru/video/4736989530741?fromTime=41",
        language: "Latino",
      },
      adminDeps,
    );
    assert.ok("source" in added);
    assert.equal(added.source.sourceUrl, "https://ok.ru/videoembed/4736989530741");
    assert.equal(added.source.label, "OK.ru · Latino");
    assert.equal(added.source.createdBy, "ADMIN@liss.tv");

    const listed = await listCustomSourcesForManager(
      "valid-admin-token",
      { mediaType: "movie", tmdbId: 33217 },
      adminDeps,
    );
    assert.ok("sources" in listed);
    assert.equal(listed.sources.length, 1);
    assert.equal(listed.sources[0].id, added.source.id);

    const searched = await searchOkRuForManager(
      "valid-admin-token",
      { title: "El diario de un chico en apuros", year: "2010", mediaType: "movie" },
      adminDeps,
    );
    assert.ok("suggestions" in searched);
    assert.equal(searched.suggestions.length, 1);

    const removed = await removeCustomSourceForManager(
      "valid-admin-token",
      added.source.id,
      adminDeps,
    );
    assert.ok("deleted" in removed);
    assert.equal(removed.deleted, true);

    const listedAfter = await listCustomSourcesForManager(
      "valid-admin-token",
      { mediaType: "movie", tmdbId: 33217 },
      adminDeps,
    );
    assert.ok("sources" in listedAfter);
    assert.equal(listedAfter.sources.length, 0);

    db.close();
  });

  it("validates series season/episode coordinates before probing", async () => {
    const db = new Database(":memory:");
    const res = await addCustomSourceForManager(
      "valid-token",
      {
        mediaType: "serie",
        tmdbId: 1405,
        rawInput: "https://ok.ru/video/4736989530741",
        language: "Latino",
      },
      {
        db,
        verifySession: async () => ({ valid: true, email: "admin@liss.tv" }),
        adminEmailsEnv: "",
      },
    );
    assert.ok("error" in res);
    db.close();
  });

  it("gates preview, listAll, episodeCounts, searchTmdb, and getTmdbTarget and merges episode counts cleanly", async () => {
    const db = new Database(":memory:");

    const nonAdminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "viewer@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
    };

    assert.ok("error" in (await previewCustomSourceForManager("tok", "https://ok.ru/video/1", nonAdminDeps)));
    assert.ok("error" in (await listAllCustomSourcesForManager("tok", {}, nonAdminDeps)));
    assert.ok("error" in (await getCustomSourceEpisodeCountsForManager("tok", 1405, nonAdminDeps)));
    assert.ok("error" in (await searchTmdbForCustomSourcesManager("tok", "Dexter", nonAdminDeps)));
    assert.ok("error" in (await getTmdbTargetForCustomSourcesManager("tok", "serie", 1405, nonAdminDeps)));

    const adminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "admin@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
      validateAndProbe: async () => ({
        normalizedUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        mediaType: "hls" as const,
        videoTitle: "Dexter 8x08 Latino",
        durationSeconds: 3120,
        maxQualityHeight: 720,
        availableQualities: ["480p", "720p"],
      }),
      previewSource: async () => ({
        normalizedUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        mediaType: "hls" as const,
        videoTitle: "Dexter 8x08 Latino",
        durationSeconds: 3120,
        maxQualityHeight: 720,
        availableQualities: ["480p", "720p"],
        streamUrl: "/api/video/m3u8?url=https%3A%2F%2Fvd1.okcdn.ru%2Fvideo.m3u8&referer=https%3A%2F%2Fok.ru%2F",
        referer: "https://ok.ru/",
        okRuEmbedUrl: "https://ok.ru/videoembed/4736989530741",
      }),
      searchTmdbCatalog: async () => ({
        movies: [
          {
            id: "1405",
            title: "Dexter",
            link: "serie/tmdb--1405",
            image: "https://image.tmdb.org/t/p/w500/dexter.jpg",
            rating: "8.2",
            year: "2006",
            type: "serie" as const,
          },
        ],
        lastPageNumber: 1,
      }),
      fetchTmdbDetail: async () => ({
        title: "Dexter",
        year: "2006",
        image: "https://image.tmdb.org/t/p/w500/dexter.jpg",
        duration: "52 min",
        type: "serie" as const,
        episodes: [
          {
            season: "Temporada 8",
            episodes: [
              {
                link: "serie/tmdb--1405#s8-e8",
                title: "¿Cuándo llegamos?",
                image: "",
                numberEpisode: "8x08",
                caption: "",
                context: { season: 8, episode: 8 },
              },
              {
                link: "serie/tmdb--1405#s8-e9",
                title: "Haz tu propia música",
                image: "",
                numberEpisode: "8x09",
                caption: "",
                context: { season: 8, episode: 9 },
              },
            ],
          },
        ],
      }),
    };

    // Preview does not mutate SQLite
    const prev = await previewCustomSourceForManager(
      "admin-tok",
      "https://ok.ru/video/4736989530741",
      adminDeps,
    );
    assert.ok("preview" in prev);
    assert.equal(prev.preview.maxQualityHeight, 720);
    assert.equal(prev.preview.okRuEmbedUrl, "https://ok.ru/videoembed/4736989530741");

    const beforeAdd = await listAllCustomSourcesForManager("admin-tok", {}, adminDeps);
    assert.ok("sources" in beforeAdd);
    assert.equal(beforeAdd.sources.length, 0);

    // Save with media metadata snapshot
    const saved = await addCustomSourceForManager(
      "admin-tok",
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        rawInput: "https://ok.ru/video/4736989530741",
        language: "Latino",
        mediaTitle: "Dexter",
        mediaYear: "2006",
        posterUrl: "https://image.tmdb.org/t/p/w500/dexter.jpg",
      },
      adminDeps,
    );
    assert.ok("source" in saved);
    assert.equal(saved.source.maxQualityHeight, 720);
    assert.equal(saved.source.mediaTitle, "Dexter");

    // Global library filter
    const listedAll = await listAllCustomSourcesForManager(
      "admin-tok",
      { search: "dexter", minQualityHeight: 720 },
      adminDeps,
    );
    assert.ok("sources" in listedAll);
    assert.equal(listedAll.sources.length, 1);

    // TMDB search & target detail merged with saved episode counts
    const tmdbSearch = await searchTmdbForCustomSourcesManager("admin-tok", "Dexter", adminDeps);
    assert.ok("items" in tmdbSearch);
    assert.equal(tmdbSearch.items.length, 1);
    assert.equal(tmdbSearch.items[0].tmdbId, 1405);

    const tmdbTarget = await getTmdbTargetForCustomSourcesManager(
      "admin-tok",
      "serie",
      1405,
      adminDeps,
    );
    assert.ok("target" in tmdbTarget);
    assert.equal(tmdbTarget.target.runtimeMinutes, 52);
    assert.equal(tmdbTarget.target.seasons[0].episodes[0].savedCount, 1);
    assert.equal(tmdbTarget.target.seasons[0].episodes[1].savedCount, 0);
    assert.deepEqual(tmdbTarget.target.episodeCounts, { "8:8": 1 });

    // Non-string runtime guard
    const badRuntime = await previewCustomSourceForManager(
      "admin-tok",
      null as unknown as string,
      adminDeps,
    );
    assert.ok("error" in badRuntime);

    db.close();
  });

  it("auto-resolves pending review on save, gates admin pending actions, and reports non-addon playback errors for authenticated users", async () => {
    const db = new Database(":memory:");

    const ep8Pending = recordPendingReview(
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
    const ep9Pending = recordPendingReview(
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
    assert.ok(ep8Pending && ep9Pending);

    const nonAdminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "viewer@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
    };
    const unauthDeps = {
      db,
      verifySession: async () => ({ valid: false }),
      adminEmailsEnv: "admin@liss.tv",
    };
    const adminDeps = {
      db,
      verifySession: async () => ({ valid: true, email: "admin@liss.tv" }),
      adminEmailsEnv: "admin@liss.tv",
      validateAndProbe: async () => ({
        normalizedUrl: "https://ok.ru/videoembed/4736989530741",
        hostName: "OK.ru",
        mediaType: "hls" as const,
        videoTitle: "Dexter 8x08",
        durationSeconds: 3000,
        maxQualityHeight: 720,
        availableQualities: ["720p"],
      }),
    };

    // Unauth & non-admin denied admin pending actions
    assert.ok("error" in (await listPendingReviewsForManager(null, {}, unauthDeps)));
    assert.ok("error" in (await listPendingReviewsForManager("tok", {}, nonAdminDeps)));
    assert.ok("error" in (await dismissPendingReviewForManager("tok", ep8Pending.id, nonAdminDeps)));

    // Admin sees both pending episodes
    const listedBefore = await listPendingReviewsForManager("admin-tok", {}, adminDeps);
    assert.ok("items" in listedBefore);
    assert.equal(listedBefore.items.length, 2);

    // Saving a custom source for 8x08 auto-resolves 8x08 only (leaves 8x09 pending)
    const saved = await addCustomSourceForManager(
      "admin-tok",
      {
        mediaType: "serie",
        tmdbId: 1405,
        season: 8,
        episode: 8,
        rawInput: "https://ok.ru/video/4736989530741",
        language: "Latino",
      },
      adminDeps,
    );
    assert.ok("source" in saved);

    const listedAfterSave = await listPendingReviewsForManager("admin-tok", {}, adminDeps);
    assert.ok("items" in listedAfterSave);
    assert.equal(listedAfterSave.items.length, 1);
    assert.equal(listedAfterSave.items[0].episode, 9);

    // Admin can dismiss 8x09
    const dismissed = await dismissPendingReviewForManager(
      "admin-tok",
      ep9Pending.id,
      adminDeps,
    );
    assert.deepEqual(dismissed, { dismissed: true });
    assert.equal(listPendingReviews({}, { db }).length, 0);

    // Runtime playback failure reporting:
    // 1) Unauthenticated rejected
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        null,
        {
          mediaType: "movie",
          tmdbId: 999,
          mediaTitle: "Swindle",
          errorMessage: "HLS fatal error",
        },
        unauthDeps,
      ),
      { recorded: false },
    );

    // 2) Stremio addon errors ignored even for authenticated users
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        "viewer-tok",
        {
          mediaType: "movie",
          tmdbId: 999,
          mediaTitle: "Swindle",
          errorMessage: "502 from addon",
          provider: "stremio:env-notorrent:1",
        },
        nonAdminDeps,
      ),
      { recorded: false },
    );

    // 3) Series missing season/episode rejected
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        "viewer-tok",
        {
          mediaType: "serie",
          tmdbId: 1405,
          mediaTitle: "Dexter",
          errorMessage: "HLS fatal error",
        },
        nonAdminDeps,
      ),
      { recorded: false },
    );

    // 4) Authenticated non-admin viewer can report non-addon fatal playback failure
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        "viewer-tok",
        {
          mediaType: "movie",
          tmdbId: 999,
          mediaTitle: "Swindle",
          mediaYear: "2013",
          posterUrl: "https://image.tmdb.org/t/p/w500/swindle.jpg",
          errorMessage: "Error fatal en segmento HLS",
          provider: "poseidonhd",
        },
        nonAdminDeps,
      ),
      { recorded: true },
    );

    const pendingAfterReport = listPendingReviews({}, { db });
    assert.equal(pendingAfterReport.length, 1);
    assert.equal(pendingAfterReport[0].tmdbId, 999);
    assert.equal(pendingAfterReport[0].reason, "playback_error");
    assert.equal(pendingAfterReport[0].mediaTitle, "Swindle");

    // 5) Bounds oversized fields and rejects unsafe posterUrl schemes from non-admin viewers
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        "viewer-tok",
        {
          mediaType: "movie",
          tmdbId: 1001,
          mediaTitle: "T".repeat(300),
          mediaYear: "2026-extra-long-year-string",
          posterUrl: "http://evil.example/tracker.png",
          errorMessage: "E".repeat(500),
          provider: "p".repeat(150),
        },
        nonAdminDeps,
      ),
      { recorded: true },
    );
    assert.deepEqual(
      await reportPlaybackFailureForUser(
        "viewer-tok",
        {
          mediaType: "movie",
          tmdbId: 1002,
          mediaTitle: "Safe Local Poster",
          posterUrl: "data:image/svg+xml,<svg/>",
          errorMessage: "broken",
        },
        nonAdminDeps,
      ),
      { recorded: true },
    );

    const bounded = listPendingReviews({}, { db }).find((r) => r.tmdbId === 1001);
    assert.ok(bounded);
    assert.equal(bounded.mediaTitle.length, 200);
    assert.equal(bounded.mediaYear.length, 16);
    assert.equal(bounded.posterUrl, "");
    assert.ok(bounded.lastError.length <= 325);
    assert.ok(bounded.lastError.includes("E".repeat(240)));

    const dataScheme = listPendingReviews({}, { db }).find((r) => r.tmdbId === 1002);
    assert.ok(dataScheme);
    assert.equal(dataScheme.posterUrl, "");

    db.close();
  });
});
