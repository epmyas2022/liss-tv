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

test("MovieContextFactory and DriverRegistry register lamovie wrapped in cache decorator", () => {
  const ctx = MovieContextFactory.driver("lamovie");
  assert.equal(ctx.id, "lamovie");
  assert.equal(ctx.name, "LaMovie");

  const driver = DriverRegistry.getDriver("lamovie");
  assert.equal(driver.id, "lamovie");
  assert.equal(driver.name, "LaMovie");
  assert.ok(DriverRegistry.getAvailableProviders().some((p) => p.id === "lamovie"));
});

test("inferProviderFromLink recognizes lamovie URLs and context without breaking legacy megadede links", () => {
  assert.equal(
    inferProviderFromLink("https://lamovie.org/peliculas/la-caida-de-la-ballena-2026/"),
    "lamovie",
  );
  assert.equal(
    inferProviderFromLink("/serie/friends-1994#s1-e1", { provider: "lamovie" }),
    "lamovie",
  );
  assert.equal(inferProviderFromLink("/serie/drake-y-josh#s3-e7"), "megadede");
});

test("v1 getDetailPayload and getStreamPayload respect explicit lamovie cookie on #sN-eM episode links", async () => {
  const providers = [
    { id: "megadede", name: "Megadede" },
    { id: "lamovie", name: "LaMovie" },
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
      return { title: "Friends", provider: id };
    },
    async getUrl() {
      streamCalledProvider = id;
      return { url: "/api/video/m3u8?url=https%3A%2F%2Fp7.vimeos.zip%2Fm.m3u8" };
    },
  });

  const detail = await getDetailPayload(
    { link: "/serie/friends-1994#s1-e1", cookieProvider: "lamovie" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      findProviderByLink: () => undefined,
    },
  );
  assert.equal(detailCalledProvider, "lamovie");
  assert.equal(detail.provider, "lamovie");

  const stream = await getStreamPayload(
    { link: "/serie/friends-1994#s1-e1", cookieProvider: "lamovie" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      getStored: (provider) =>
        provider === "lamovie"
          ? {
              link: "/serie/friends-1994#s1-e1",
              updatedAt: new Date().toISOString(),
              provider: "lamovie",
              context: { provider: "lamovie", showPostId: 104438, postType: "tvshows" },
            }
          : undefined,
      getAnyStored: () => undefined,
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(streamCalledProvider, "lamovie");
  assert.ok(stream.url);

  // Cold cache + stale Megadede cache entry: explicit lamovie cookie must still win over #sN-eM heuristic & alien cache
  streamCalledProvider = "";
  const coldStream = await getStreamPayload(
    { link: "/serie/friends-1994#s1-e1", cookieProvider: "lamovie" },
    {
      getAvailableProviders: () => providers,
      resolveDriver: (id = "megadede") => makeDriver(id),
      getStored: () => undefined,
      getAnyStored: () => ({
        link: "/serie/friends-1994#s1-e1",
        updatedAt: new Date().toISOString(),
        provider: "megadede",
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(streamCalledProvider, "lamovie");
  assert.ok(coldStream.url);
});
