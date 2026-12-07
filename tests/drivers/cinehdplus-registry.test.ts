import { test } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";
import { getPlayerHref, inferProviderFromLink } from "../../utils/navigation.ts";

test("MovieContextFactory and DriverRegistry register cinehdplus wrapped in cache decorator", () => {
  const ctx = MovieContextFactory.driver("cinehdplus");
  assert.equal(ctx.id, "cinehdplus");
  assert.equal(ctx.name, "CineHDPlus");

  const driver = DriverRegistry.getDriver("cinehdplus");
  assert.equal(driver.id, "cinehdplus");
  assert.equal(driver.name, "CineHDPlus");
  assert.ok(
    DriverRegistry.getAvailableProviders().some(
      (p) => p.id === "cinehdplus" && p.name === "CineHDPlus",
    ),
  );
});

test("inferProviderFromLink recognizes cinehdplus -online slugs before Megadede 6-char suffix heuristic", () => {
  assert.equal(
    inferProviderFromLink("https://cinehdplus.stream/film/414906-ver-the-batman-online"),
    "cinehdplus",
  );
  assert.equal(
    inferProviderFromLink("/pelicula/414906-ver-the-batman-online"),
    "cinehdplus",
  );
  assert.equal(
    inferProviderFromLink("/serie/1622-ver-supernatural-online#s1-e1"),
    "cinehdplus",
  );
  assert.equal(
    inferProviderFromLink("/serie/1622-ver-supernatural-online/#s1-e1"),
    "cinehdplus",
  );
  assert.equal(
    inferProviderFromLink("/serie/1622-ver-supernatural-online/player#s1-e1"),
    "cinehdplus",
  );
  assert.equal(
    inferProviderFromLink("/pelicula/414906-ver-the-batman-online/player"),
    "cinehdplus",
  );
  // Preserve legacy Megadede links
  assert.equal(inferProviderFromLink("/pelicula/la-desaparicion-3F2cYW"), "megadede");
  assert.equal(inferProviderFromLink("/serie/drake-y-josh#s3-e7"), "megadede");
});

test("getPlayerHref maps CineHDPlus /film/, /pelicula/, and /serie/ links to canonical player routes", () => {
  assert.equal(
    getPlayerHref("/film/414906-ver-the-batman-online"),
    "/pelicula/414906-ver-the-batman-online/player",
  );
  assert.equal(
    getPlayerHref("/pelicula/414906-ver-the-batman-online"),
    "/pelicula/414906-ver-the-batman-online/player",
  );
  assert.equal(
    getPlayerHref("/serie/1622-ver-supernatural-online#s1-e1"),
    "/serie/1622-ver-supernatural-online/player",
  );
});
