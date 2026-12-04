import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeChannel, probeChannels } from "@/lib/live-tv/prober";
import type { RawM3uEntry } from "@/lib/live-tv/types";
import { cleanM3uPlaylist, parseCliArgs } from "@/scripts/clean-m3u";

const makeEntry = (url: string): RawM3uEntry => ({
  name: "Test",
  url,
  group: "General",
  headers: {},
  rawExtinfAttributes: {},
  rawVlcOpts: [],
});

describe("probeChannel & probeChannels", () => {
  it("resolves redirected master playlist -> relative variant -> relative segment", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://entry.example/live.m3u8") {
        const res = new Response(
          "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nvariants/720p.m3u8\n",
          { status: 200 },
        );
        Object.defineProperty(res, "url", {
          value: "https://cdn.example/hls/master.m3u8",
        });
        return res;
      }
      if (url === "https://cdn.example/hls/variants/720p.m3u8") {
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n",
          { status: 200 },
        );
      }
      if (url === "https://cdn.example/hls/variants/seg0.ts") {
        return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://entry.example/live.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(result.alive, true);
    assert.equal(result.status, "alive");
  });

  it("classifies http_error, not_hls, dead_segment, and timeout accurately", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("444")) return new Response("", { status: 444 });
      if (url.includes("html")) return new Response("<html>error</html>", { status: 200 });
      if (url.includes("deadseg.m3u8")) {
        return new Response(
          "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nmissing.ts\n",
          { status: 200 },
        );
      }
      if (url.includes("missing.ts")) return new Response("", { status: 404 });
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    };

    const results = await probeChannels(
      [
        makeEntry("https://a.example/444.m3u8"),
        makeEntry("https://a.example/html"),
        makeEntry("https://a.example/deadseg.m3u8"),
        makeEntry("https://a.example/slow.m3u8"),
      ],
      { fetchFn: fakeFetch, concurrency: 2, verifySegment: true },
    );

    assert.deepEqual(
      results.map((r) => r.status),
      ["http_error", "not_hls", "dead_segment", "timeout"],
    );
  });

  it("accepts live raw MPEG-TS streams (0x47 sync byte) by default and rejects them when hlsOnly is true", async () => {
    const tsPacket = new Uint8Array(188 * 2);
    tsPacket[0] = 0x47;
    tsPacket[188] = 0x47;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/play/a0pm")) {
        return new Response(tsPacket, {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    };

    const tsResult = await probeChannel(makeEntry("http://181.78.79.131:8000/play/a0pm"), {
      fetchFn: fakeFetch,
    });
    assert.equal(tsResult.alive, true);
    assert.equal(tsResult.status, "alive");
    assert.equal(tsResult.format, "mpegts");

    const hlsOnlyResult = await probeChannel(makeEntry("http://181.78.79.131:8000/play/a0pm"), {
      fetchFn: fakeFetch,
      hlsOnly: true,
    });
    assert.equal(hlsOnlyResult.alive, false);
    assert.equal(hlsOnlyResult.status, "not_hls");

    const garbageResult = await probeChannel(makeEntry("http://host/png"), {
      fetchFn: fakeFetch,
    });
    assert.equal(garbageResult.alive, false);
    assert.equal(garbageResult.status, "not_hls");
  });

  it("rejects empty or HTML-200 segments as dead_segment and slow streams exceeding maxLatencyMs as too_slow", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/empty-seg.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXTINF:4,\n/empty.ts\n");
        return;
      }
      if (req.url === "/empty.ts") {
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end();
        return;
      }
      if (req.url === "/html-seg.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXTINF:4,\n/fake.ts\n");
        return;
      }
      if (req.url === "/fake.ts") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<!DOCTYPE html><html><body>Geo-blocked</body></html>");
        return;
      }
      if (req.url === "/slow.m3u8") {
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
          res.end("#EXTM3U\n#EXTINF:4,\n/ok.ts\n");
        }, 120);
        return;
      }
      if (req.url === "/ok.ts") {
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(Buffer.from([0x47, 0x40, 0x00, 0x10]));
        return;
      }
      res.writeHead(404);
      res.end("Not Found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const emptyRes = await probeChannel(
        makeEntry(`http://127.0.0.1:${port}/empty-seg.m3u8`),
        { timeoutMs: 2000, verifySegment: true },
      );
      assert.equal(emptyRes.alive, false);
      assert.equal(emptyRes.status, "dead_segment");

      const htmlRes = await probeChannel(
        makeEntry(`http://127.0.0.1:${port}/html-seg.m3u8`),
        { timeoutMs: 2000, verifySegment: true },
      );
      assert.equal(htmlRes.alive, false);
      assert.equal(htmlRes.status, "dead_segment");

      const slowRes = await probeChannel(
        makeEntry(`http://127.0.0.1:${port}/slow.m3u8`),
        { timeoutMs: 2000, maxLatencyMs: 60, verifySegment: true },
      );
      assert.equal(slowRes.alive, false);
      assert.equal(slowRes.status, "too_slow");
    } finally {
      server.close();
    }
  });
});

describe("cleanM3uPlaylist & parseCliArgs", () => {
  it("parses CLI flags accurately", () => {
    const parsed = parseCliArgs([
      "--input",
      "https://example.com/list.m3u",
      "-o",
      "out.m3u",
      "-c",
      "8",
      "-t",
      "4500",
      "--no-verify-segment",
      "--preserve-order",
    ]);
    assert.equal(parsed.input, "https://example.com/list.m3u");
    assert.equal(parsed.output, "out.m3u");
    assert.equal(parsed.concurrency, 8);
    assert.equal(parsed.timeoutMs, 4500);
    assert.equal(parsed.verifySegment, false);
    assert.equal(parsed.preserveOrder, true);
  });

  it("cleans a playlist end-to-end against a local mock HTTP server", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/good.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n/chunk.ts\n");
        return;
      }
      if (req.url === "/chunk.ts") {
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(Buffer.from([0x47, 0x40, 0x00, 0x10]));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const dir = await mkdtemp(join(tmpdir(), "liss-clean-"));

    try {
      const inputPath = join(dir, "raw.m3u");
      const outputPath = join(dir, "clean.m3u");
      await writeFile(
        inputPath,
        [
          "#EXTM3U",
          '#EXTINF:-1 group-title="EspaÃ±a",Good Channel',
          `http://127.0.0.1:${port}/good.m3u8`,
          '#EXTINF:-1 group-title="General",Dead Channel',
          `http://127.0.0.1:${port}/dead.m3u8`,
        ].join("\n"),
        "utf8",
      );

      const summary = await cleanM3uPlaylist({
        input: inputPath,
        output: outputPath,
        concurrency: 2,
        timeoutMs: 3000,
        verifySegment: true,
        expandNested: false,
        preserveOrder: false,
      });

      assert.equal(summary.total, 2);
      assert.equal(summary.alive, 1);
      assert.equal(summary.dead, 1);

      const cleaned = await readFile(outputPath, "utf8");
      assert.ok(cleaned.includes("Good Channel"));
      assert.ok(cleaned.includes('group-title="España"'));
      assert.equal(cleaned.includes("Dead Channel"), false);
    } finally {
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
