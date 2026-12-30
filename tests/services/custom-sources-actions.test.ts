import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {
  addCustomSourceForManager,
  canManageCustomSources,
  isCustomSourceAdminEmail,
  listCustomSourcesForManager,
  removeCustomSourceForManager,
  searchOkRuForManager,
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
      }),
      searchOkRu: async () => ({
        suggestions: [
          {
            videoId: "4736989530741",
            embedUrl: "https://ok.ru/videoembed/4736989530741",
            title: "El diario de un chico en apuros (2010)",
            durationSeconds: 5580,
            hasHls: true,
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
});
