import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DriverRegistry } from "@/drivers/registry";
import { inferProviderFromLink } from "@/utils/navigation";

describe("PeliPlayHD registry wiring", () => {
  it("registers peliplayhd, excludes retired providers, and infers pph-- links", () => {
    const ids = DriverRegistry.getAvailableProviders().map((p) => p.id);
    assert.ok(ids.includes("peliplayhd"), "expected peliplayhd to be registered");
    assert.ok(!ids.includes("lamovie"), "expected lamovie to be removed");
    assert.ok(!ids.includes("serieskao"), "expected serieskao to be removed");
    assert.ok(ids.includes("danimados"), "expected danimados to be registered");
    assert.ok(!ids.includes("retrotve"), "expected retrotve to be removed");
    assert.equal(inferProviderFromLink("pelicula/pph--jumanji-fx0"), "peliplayhd");
    assert.equal(inferProviderFromLink("serie/pph--halo"), "peliplayhd");
  });
});
