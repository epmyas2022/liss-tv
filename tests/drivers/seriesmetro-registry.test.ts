import test from "node:test";
import assert from "node:assert";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";

test("MovieContextFactory creates valid seriesmetro MovieContext", () => {
  const context = MovieContextFactory.driver("seriesmetro");
  assert.strictEqual(context.id, "seriesmetro");
  assert.strictEqual(context.name, "SeriesMetro");
  assert(typeof context.getAll === "function");
  assert(typeof context.getDetail === "function");
  assert(typeof context.getUrl === "function");
});

test("DriverRegistry excludes removed seriesmetro driver and falls back to default provider", () => {
  const driver = DriverRegistry.getDriver("seriesmetro");
  assert.strictEqual(driver.id, "poseidonhd");

  const available = DriverRegistry.getAvailableProviders();
  const found = available.find((p) => p.id === "seriesmetro");
  assert.strictEqual(found, undefined);
});
