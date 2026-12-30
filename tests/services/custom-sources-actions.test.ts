import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  addCustomSourceForManager,
  canManageCustomSources,
  getCustomSourceEpisodeCountsForManager,
  getTmdbTargetForCustomSourcesManager,
  isCustomSourceAdminEmail,
  listAllCustomSourcesForManager,
  listCustomSourcesForManager,
  previewCustomSourceForManager,
  removeCustomSourceForManager,
  searchOkRuForManager,
  searchTmdbForCustomSourcesManager,
} from "@/services/custom-source.manager";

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
});
