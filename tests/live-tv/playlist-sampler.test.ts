import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  PlaylistCircuitBreaker,
  interleavePlaylistEntries,
} from "@/lib/live-tv/discovery/playlist-sampler";
import { DiscoveryRegistry } from "@/lib/live-tv/discovery/registry";
import type { RawM3uEntry } from "@/lib/live-tv/types";
import { discoverAndCleanM3u, parseDiscoverArgs } from "@/scripts/discover-m3u";

function makeEntry(name: string, url: string, group = "TV"): RawM3uEntry {
  return {
    name,
    url,
    group,
    headers: {},
    rawExtinfAttributes: {},
    rawVlcOpts: [],
  };
}

describe("interleavePlaylistEntries", () => {
  it("interleaves entries round-robin across playlists and deduplicates URLs", () => {
    const result = interleavePlaylistEntries([
      {
        sourceKey: "repo/a.m3u",
        entries: [
          makeEntry("A1", "https://ex.com/a1.m3u8"),
          makeEntry("A2", "https://ex.com/a2.m3u8"),
          makeEntry("A3", "https://ex.com/a3.m3u8"),
        ],
      },
      {
        sourceKey: "repo/b.m3u",
        entries: [
          makeEntry("B1-dup", "https://ex.com/a1.m3u8"),
          makeEntry("B2", "https://ex.com/b2.m3u8"),
        ],
      },
    ]);

    assert.deepEqual(
      result.map((item) => `${item.sourceKey}:${item.entry.name}`),
      [
        "repo/a.m3u:A1",
        "repo/b.m3u:B2",
        "repo/a.m3u:A2",
        "repo/a.m3u:A3",
      ],
    );
  });
});

describe("PlaylistCircuitBreaker", () => {
  it("trips when a source reaches minSamples with zero alive and stays closed if any channel is alive", () => {
    const breaker = new PlaylistCircuitBreaker({ minSamples: 3 });

    assert.equal(breaker.record("dead/list.m3u", false), false);
    assert.equal(breaker.isTripped("dead/list.m3u"), false);
    assert.equal(breaker.record("dead/list.m3u", false), false);
    assert.equal(breaker.record("dead/list.m3u", false), true);
    assert.equal(breaker.isTripped("dead/list.m3u"), true);
    // Already tripped, second call returns false (warn once)
    assert.equal(breaker.record("dead/list.m3u", false), false);

    assert.equal(breaker.record("mixed/list.m3u", true), false);
    assert.equal(breaker.record("mixed/list.m3u", false), false);
    assert.equal(breaker.record("mixed/list.m3u", false), false);
    assert.equal(breaker.isTripped("mixed/list.m3u"), false);

    assert.deepEqual(breaker.getTrippedSources(), ["dead/list.m3u"]);
  });
});

describe("discoverAndCleanM3u circuit-breaker & latency quality", () => {
  it("trips on dead playlists, preserves probe budget for healthy playlists, and filters slow streams", async () => {
    let deadProbeHits = 0;

    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.url === "/dead-dump.m3u") {
        const lines = ["#EXTM3U"];
        for (let i = 1; i <= 12; i += 1) {
          lines.push(`#EXTINF:-1 group-title="TV",Dead ${i}`);
          lines.push(`${base}/dead/${i}.m3u8`);
        }
        res.writeHead(200, { "content-type": "audio/x-mpegurl" });
        res.end(lines.join("\n"));
        return;
      }

      if (req.url === "/good.m3u") {
        res.writeHead(200, { "content-type": "audio/x-mpegurl" });
        res.end(
          [
            "#EXTM3U",
            '#EXTINF:-1 group-title="TV",Slow Channel',
            `${base}/slow.m3u8`,
            '#EXTINF:-1 group-title="TV",Fast Channel',
            `${base}/fast.m3u8`,
          ].join("\n"),
        );
        return;
      }

      if (req.url?.startsWith("/dead/")) {
        deadProbeHits += 1;
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      if (req.url === "/slow.m3u8") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
          res.end("#EXTM3U\n#EXTINF:4,\n/seg.ts\n");
        }, 120);
        return;
      }

      if (req.url === "/fast.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXTINF:4,\n/seg.ts\n");
        return;
      }

      if (req.url === "/seg.ts") {
        const pkt = Buffer.alloc(188, 0);
        pkt[0] = 0x47;
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(pkt);
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const tempDir = await mkdtemp(join(tmpdir(), "liss-breaker-"));

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const outputPath = join(tempDir, "clean.m3u");

      const registry = new DiscoveryRegistry([
        {
          kind: "mock",
          isEnabled: () => true,
          discover: async () => [
            { rawUrl: `${base}/dead-dump.m3u`, repo: "bad/repo", path: "dead-dump.m3u", sourceKind: "mock" },
            { rawUrl: `${base}/good.m3u`, repo: "good/repo", path: "good.m3u", sourceKind: "mock" },
          ],
        },
      ]);

      const summary = await discoverAndCleanM3u(
        parseDiscoverArgs([
          "--output",
          outputPath,
          "--concurrency",
          "1",
          "--breaker-threshold",
          "3",
          "--max-latency",
          "80",
          "--max-channels",
          "20",
        ]),
        { registry },
      );

      // Circuit breaker tripped after 3 dead probes on bad/repo/dead-dump.m3u, skipping the other 9
      assert.equal(deadProbeHits, 3);
      assert.deepEqual(summary.circuitBrokenPlaylists, ["bad/repo/dead-dump.m3u"]);
      assert.equal(summary.circuitSkippedChannels, 9);
      assert.equal(summary.byStatus.too_slow, 1);
      assert.equal(summary.alive, 1);

      const content = await readFile(outputPath, "utf8");
      assert.ok(content.includes("Fast Channel"));
      assert.ok(!content.includes("Slow Channel"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});
