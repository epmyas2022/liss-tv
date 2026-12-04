import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DiscoveryRegistry } from "@/lib/live-tv/discovery/registry";
import { filterOutRadioEntries, isRadioEntry } from "@/lib/live-tv/radio-filter";
import type { RawM3uEntry } from "@/lib/live-tv/types";
import { cleanM3uPlaylist, parseCliArgs } from "@/scripts/clean-m3u";
import { discoverAndCleanM3u, parseDiscoverArgs } from "@/scripts/discover-m3u";

function makeEntry(overrides: Partial<RawM3uEntry>): RawM3uEntry {
  return {
    name: "Canal 21",
    url: "https://example.com/live/channel.m3u8",
    group: "General",
    headers: {},
    rawExtinfAttributes: {},
    rawVlcOpts: [],
    ...overrides,
  };
}

describe("isRadioEntry & filterOutRadioEntries", () => {
  it("detects radio stations via EXTINF attributes, audio-only URLs, group titles, and radio/FM/AM names", () => {
    const radioEntries: RawM3uEntry[] = [
      makeEntry({ name: "Cadena SER", rawExtinfAttributes: { radio: "true" } }),
      makeEntry({ name: "Rock Stream", url: "https://icecast.example.com/rock.mp3" }),
      makeEntry({ name: "Salsa AAC", url: "https://stream.example.com/live.aacp?token=1" }),
      makeEntry({ name: "Shoutcast", url: "http://radio.example.com:8000/;stream.mp3" }),
      makeEntry({ name: "Noticias 90", group: "Radio El Salvador" }),
      makeEntry({ name: "Top Hits", group: "Emisoras FM" }),
      makeEntry({ name: "Radio Nacional de El Salvador", group: "El Salvador" }),
      makeEntry({ name: "La Mega 107.7 FM", group: "El Salvador" }),
      makeEntry({ name: "AM 750", group: "Argentina" }),
      makeEntry({ name: "Kiss FM", group: "Music" }),
      makeEntry({ name: "Emisora Unida", group: "Guatemala" }),
    ];

    for (const entry of radioEntries) {
      assert.equal(isRadioEntry(entry), true, `Expected radio: ${entry.name} (${entry.group}) ${entry.url}`);
    }
  });

  it("does not misclassify TV channels whose names mention RTVE or Radio Television / Radio TV", () => {
    const tvEntries: RawM3uEntry[] = [
      makeEntry({ name: "RTVE 24h", group: "España" }),
      makeEntry({ name: "Radio Televisión Canaria", group: "España" }),
      makeEntry({ name: "Radio Fórmula TV", group: "México" }),
      makeEntry({ name: "Canal 21", group: "El Salvador" }),
      makeEntry({ name: "ESPN Deportes", group: "Deportes" }),
      makeEntry({ name: "AFM TV", group: "General" }),
    ];

    for (const entry of tvEntries) {
      assert.equal(isRadioEntry(entry), false, `Expected TV: ${entry.name} (${entry.group})`);
    }

    const mixed = [
      tvEntries[0],
      makeEntry({ name: "Radio Nacional", group: "Radio" }),
      tvEntries[3],
    ];
    const filtered = filterOutRadioEntries(mixed);
    assert.equal(filtered.radioSkipped, 1);
    assert.deepEqual(
      filtered.entries.map((e) => e.name),
      ["RTVE 24h", "Canal 21"],
    );
  });
});

describe("CLI --include-radio integration", () => {
  it("defaults includeRadio to false and enables it via --include-radio in both CLIs", () => {
    assert.equal(parseDiscoverArgs([]).includeRadio, false);
    assert.equal(parseDiscoverArgs(["--include-radio"]).includeRadio, true);

    assert.equal(parseCliArgs(["--input", "list.m3u"]).includeRadio, false);
    assert.equal(parseCliArgs(["--input", "list.m3u", "--include-radio"]).includeRadio, true);
  });

  it("ignores radio entries by default in discoverAndCleanM3u and cleanM3uPlaylist, and keeps them with --include-radio", async () => {
    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.url === "/mixed.m3u") {
        res.writeHead(200, { "content-type": "audio/x-mpegurl" });
        res.end(
          [
            "#EXTM3U",
            '#EXTINF:-1 group-title="El Salvador",Canal 21',
            `${base}/tv.m3u8`,
            '#EXTINF:-1 group-title="Radio",Radio Nacional 96.9 FM',
            `${base}/radio.m3u8`,
          ].join("\n"),
        );
        return;
      }
      if (req.url === "/tv.m3u8" || req.url === "/radio.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4,\n/seg.ts\n");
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
    const tempDir = await mkdtemp(join(tmpdir(), "liss-radio-"));

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const registry = new DiscoveryRegistry([
        {
          kind: "mock",
          isEnabled: () => true,
          discover: async () => [
            { rawUrl: `${base}/mixed.m3u`, repo: "test/r", path: "mixed.m3u", sourceKind: "mock" },
          ],
        },
      ]);

      // discoverAndCleanM3u excludes radio by default
      const discoverOut = join(tempDir, "discover-no-radio.m3u");
      const discoverSummary = await discoverAndCleanM3u(
        parseDiscoverArgs(["--output", discoverOut]),
        { registry },
      );
      assert.equal(discoverSummary.radioSkipped, 1);
      assert.equal(discoverSummary.alive, 1);
      const discoverText = await readFile(discoverOut, "utf8");
      assert.ok(discoverText.includes("Canal 21"));
      assert.ok(!discoverText.includes("Radio Nacional"));

      // discoverAndCleanM3u keeps radio with --include-radio
      const discoverRadioOut = join(tempDir, "discover-with-radio.m3u");
      const discoverRadioSummary = await discoverAndCleanM3u(
        parseDiscoverArgs(["--output", discoverRadioOut, "--include-radio"]),
        { registry },
      );
      assert.equal(discoverRadioSummary.radioSkipped, 0);
      assert.equal(discoverRadioSummary.alive, 2);

      // cleanM3uPlaylist excludes radio by default and keeps with includeRadio: true
      const rawInput = join(tempDir, "raw.m3u");
      await writeFile(
        rawInput,
        [
          "#EXTM3U",
          '#EXTINF:-1 group-title="El Salvador",Canal 21',
          `${base}/tv.m3u8`,
          '#EXTINF:-1 group-title="Radio",Radio Nacional 96.9 FM',
          `${base}/radio.m3u8`,
        ].join("\n"),
        "utf8",
      );

      const cleanOut = join(tempDir, "clean-no-radio.m3u");
      const cleanSummary = await cleanM3uPlaylist(
        parseCliArgs(["--input", rawInput, "--output", cleanOut]),
      );
      assert.equal(cleanSummary.radioSkipped, 1);
      assert.equal(cleanSummary.alive, 1);
      const cleanText = await readFile(cleanOut, "utf8");
      assert.ok(cleanText.includes("Canal 21"));
      assert.ok(!cleanText.includes("Radio Nacional"));

      const cleanRadioOut = join(tempDir, "clean-with-radio.m3u");
      const cleanRadioSummary = await cleanM3uPlaylist(
        parseCliArgs(["--input", rawInput, "--output", cleanRadioOut, "--include-radio"]),
      );
      assert.equal(cleanRadioSummary.radioSkipped, 0);
      assert.equal(cleanRadioSummary.alive, 2);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });
});
