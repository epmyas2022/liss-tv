import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { maintainLiveCatalog } from "@/lib/live-tv/catalog/maintainer";
import type { LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";

describe("maintainLiveCatalog", () => {
  it("replaces dead channels, upgrades SD to HD, deduplicates, and writes consolidated M3U + report", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-maintain-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const reportPath = join(tempDir, "report.json");
      const catalog: LiveCatalogConfig = {
        version: 1,
        sources: {
          curatedUrls: [{ name: "LatAm", url: "https://src.example/latam.m3u" }],
          githubQueries: [],
        },
        globalExcludePatterns: ["españa", "macedonia"],
        channels: [
          { id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino"] },
          { id: "espn", name: "ESPN", group: "Deportes", aliases: ["espn", "espn latino"] },
          {
            id: "missing-ch",
            name: "Multipremier",
            group: "Cine y Series",
            aliases: ["multipremier"],
          },
        ],
      };
      await writeFile(catalogPath, JSON.stringify(catalog), "utf8");
      await writeFile(
        outputPath,
        [
          "#EXTM3U",
          '#EXTINF:-1 group-title="Cine y Series",HBO',
          "https://old.example/hbo-sd.m3u8",
          '#EXTINF:-1 group-title="Deportes",ESPN',
          "https://old.example/espn-dead.m3u8",
        ].join("\n"),
        "utf8",
      );

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://src.example/latam.m3u") {
          return new Response(
            [
              "#EXTM3U",
              '#EXTINF:-1 group-title="Cine",HBO Latino HD',
              "https://new.example/hbo-hd.m3u8",
              '#EXTINF:-1 group-title="Cine",HBO España HD',
              "https://es.example/hbo-es.m3u8",
              '#EXTINF:-1 group-title="Deportes",ESPN Latino (1080p)',
              "https://new.example/espn-hd.m3u8",
              '#EXTINF:-1 group-title="Otros",Random Unwanted Channel',
              "https://noise.example/random.m3u8",
            ].join("\n"),
            { status: 200 },
          );
        }
        if (url === "https://old.example/hbo-sd.m3u8") {
          return new Response(
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=600000,RESOLUTION=640x480\nvar.m3u8\n",
            { status: 200 },
          );
        }
        if (
          url === "https://new.example/hbo-hd.m3u8" ||
          url === "https://new.example/espn-hd.m3u8"
        ) {
          return new Response(
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nvar.m3u8\n",
            { status: 200 },
          );
        }
        if (url.endsWith("/var.m3u8")) {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", {
            status: 200,
          });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("dead", { status: 404 });
      };

      const summary = await maintainLiveCatalog(
        {
          catalogPath,
          output: outputPath,
          reportPath,
          cleanOnly: false,
          force: false,
          minSurvivalRatio: 0.3,
          concurrency: 4,
          timeoutMs: 3000,
          maxCandidatesPerChannel: 5,
          verifySegment: true,
        },
        { fetchFn: fakeFetch },
      );

      assert.equal(summary.foundTotal, 2);
      assert.equal(summary.foundHd, 2);
      assert.equal(summary.upgradedToHd, 1);
      assert.equal(summary.replacedDead, 1);
      assert.equal(summary.missingCount, 1);
      assert.equal(summary.missingChannels[0]?.id, "missing-ch");

      const written = await readFile(outputPath, "utf8");
      assert.ok(written.includes("https://new.example/hbo-hd.m3u8"));
      assert.ok(written.includes("https://new.example/espn-hd.m3u8"));
      assert.ok(!written.includes("random.m3u8"));
      assert.ok(!written.includes("hbo-es.m3u8"));

      const report = JSON.parse(await readFile(reportPath, "utf8")) as { foundTotal: number };
      assert.equal(report.foundTotal, 2);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("aborts overwrite when survival drops below minSurvivalRatio unless force is true", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-guard-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const channels = Array.from({ length: 10 }, (_, idx) => ({
        id: `ch-${idx + 1}`,
        name: `Channel ${idx + 1}`,
        group: "Cine",
        aliases: [`channel ${idx + 1}`],
      }));
      await writeFile(
        catalogPath,
        JSON.stringify({
          version: 1,
          sources: { curatedUrls: [], githubQueries: [] },
          globalExcludePatterns: [],
          channels,
        }),
        "utf8",
      );
      const originalM3u = [
        "#EXTM3U",
        ...channels.flatMap((c) => [
          `#EXTINF:-1 group-title="Cine",${c.name}`,
          `https://old.example/${c.id}.m3u8`,
        ]),
      ].join("\n");
      await writeFile(outputPath, originalM3u, "utf8");

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://old.example/ch-1.m3u8") {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", {
            status: 200,
          });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("down", { status: 503 });
      };

      await assert.rejects(() =>
        maintainLiveCatalog(
          {
            catalogPath,
            output: outputPath,
            cleanOnly: true,
            force: false,
            minSurvivalRatio: 0.3,
            concurrency: 4,
            timeoutMs: 2000,
            maxCandidatesPerChannel: 5,
            verifySegment: true,
          },
          { fetchFn: fakeFetch },
        ),
      );
      assert.equal(await readFile(outputPath, "utf8"), originalM3u);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("never evicts the previous working stream from probing even when more than maxCandidatesPerChannel new candidates exist", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-seed-pin-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const catalog: LiveCatalogConfig = {
        version: 1,
        sources: {
          curatedUrls: [{ name: "LatAm", url: "https://src.example/latam.m3u" }],
          githubQueries: [],
        },
        globalExcludePatterns: [],
        channels: [{ id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino"] }],
      };
      await writeFile(catalogPath, JSON.stringify(catalog), "utf8");
      await writeFile(
        outputPath,
        ["#EXTM3U", '#EXTINF:-1 group-title="Cine y Series",HBO', "https://prev.example/hbo.m3u8"].join("\n"),
        "utf8",
      );

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://src.example/latam.m3u") {
          return new Response(
            [
              "#EXTM3U",
              '#EXTINF:-1 group-title="Cine",HBO Latino 1080p',
              "https://dead1.example/hbo.m3u8",
              '#EXTINF:-1 group-title="Cine",HBO Latino 1080p',
              "https://dead2.example/hbo.m3u8",
            ].join("\n"),
            { status: 200 },
          );
        }
        if (url === "https://prev.example/hbo.m3u8") {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", { status: 200 });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("dead", { status: 404 });
      };

      const summary = await maintainLiveCatalog(
        {
          catalogPath,
          output: outputPath,
          cleanOnly: false,
          force: false,
          minSurvivalRatio: 0.3,
          concurrency: 2,
          timeoutMs: 2000,
          maxCandidatesPerChannel: 1,
          verifySegment: true,
        },
        { fetchFn: fakeFetch },
      );

      assert.equal(summary.foundTotal, 1);
      assert.equal(summary.keptFromPrevious, 1);
      assert.ok((await readFile(outputPath, "utf8")).includes("https://prev.example/hbo.m3u8"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("retains up to 5 distinct-host backup sources for Deportes channels and 3 for other groups by default", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-sports-backups-"));
    try {
      const catalogPath = join(tempDir, "catalog.json");
      const outputPath = join(tempDir, "canales.m3u");
      const catalog: LiveCatalogConfig = {
        version: 1,
        sources: {
          curatedUrls: [{ name: "SportsAndMovies", url: "https://src.example/all.m3u" }],
          githubQueries: [],
        },
        globalExcludePatterns: [],
        channels: [
          { id: "espn", name: "ESPN", group: "Deportes", aliases: ["espn", "espn latino"] },
          { id: "hbo", name: "HBO", group: "Cine y Series", aliases: ["hbo", "hbo latino"] },
        ],
      };
      await writeFile(catalogPath, JSON.stringify(catalog), "utf8");

      const hostIds = [1, 2, 3, 4, 5, 6];
      const playlistLines = ["#EXTM3U"];
      for (const n of hostIds) {
        playlistLines.push(
          `#EXTINF:-1 group-title="Deportes",ESPN Latino HD`,
          `https://sports-host-${n}.example/espn.m3u8`,
          `#EXTINF:-1 group-title="Cine",HBO Latino HD`,
          `https://movie-host-${n}.example/hbo.m3u8`,
        );
      }

      const fakeFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url === "https://src.example/all.m3u") {
          return new Response(playlistLines.join("\n"), { status: 200 });
        }
        if (url.endsWith("/espn.m3u8") || url.endsWith("/hbo.m3u8")) {
          return new Response(
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nvar.m3u8\n",
            { status: 200 },
          );
        }
        if (url.endsWith("/var.m3u8")) {
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", {
            status: 200,
          });
        }
        if (url.endsWith("/seg.ts")) {
          return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
        }
        return new Response("dead", { status: 404 });
      };

      const summary = await maintainLiveCatalog(
        {
          catalogPath,
          output: outputPath,
          cleanOnly: false,
          force: true,
          minSurvivalRatio: 0.3,
          concurrency: 4,
          timeoutMs: 2000,
          maxCandidatesPerChannel: 10,
          verifySegment: true,
        },
        { fetchFn: fakeFetch },
      );

      assert.equal(summary.foundTotal, 2);
      assert.equal(summary.totalSources, 8);
      const written = await readFile(outputPath, "utf8");
      const espnMatches = written.match(/https:\/\/sports-host-\d\.example\/espn\.m3u8/g) ?? [];
      const hboMatches = written.match(/https:\/\/movie-host-\d\.example\/hbo\.m3u8/g) ?? [];
      assert.equal(espnMatches.length, 5);
      assert.equal(hboMatches.length, 3);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
