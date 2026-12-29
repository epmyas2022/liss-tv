import assert from "node:assert/strict";
import { describe, it } from "node:test";
import Database from "better-sqlite3";
import {
  deleteStremioAddon,
  getEffectiveStremioAddons,
  listStoredStremioAddons,
  normalizeAddonUrls,
  setStremioAddonEnabled,
  upsertStremioAddon,
  validatePublicAddonUrl,
  validatePublicAddonUrlWithDns,
} from "@/services/stremio-addon.store";

describe("stremio-addon.store", () => {
  it("normalizes base URLs and manifest.json URLs consistently", () => {
    assert.deepEqual(normalizeAddonUrls("https://addon.example.com/es/manifest.json"), {
      manifestUrl: "https://addon.example.com/es/manifest.json",
      baseUrl: "https://addon.example.com/es",
    });
    assert.deepEqual(normalizeAddonUrls("https://addon.example.com/es/"), {
      manifestUrl: "https://addon.example.com/es/manifest.json",
      baseUrl: "https://addon.example.com/es",
    });
    assert.deepEqual(normalizeAddonUrls("https://addon.example.com"), {
      manifestUrl: "https://addon.example.com/manifest.json",
      baseUrl: "https://addon.example.com",
    });
  });

  it("blocks SSRF / non-HTTPS / private / loopback / credential URLs from UI", () => {
    const ok = validatePublicAddonUrl("https://addon.example.com/es/manifest.json");
    assert.equal(ok.ok, true);

    const blocked = [
      "http://addon.example.com/manifest.json",
      "https://localhost:7000/manifest.json",
      "https://127.0.0.1/manifest.json",
      "https://10.0.0.5/manifest.json",
      "https://172.16.0.5/manifest.json",
      "https://192.168.1.10/manifest.json",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/manifest.json",
      "https://[fe80::1]/manifest.json",
      "https://[::7f00:1]/manifest.json",
      "https://[64:ff9b::127.0.0.1]/manifest.json",
      "https://[2002:7f00:1::]/manifest.json",
      "https://localhost./manifest.json",
      "https://service.local./manifest.json",
      "https://service.local/manifest.json",
      "https://addon.internal/manifest.json",
      "https://user:pass@addon.example.com/manifest.json",
      "ftp://addon.example.com/manifest.json",
      "not-a-url",
    ];
    for (const candidate of blocked) {
      const res = validatePublicAddonUrl(candidate);
      assert.equal(res.ok, false, `Expected SSRF/validation block for ${candidate}`);
    }
  });

  it("blocks domains whose DNS resolves to private/loopback/metadata IPs via validatePublicAddonUrlWithDns", async () => {
    const blockedDns = await validatePublicAddonUrlWithDns(
      "https://127.0.0.1.nip.io/manifest.json",
      {
        lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
      },
    );
    assert.equal(blockedDns.ok, false);

    const blockedMeta = await validatePublicAddonUrlWithDns(
      "https://evil.example.com/manifest.json",
      {
        lookupFn: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ],
      },
    );
    assert.equal(blockedMeta.ok, false);

    const okPublic = await validatePublicAddonUrlWithDns(
      "https://addon.example.com/manifest.json",
      {
        lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      },
    );
    assert.equal(okPublic.ok, true);
  });

  it("supports SQLite CRUD and merges enabled DB addons with STREMIO_ADDON_URLS deduplicating by baseUrl", () => {
    const db = new Database(":memory:");
    upsertStremioAddon(
      {
        id: "org.example.latino",
        name: "Latino Streams",
        description: "Direct HTTP streams",
        manifestUrl: "https://latino.example.com/manifest.json",
        baseUrl: "https://latino.example.com",
        types: ["movie", "series"],
        enabled: true,
      },
      { db },
    );
    upsertStremioAddon(
      {
        id: "org.example.disabled",
        name: "Disabled Addon",
        description: "",
        manifestUrl: "https://disabled.example.com/manifest.json",
        baseUrl: "https://disabled.example.com",
        types: ["movie"],
        enabled: false,
      },
      { db },
    );

    const allStored = listStoredStremioAddons({ db });
    assert.equal(allStored.length, 2);

    const effective = getEffectiveStremioAddons({
      db,
      envUrls: "http://nuvio:7000/manifest.json, https://latino.example.com/manifest.json",
    });
    assert.equal(effective.length, 2);
    assert.ok(effective.some((a) => a.baseUrl === "https://latino.example.com" && a.source === "db"));
    assert.ok(effective.some((a) => a.baseUrl === "http://nuvio:7000" && a.source === "env"));
    assert.ok(!effective.some((a) => a.id === "org.example.disabled"));

    assert.equal(setStremioAddonEnabled("org.example.latino", false, { db }), true);
    assert.equal(
      getEffectiveStremioAddons({ db, envUrls: "" }).length,
      0,
    );

    assert.equal(deleteStremioAddon("org.example.latino", { db }), true);
    assert.equal(listStoredStremioAddons({ db }).length, 1);
  });
});
