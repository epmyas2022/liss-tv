import test from "node:test";
import assert from "node:assert";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";

test("MovieContextFactory creates valid megadede MovieContext", () => {
  const context = MovieContextFactory.driver("megadede");
  assert.strictEqual(context.id, "megadede");
  assert.strictEqual(context.name, "Megadede");
  assert(typeof context.getAll === "function");
  assert(typeof context.getDetail === "function");
  assert(typeof context.getUrl === "function");
});

test("DriverRegistry no longer registers megadede and falls back to default provider", () => {
  const driver = DriverRegistry.getDriver("megadede");
  assert.strictEqual(driver.id, "poseidonhd");

  const available = DriverRegistry.getAvailableProviders();
  const found = available.find((p) => p.id === "megadede");
  assert.strictEqual(found, undefined);
});
