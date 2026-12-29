import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  addStremioAddonCore,
  listStremioAddonsCore,
  removeStremioAddonCore,
  toggleStremioAddonCore,
} from "@/services/stremio-addon.manager";
import { listStoredStremioAddons } from "@/services/stremio-addon.store";

describe("stremio-addon.manager", () => {
  it("blocks unauthenticated mutations without modifying SQLite", async () => {
    const db = new Database(":memory:");
    const unauth = async () => false;

    const addRes = await addStremioAddonCore(
      "https://addon.example.com/manifest.json",
      { isAuthenticated: unauth, db },
    );
    assert.ok("error" in addRes);
    assert.equal(listStoredStremioAddons({ db }).length, 0);

    const toggleRes = await toggleStremioAddonCore("id-1", false, {
      isAuthenticated: unauth,
      db,
    });
    assert.ok("error" in toggleRes);

    const removeRes = await removeStremioAddonCore("id-1", {
      isAuthenticated: unauth,
      db,
    });
    assert.ok("error" in removeRes);
  });

  it("validates public URL, verifies manifest, persists, lists, toggles, and removes addon when authenticated", async () => {
    const db = new Database(":memory:");
    const authed = async () => true;

    const ssrfRes = await addStremioAddonCore("http://127.0.0.1:7000/manifest.json", {
      isAuthenticated: authed,
      db,
    });
    assert.ok("error" in ssrfRes);

    const okRes = await addStremioAddonCore("https://latino.example.com/manifest.json", {
      isAuthenticated: authed,
      db,
      fetchManifest: async () => ({
        id: "org.latino.streams",
        name: "Latino Streams",
        description: "Direct HTTP streams",
        manifestUrl: "https://latino.example.com/manifest.json",
        baseUrl: "https://latino.example.com",
        types: ["movie", "series"],
      }),
    });

    assert.ok("addon" in okRes);
    assert.equal(okRes.addon.id, "org.latino.streams");

    const unauthList = await listStremioAddonsCore({
      isAuthenticated: async () => false,
      db,
      envUrls: "http://nuvio:7000/manifest.json",
    });
    assert.deepEqual(unauthList, [], "Unauthenticated list must not expose addons or env URLs");

    const listed = await listStremioAddonsCore({
      isAuthenticated: authed,
      db,
      envUrls: "http://nuvio:7000/manifest.json?secret=xyz",
    });
    assert.equal(listed.length, 2);
    const envItem = listed.find((a) => a.source === "env");
    assert.ok(envItem);
    assert.equal(envItem.manifestUrl, "", "Env addon manifestUrl must be redacted from client");
    assert.equal(envItem.baseUrl, "", "Env addon baseUrl must be redacted from client");

    const toggled = await toggleStremioAddonCore("org.latino.streams", false, {
      isAuthenticated: authed,
      db,
    });
    assert.ok("ok" in toggled && toggled.ok === true);
    assert.equal(listStoredStremioAddons({ db })[0]?.enabled, false);

    const removed = await removeStremioAddonCore("org.latino.streams", {
      isAuthenticated: authed,
      db,
    });
    assert.ok("ok" in removed && removed.ok === true);
    assert.equal(listStoredStremioAddons({ db }).length, 0);
  });
});
