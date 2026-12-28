import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "../../builder/factory.ts";
import { DriverRegistry } from "../../drivers/registry.ts";
import { inferProviderFromLink } from "../../utils/navigation.ts";

describe("RetroTVE registry wiring", () => {
  it("builds retrotve context in MovieContextFactory and excludes retired retrotve from DriverRegistry", () => {
    const context = MovieContextFactory.driver("retrotve");
    assert.equal(context.id, "retrotve");
    assert.equal(context.name, "RetroTVE");

    const availableIds = DriverRegistry.getAvailableProviders().map((p) => p.id);
    assert.equal(availableIds.includes("retrotve"), false);

    assert.equal(inferProviderFromLink("/pelicula/rtv--criaturas-rastreras"), "retrotve");
    assert.equal(inferProviderFromLink("/serie/rtv--los-picapiedra"), "retrotve");
    assert.equal(inferProviderFromLink("https://retrotve.com/serie/los-picapiedra/"), "retrotve");
  });
});
