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

test("MovieContextFactory and DriverRegistry register pelis182 wrapped in cache decorator", () => {
  const ctx = MovieContextFactory.driver("pelis182");
  assert.equal(ctx.id, "pelis182");
  assert.equal(ctx.name, "Pelis182");

  const driver = DriverRegistry.getDriver("pelis182");
  assert.equal(driver.id, "pelis182");
  assert.equal(driver.name, "Pelis182");
  assert.ok(
    DriverRegistry.getAvailableProviders().some(
      (p) => p.id === "pelis182" && p.name === "Pelis182",
    ),
  );
});

test("inferProviderFromLink recognizes pelis182 URLs and context while preserving Megadede links", () => {
  assert.equal(inferProviderFromLink("https://pelis182.net/clayface/"), "pelis182");
  assert.equal(
    inferProviderFromLink("/pelicula/the-batman", { provider: "pelis182" }),
    "pelis182",
  );
  assert.equal(inferProviderFromLink("/pelicula/la-desaparicion-3F2cYW"), "megadede");
  assert.equal(inferProviderFromLink("/serie/drake-y-josh#s3-e7"), "megadede");
});

test("v1 getDetailPayload and getStreamPayload respect explicit pelis182 cookie over Megadede legacy suffix regex", async () => {
  const providers = [
    { id: "megadede", name: "Megadede" },
    { id: "pelis182", name: "Pelis182" },
  ];

  let detailProvider = "";
  let streamProvider = "";
  const makeDriver = (id: string): MovieDriver => ({
    id,
    name: id,
    async getAll() {
      return undefined;
    },
    async getDetail() {
      detailProvider = id;
      return { title: "The Batman", provider: id };
    },
    async getUrl() {
      streamProvider = id;
      return { url: "/api/video/m3u8?url=https%3A%2F%2Fspark.9bg.net%2Fvideo.m3u8" };
    },
  });

  const detail = await getDetailPayload(
    { link: "/pelicula/the-batman", cookieProvider: "pelis182" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      findProviderByLink: () => undefined,
    },
  );
  assert.equal(detailProvider, "pelis182");
  assert.equal(detail.provider, "pelis182");

  const stream = await getStreamPayload(
    { link: "/serie/nocturno-temporada-1#s1-e1", cookieProvider: "pelis182" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      getStored: (provider) =>
        provider === "pelis182"
          ? {
              link: "/serie/nocturno-temporada-1#s1-e1",
              updatedAt: new Date().toISOString(),
              provider: "pelis182",
            }
          : undefined,
      getAnyStored: () => ({
        link: "/serie/nocturno-temporada-1#s1-e1",
        updatedAt: new Date().toISOString(),
        provider: "megadede",
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(streamProvider, "pelis182");
  assert.ok(stream.url);
});
