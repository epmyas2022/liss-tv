import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseMaintainArgs } from "@/scripts/maintain-m3u";

describe("maintain-m3u CLI arg parser", () => {
  it("applies Dokploy-ready defaults when called with no arguments", () => {
    const opts = parseMaintainArgs([]);
    assert.equal(opts.output, "data/canales.m3u");
    assert.equal(opts.reportPath, "data/live-maintenance-report.json");
    assert.equal(opts.minSurvivalRatio, 0.3);
    assert.equal(opts.cleanOnly, false);
    assert.equal(opts.force, false);
  });

  it("parses custom flags cleanly and rejects unknown flags", () => {
    const opts = parseMaintainArgs([
      "--catalog",
      "data/custom.json",
      "--output",
      "data/out.m3u",
      "--clean-only",
      "--force",
      "--min-survival-ratio",
      "0.5",
      "--max-candidates",
      "8",
    ]);
    assert.equal(opts.catalogPath, "data/custom.json");
    assert.equal(opts.output, "data/out.m3u");
    assert.equal(opts.cleanOnly, true);
    assert.equal(opts.force, true);
    assert.equal(opts.minSurvivalRatio, 0.5);
    assert.equal(opts.maxCandidatesPerChannel, 8);

    assert.throws(() => parseMaintainArgs(["--unknown-flag"]));
  });

  it("parses --min-throughput and --no-min-throughput flags", () => {
    const defaults = parseMaintainArgs([]);
    assert.equal(defaults.minThroughputKbps, 800);

    const custom = parseMaintainArgs(["--min-throughput", "1200"]);
    assert.equal(custom.minThroughputKbps, 1200);

    const disabled = parseMaintainArgs(["--no-min-throughput"]);
    assert.equal(disabled.minThroughputKbps, undefined);
  });
});
