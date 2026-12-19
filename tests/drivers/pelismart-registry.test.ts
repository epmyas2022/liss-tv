import { test } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";
import { inferProviderFromLink } from "../../utils/navigation.ts";
import {
  getDetailPayload,
  getStreamPayload,
} from "../../services/v1-catalog.service.ts";
import type { MovieDriver } from "../../types/movie.ts";

test("DriverRegistry excludes removed megadede and pelismart providers and falls back to poseidonhd", () => {
  const ctx = MovieContextFactory.driver("pelismart");
  assert.equal(ctx.id, "pelismart");
  assert.equal(ctx.name, "Pelismart");

  const available = DriverRegistry.getAvailableProviders();
  assert.equal(available.some((p) => p.id === "pelismart"), false);
  assert.equal(available.some((p) => p.id === "megadede"), false);

  assert.equal(DriverRegistry.getDriver("pelismart").id, "poseidonhd");
  assert.equal(DriverRegistry.getDriver("megadede").id, "poseidonhd");
});

test("inferProviderFromLink recognizes pelismart URLs and context without breaking legacy megadede links", () => {
  assert.equal(
    inferProviderFromLink("https://pelismart.mov/pelicula/bob-esponja-2Pbe1U"),
    "pelismart",
  );
  assert.equal(
    inferProviderFromLink("https://pelismart.mov/vidurl/tt6718170/"),
    "pelismart",
  );
  assert.equal(
    inferProviderFromLink("/pelicula/bob-esponja-2Pbe1U", { provider: "pelismart" }),
    "pelismart",
  );
  assert.equal(inferProviderFromLink("/pelicula/la-desaparicion-3F2cYW"), "megadede");
  assert.equal(inferProviderFromLink("/serie/drake-y-josh#s3-e7"), "megadede");
});

test("v1 getDetailPayload and getStreamPayload respect explicit pelismart cookie over Megadede legacy suffix regex", async () => {
  const providers = [
    { id: "megadede", name: "Megadede" },
    { id: "pelismart", name: "Pelismart" },
  ];

  let detailCalledProvider = "";
  let streamCalledProvider = "";
  const makeDriver = (id: string): MovieDriver => ({
    id,
    name: id,
    async getAll() {
      return undefined;
    },
    async getDetail() {
      detailCalledProvider = id;
      return { title: "Bob Esponja", provider: id };
    },
    async getUrl() {
      streamCalledProvider = id;
      return { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Fm.m3u8" };
    },
  });

  const detail = await getDetailPayload(
    { link: "/pelicula/bob-esponja-2Pbe1U", cookieProvider: "pelismart" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      findProviderByLink: () => undefined,
    },
  );
  assert.equal(detailCalledProvider, "pelismart");
  assert.equal(detail.provider, "pelismart");

  const stream = await getStreamPayload(
    { link: "/serie/rick-and-morty#s1-e1", cookieProvider: "pelismart" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      getStored: (provider) =>
        provider === "pelismart"
          ? {
              link: "/serie/rick-and-morty#s1-e1",
              updatedAt: new Date().toISOString(),
              provider: "pelismart",
            }
          : undefined,
      getAnyStored: () => ({
        link: "/serie/rick-and-morty#s1-e1",
        updatedAt: new Date().toISOString(),
        provider: "megadede",
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(streamCalledProvider, "pelismart");
  assert.ok(stream.url);
});
