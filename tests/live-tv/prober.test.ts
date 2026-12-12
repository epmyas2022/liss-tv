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

  it("picks the highest-resolution HLS master variant and reports resolutionHeight & bandwidth", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://tv.example/master.m3u8") {
        return new Response(
          [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
            "low.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080",
            "high.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2200000,RESOLUTION=1280x720",
            "mid.m3u8",
          ].join("\n"),
          { status: 200 },
        );
      }
      if (url === "https://tv.example/high.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg.ts\n", { status: 200 });
      }
      if (url === "https://tv.example/seg.ts") {
        return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/master.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(result.alive, true);
    assert.equal(result.resolutionHeight, 1080);
    assert.equal(result.bandwidth, 4_500_000);
  });

  it("falls back to next highest HLS variant when the top variant returns HTTP error", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://tv.example/master.m3u8") {
        return new Response(
          [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080",
            "dead-1080.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720",
            "alive-720.m3u8",
          ].join("\n"),
          { status: 200 },
        );
      }
      if (url === "https://tv.example/dead-1080.m3u8") {
        return new Response("gone", { status: 404 });
      }
      if (url === "https://tv.example/alive-720.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg720.ts\n", { status: 200 });
      }
      if (url === "https://tv.example/seg720.ts") {
        return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/master.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(result.alive, true);
    assert.equal(result.resolutionHeight, 720);
    assert.equal(result.bandwidth, 2_500_000);
  });

  it("falls back to next HLS variant when the top variant's first segment is dead", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://tv.example/master.m3u8") {
        return new Response(
          [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080",
            "v1080.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720",
            "v720.m3u8",
          ].join("\n"),
          { status: 200 },
        );
      }
      if (url === "https://tv.example/v1080.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\ndead1080.ts\n", {
          status: 200,
        });
      }
      if (url === "https://tv.example/dead1080.ts") {
        return new Response("gone", { status: 404 });
      }
      if (url === "https://tv.example/v720.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nok720.ts\n", {
          status: 200,
        });
      }
      if (url === "https://tv.example/ok720.ts") {
        return new Response(new Uint8Array([0x47, 0x40, 0x00]), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/master.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(result.alive, true);
    assert.equal(result.resolutionHeight, 720);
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

  it("rejects HLS TS segments with browser-incompatible audio (MP2/AC-3) and accepts AAC", async () => {
    const buildPatPmtSegment = (streamTypes: number[]): Uint8Array<ArrayBuffer> => {
      const buf = new Uint8Array(new ArrayBuffer(188 * 2));
      // Packet 0: PAT (PID 0x0000) -> program 1 on PMT PID 0x0100
      buf[0] = 0x47;
      buf[1] = 0x40;
      buf[2] = 0x00;
      buf[3] = 0x10;
      buf[4] = 0x00; // pointer_field
      buf[5] = 0x00; // table_id = PAT
      buf[6] = 0xb0;
      buf[7] = 13; // section_length (9 + 4 CRC)
      buf[13] = 0x00;
      buf[14] = 0x01; // program_number = 1
      buf[15] = 0xe1;
      buf[16] = 0x00; // PMT PID = 0x0100

      // Packet 1: PMT (PID 0x0100)
      const o = 188;
      buf[o] = 0x47;
      buf[o + 1] = 0x41;
      buf[o + 2] = 0x00;
      buf[o + 3] = 0x10;
      buf[o + 4] = 0x00; // pointer_field
      buf[o + 5] = 0x02; // table_id = PMT
      const sectionLen = 9 + streamTypes.length * 5 + 4;
      buf[o + 6] = 0xb0;
      buf[o + 7] = sectionLen;
      buf[o + 15] = 0xf0;
      buf[o + 16] = 0x00; // program_info_length = 0
      let p = o + 17;
      streamTypes.forEach((st, idx) => {
        buf[p] = st;
        buf[p + 1] = 0xe1;
        buf[p + 2] = 0x10 + idx;
        buf[p + 3] = 0xf0;
        buf[p + 4] = 0x00;
        p += 5;
      });
      return buf;
    };

    const mp2Segment = buildPatPmtSegment([0x1b, 0x04]);
    const aacSegment = buildPatPmtSegment([0x1b, 0x0f]);

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/mp2.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nmp2.ts\n", {
          status: 200,
        });
      }
      if (url.endsWith("/mp2.ts")) {
        return new Response(mp2Segment, {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      if (url.endsWith("/aac.m3u8")) {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\naac.ts\n", {
          status: 200,
        });
      }
      if (url.endsWith("/aac.ts")) {
        return new Response(aacSegment, {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const mp2Result = await probeChannel(makeEntry("https://cdn.example/mp2.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(mp2Result.alive, false);
    assert.equal(mp2Result.status, "dead_segment");
    assert.match(mp2Result.reason ?? "", /incompatible audio codec/i);

    const aacResult = await probeChannel(makeEntry("https://cdn.example/aac.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });
    assert.equal(aacResult.alive, true);
    assert.equal(aacResult.status, "alive");
  });

  it("measures throughputKbps and segmentDownloadMs when downloading a real segment sample", async () => {
    const buildValidTsBytes = (size: number): Uint8Array => {
      const buf = new Uint8Array(size);
      for (let i = 0; i < size; i += 188) {
        buf[i] = 0x47;
      }
      return buf;
    };

    const segmentData = buildValidTsBytes(256 * 1024);
    const chunkSize = 64 * 1024;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://tv.example/live.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg0.ts\n", {
          status: 200,
        });
      }
      if (url === "https://tv.example/seg0.ts") {
        let offset = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (offset >= segmentData.byteLength) {
              controller.close();
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 15));
            const next = segmentData.subarray(offset, offset + chunkSize);
            offset += next.byteLength;
            controller.enqueue(next);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/live.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });

    assert.equal(result.alive, true);
    assert.equal(typeof result.throughputKbps, "number");
    assert.ok((result.throughputKbps ?? 0) > 0);
    assert.equal(typeof result.segmentDownloadMs, "number");
  });

  it("rejects stream as too_slow when throughputKbps is below minThroughputKbps", async () => {
    const segmentData = new Uint8Array(64 * 1024);
    for (let i = 0; i < segmentData.byteLength; i += 188) {
      segmentData[i] = 0x47;
    }

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://tv.example/slow.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nslow.ts\n", {
          status: 200,
        });
      }
      if (url === "https://tv.example/slow.ts") {
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            controller.enqueue(segmentData);
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/slow.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
      minThroughputKbps: 5000,
    });

    assert.equal(result.alive, false);
    assert.equal(result.status, "too_slow");
  });

  it("caps segment read at 1 MB and cancels reader when upstream ignores Range header", async () => {
    const chunk = new Uint8Array(64 * 1024);
    for (let i = 0; i < chunk.byteLength; i += 188) {
      chunk[i] = 0x47;
    }

    let bytesYielded = 0;
    let cancelled = false;
    let capturedRange: string | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://tv.example/live.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\ninfinite.ts\n", {
          status: 200,
        });
      }
      if (url === "https://tv.example/infinite.ts") {
        const headers = new Headers(init?.headers);
        capturedRange = headers.get("range");
        const stream = new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              bytesYielded += chunk.byteLength;
              controller.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          },
          new CountQueuingStrategy({ highWaterMark: 0 }),
        );
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "video/mp2t" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const result = await probeChannel(makeEntry("https://tv.example/live.m3u8"), {
      fetchFn: fakeFetch,
      verifySegment: true,
    });

    assert.equal(result.alive, true);
    assert.equal(capturedRange, "bytes=0-524287");
    assert.ok(bytesYielded >= 512 * 1024, `expected >= 512 KB read, got ${bytesYielded}`);
    assert.ok(bytesYielded <= 1024 * 1024, `expected <= 1 MB read, got ${bytesYielded}`);
    assert.equal(cancelled, true);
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
