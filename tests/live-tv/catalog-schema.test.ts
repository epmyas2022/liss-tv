import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  loadLiveCatalogConfig,
  parseLiveCatalogConfig,
} from "@/lib/live-tv/catalog/schema";

describe("LiveCatalogConfig schema & loader", () => {
  it("validates the shipped config/live-catalog.default.json with El Salvador, Deportes, Cine, Entretenimiento, and Infantiles", async () => {
    const raw: unknown = JSON.parse(
      await readFile(resolve(process.cwd(), "config/live-catalog.default.json"), "utf8"),
    );
    const config = parseLiveCatalogConfig(raw);
    assert.equal(config.version, 1);
    assert.ok(
      config.channels.length >= 60,
      "default catalog should contain at least 60 curated cable/SV channels",
    );
    const ids = new Set(config.channels.map((c) => c.id));
    for (const required of [
      "hbo",
      "multipremier",
      "espn",
      "fox-sports",
      "sky-sports",
      "canal-2-sv",
    ]) {
      assert.ok(ids.has(required), `missing required channel id: ${required}`);
    }
  });

  it("rejects duplicate channel ids and empty aliases", () => {
    assert.throws(() =>
      parseLiveCatalogConfig({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [
          { id: "hbo", name: "HBO", group: "Cine", aliases: ["hbo"] },
          { id: "hbo", name: "HBO Dup", group: "Cine", aliases: ["hbo"] },
        ],
      }),
    );
    assert.throws(() =>
      parseLiveCatalogConfig({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [{ id: "hbo", name: "HBO", group: "Cine", aliases: [] }],
      }),
    );
  });

  it("falls back to config/live-catalog.default.json when data/live-catalog.json is missing, and fails fast if data/live-catalog.json is malformed", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-catalog-"));
    try {
      await mkdir(join(tempDir, "config"), { recursive: true });
      await mkdir(join(tempDir, "data"), { recursive: true });
      const valid = JSON.stringify({
        version: 1,
        sources: { curatedUrls: [], githubQueries: [] },
        globalExcludePatterns: [],
        channels: [{ id: "hbo", name: "HBO", group: "Cine", aliases: ["hbo"] }],
      });
      await writeFile(join(tempDir, "config", "live-catalog.default.json"), valid, "utf8");

      const fallback = await loadLiveCatalogConfig({ cwd: tempDir });
      assert.ok(fallback.sourcePath.endsWith("live-catalog.default.json"));

      await writeFile(join(tempDir, "data", "live-catalog.json"), "{ invalid json", "utf8");
      await assert.rejects(() => loadLiveCatalogConfig({ cwd: tempDir }));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
