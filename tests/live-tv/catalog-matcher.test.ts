import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateLatinoFilter } from "@/lib/live-tv/catalog/language-filter";
import { matchCatalogChannel, normalizeChannelName } from "@/lib/live-tv/catalog/matcher";
import type { LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import type { RawM3uEntry } from "@/lib/live-tv/types";

const makeEntry = (overrides: Partial<RawM3uEntry>): RawM3uEntry => ({
  name: "Test",
  url: "https://example.com/live.m3u8",
  group: "General",
  headers: {},
  rawExtinfAttributes: {},
  rawVlcOpts: [],
  ...overrides,
});

const sampleCatalog: LiveCatalogConfig = {
  version: 1,
  sources: { curatedUrls: [], githubQueries: [] },
  globalExcludePatterns: [
    "españa",
    "spain",
    "movistar",
    "brasil",
    "macedonia",
    "australia",
    "germany",
    "bundesliga",
  ],
  channels: [
    { id: "canal-2-sv", name: "Canal 2", group: "El Salvador", aliases: ["canal 2", "tcs canal 2"] },
    {
      id: "canal-21-sv",
      name: "Canal 21",
      group: "El Salvador",
      aliases: ["canal 21", "megavision canal 21"],
    },
    { id: "espn", name: "ESPN", group: "Deportes", aliases: ["espn", "espn latino", "espn sur", "espn norte"] },
    { id: "espn-2", name: "ESPN 2", group: "Deportes", aliases: ["espn 2", "espn2"] },
    { id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino", "hbo este"] },
    { id: "hbo-2", name: "HBO 2", group: "Cine y Series", aliases: ["hbo 2", "hbo2"] },
    {
      id: "sky-sports",
      name: "Sky Sports",
      group: "Deportes",
      aliases: ["sky sports", "sky sport laliga"],
      allowSpain: false,
    },
  ],
};

describe("catalog language filter & matcher", () => {
  it("normalizes quality tags, brackets, emojis, accents, and leading channel numbers", () => {
    assert.equal(
      normalizeChannelName("228 | HBO Latino (1080p) FHD [Not 24/7] 🎬"),
      "hbo latino",
    );
    assert.equal(normalizeChannelName("ESPN 2 HD (720p)"), "espn 2");
    assert.equal(normalizeChannelName("┃ES┃ M+ LA LIGA 1 HD"), "m+ la liga 1");
  });

  it("prevents numeric collisions between ESPN vs ESPN 2, HBO vs HBO 2, and Canal 2 vs Canal 21", () => {
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "ESPN 2 HD (1080p)" }), sampleCatalog)?.channel.id,
      "espn-2",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "ESPN Latino HD" }), sampleCatalog)?.channel.id,
      "espn",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "HBO 2 (720p)" }), sampleCatalog)?.channel.id,
      "hbo-2",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "Canal 21 El Salvador" }), sampleCatalog)?.channel.id,
      "canal-21-sv",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "Canal 2 TCS" }), sampleCatalog)?.channel.id,
      "canal-2-sv",
    );
  });

  it("rejects Spain (.es / España) and non-Spanish feeds while boosting Latino/El Salvador feeds", () => {
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({ name: "HBO España HD", tvgId: "HBO.es@HD" }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({ name: "Sky Folk TV", tvgId: "SkyFolkTV.mk@SD" }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({ name: "Sky Sport Bundesliga 1", group: "DE Sports" }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    const latam = evaluateLatinoFilter(
      makeEntry({ name: "HBO Latino HD", tvgId: "HBO.mx@HD", group: "Cine Latino" }),
      sampleCatalog.globalExcludePatterns,
    );
    const neutral = evaluateLatinoFilter(
      makeEntry({ name: "HBO HD", group: "Cine" }),
      sampleCatalog.globalExcludePatterns,
    );
    assert.equal(latam.allowed, true);
    assert.equal(neutral.allowed, true);
    assert.ok(latam.affinityScore > neutral.affinityScore);
  });

  it("returns null for uncatalogued channels", () => {
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "Random Local TV Ecuador" }), sampleCatalog),
      null,
    );
  });

  it("enforces requireCountry='sv' so foreign Canal 2/4/6 never match El Salvador channels", () => {
    const svCatalog: LiveCatalogConfig = {
      ...sampleCatalog,
      channels: [
        {
          id: "canal-2-sv",
          name: "Canal 2 El Salvador",
          group: "El Salvador",
          aliases: ["canal 2", "canal 2 el salvador", "tcs canal 2"],
          requireCountry: "sv",
        },
      ],
    };
    assert.equal(
      matchCatalogChannel(
        makeEntry({ name: "Canal 2", tvgId: "Canal2Gualeguay.ar@SD", group: "Argentina" }),
        svCatalog,
      ),
      null,
    );
    assert.equal(
      matchCatalogChannel(
        makeEntry({ name: "Canal 2 El Salvador", tvgId: "Canal2Gualeguay.ar@SD", group: "El Salvador" }),
        svCatalog,
      ),
      null,
    );
    assert.equal(
      matchCatalogChannel(
        makeEntry({ name: "Canal 2", tvgId: "Canal2.sv@HD", group: "El Salvador" }),
        svCatalog,
      )?.channel.id,
      "canal-2-sv",
    );
  });

  it("allows France 24 Español / DW Español and does not false-positive on Spanish preposition 'de'", () => {
    const newsCatalog: LiveCatalogConfig = {
      ...sampleCatalog,
      globalExcludePatterns: [...sampleCatalog.globalExcludePatterns, "france", "uk"],
      channels: [
        {
          id: "france-24-espanol",
          name: "France 24 Español",
          group: "Noticias",
          aliases: ["france 24 espanol", "france 24 en espanol"],
          allowForeignTld: true,
        },
        {
          id: "de-pelicula",
          name: "De Película",
          group: "Cine y Series",
          aliases: ["de pelicula"],
        },
        {
          id: "sky-sports",
          name: "Sky Sports",
          group: "Deportes",
          aliases: ["sky sports"],
        },
      ],
    };

    assert.equal(
      matchCatalogChannel(
        makeEntry({ name: "France 24 Español", tvgId: "France24Spanish.fr@HD" }),
        newsCatalog,
      )?.channel.id,
      "france-24-espanol",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "De-Película HD", group: "Cine" }), newsCatalog)
        ?.channel.id,
      "de-pelicula",
    );
    assert.equal(
      matchCatalogChannel(makeEntry({ name: "Sky Sports UK HD", group: "Sports" }), newsCatalog),
      null,
    );
  });

  it("rejects US-English / Czech / Xumo-EN / Cricket feeds while keeping US-origin LatAm/Panregional feeds", () => {
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({
          name: "Syfy",
          tvgId: "Syfy.HD.us2",
          url: "http://23.237.104.106:8080/USA_SYFY/index.m3u8",
        }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({ name: "AXN", tvgId: "AXNWhite.us@CzechRepublic" }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({
          name: "Space",
          url: "https://x.example/playlist.m3u8?ads._fw_content_language=en&ads.appName=xumo",
        }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      false,
    );
    assert.equal(
      evaluateLatinoFilter(
        makeEntry({ name: "HBO", tvgId: "HBOLatinAmerica.us@HD" }),
        sampleCatalog.globalExcludePatterns,
      ).allowed,
      true,
    );
  });
});
