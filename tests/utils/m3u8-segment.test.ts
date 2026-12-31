import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSegmentResponseInit,
  fetchParallelRangeSegment,
  fetchValidatedSegment,
  isOkRuCdn,
  isOkRuReferer,
  isThirdPartyPublicCdn,
  parseContentLength,
  SEGMENT_BODY_TIMEOUT_MS,
  SEGMENT_CONNECT_TIMEOUT_MS,
  SEGMENT_RETRY_DELAYS_MS,
} from "@/utils/m3u8-segment";

test("uses bounded connect/body timeouts and 1 retry delay so dead segments fail within loader budget", () => {
  assert.equal(SEGMENT_CONNECT_TIMEOUT_MS, 4_000);
  assert.equal(SEGMENT_BODY_TIMEOUT_MS, 4_500);
  assert.deepEqual(SEGMENT_RETRY_DELAYS_MS, [250]);
});

test("parseContentLength parses valid positive integers and rejects invalid values", () => {
  assert.equal(parseContentLength("1024"), 1024);
  assert.equal(parseContentLength("0"), null);
  assert.equal(parseContentLength("-5"), null);
  assert.equal(parseContentLength("abc"), null);
  assert.equal(parseContentLength(null), null);
});

test("retries when upstream closes early with fewer bytes than Content-Length and succeeds on retry", async () => {
  let calls = 0;
  const warnings: string[] = [];
  const fullPayload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);

  const mockFetch: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-length": "8", "content-type": "video/mp2t" },
      });
    }
    return new Response(fullPayload, {
      status: 200,
      headers: { "content-length": "8", "content-type": "video/mp2t" },
    });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/seg1.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
    onWarn: (msg) => warnings.push(msg),
  });

  assert.equal(calls, 2);
  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.deepEqual(result.body, fullPayload);
    assert.equal(result.status, 200);
  }
  assert.ok(warnings.some((w) => w.includes("Incomplete segment")));
});

test("retries when upstream stream throws mid-transfer and succeeds on retry", async () => {
  let calls = 0;
  const fullPayload = new Uint8Array([10, 20, 30, 40]);

  const mockFetch: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      const brokenStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([10]));
          controller.error(new Error("ECONNRESET"));
        },
      });
      return new Response(brokenStream, { status: 200 });
    }
    return new Response(fullPayload, { status: 200 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/seg2.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
    onWarn: () => {},
  });

  assert.equal(calls, 2);
  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.deepEqual(result.body, fullPayload);
  }
});

test("returns failed when upstream persistently returns 0-byte body", async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    return new Response(new Uint8Array(0), { status: 200 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/empty.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
    onWarn: () => {},
  });

  assert.equal(calls, 3);
  assert.equal(result.kind, "failed");
});

test("aborts stalled body read via bodyTimeoutMs and retries", async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async (_input, init) => {
    calls++;
    if (calls === 1) {
      const hangingStream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            controller.error(new Error("Body read timeout"));
          });
        },
      });
      return new Response(hangingStream, { status: 200 });
    }
    return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/stall.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1],
    bodyTimeoutMs: 30,
    onWarn: () => {},
  });

  assert.equal(calls, 2);
  assert.equal(result.kind, "buffered");
});

test("returns aborted immediately when caller signal is aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    return new Response(new Uint8Array([1]), { status: 200 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/abort.ts",
    headers: {},
    signal: controller.signal,
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
  });

  assert.equal(calls, 0);
  assert.equal(result.kind, "aborted");
});

test("does not retry non-transient 404 upstream errors", async () => {
  let calls = 0;
  const mockFetch: typeof fetch = async () => {
    calls++;
    return new Response(null, { status: 404 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/missing.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
  });

  assert.equal(calls, 1);
  assert.equal(result.kind, "upstream-error");
  if (result.kind === "upstream-error") {
    assert.equal(result.status, 404);
  }
});

test("streams directly with error propagation when Content-Length exceeds maxBufferedBytes", async () => {
  const mockFetch: typeof fetch = async () => {
    let pulled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!pulled) {
          pulled = true;
          controller.enqueue(new Uint8Array([1, 2]));
          return;
        }
        controller.error(new Error("upstream reset"));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-length": "100" },
    });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/large.mp4",
    headers: {},
    fetchFn: mockFetch,
    maxBufferedBytes: 50,
    retryDelaysMs: [1],
  });

  assert.equal(result.kind, "stream");
  if (result.kind === "stream") {
    const reader = result.stream.getReader();
    const first = await reader.read();
    assert.deepEqual(first.value, new Uint8Array([1, 2]));
    await assert.rejects(() => reader.read(), /upstream reset/);
  }
});

test("skips Content-Length byte check when response has non-identity Content-Encoding", async () => {
  const decompressedPayload = new Uint8Array(400).fill(65);
  const mockFetch: typeof fetch = async () =>
    new Response(decompressedPayload, {
      status: 200,
      headers: {
        "content-encoding": "gzip",
        "content-length": "45",
        "content-type": "text/vtt",
      },
    });

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/subs.vtt",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1],
  });

  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.equal(result.body.byteLength, 400);
  }
});

test("resets body stall timeout on each chunk so slow active transfers complete", async () => {
  const mockFetch: typeof fetch = async () => {
    let chunkIndex = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (chunkIndex < 3) {
          await new Promise((r) => setTimeout(r, 25));
          controller.enqueue(new Uint8Array([chunkIndex + 1]));
          chunkIndex++;
        } else {
          controller.close();
        }
      },
    });
    return new Response(stream, { status: 200 });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/slow-steady.ts",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1],
    bodyTimeoutMs: 50,
  });

  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.deepEqual(result.body, new Uint8Array([1, 2, 3]));
  }
});

test("rejects hollow 70-byte disguised PNG segment as 404 without retrying", async () => {
  let calls = 0;
  const hollowPng = new Uint8Array(70);
  hollowPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

  const mockFetch: typeof fetch = async () => {
    calls++;
    return new Response(hollowPng, {
      status: 200,
      headers: { "content-type": "image/png", "content-length": "70" },
    });
  };

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/hollow.image",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1, 1],
    onWarn: () => {},
  });

  assert.equal(calls, 1);
  assert.equal(result.kind, "upstream-error");
  if (result.kind === "upstream-error") {
    assert.equal(result.status, 404);
  }
});

test("strips fake PNG header from valid disguised MPEG-TS segment and normalizes Content-Type", async () => {
  const pngPrefix = new Uint8Array(70);
  pngPrefix.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const tsPayload = new Uint8Array(188 * 4);
  for (let p = 0; p < 4; p++) {
    tsPayload[p * 188] = 0x47;
    tsPayload[p * 188 + 1] = p + 1;
  }
  const combined = new Uint8Array(pngPrefix.length + tsPayload.length);
  combined.set(pngPrefix, 0);
  combined.set(tsPayload, pngPrefix.length);

  const mockFetch: typeof fetch = async () =>
    new Response(combined, {
      status: 200,
      headers: { "content-type": "image/png", "content-length": String(combined.length) },
    });

  const result = await fetchValidatedSegment({
    url: "https://cdn.example/valid.image",
    headers: {},
    fetchFn: mockFetch,
    retryDelaysMs: [1],
  });

  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.equal(result.body.byteLength, tsPayload.length);
    assert.equal(result.body[0], 0x47);
  }
});

test("isThirdPartyPublicCdn matches googleusercontent and tiktok CDNs without matching origin-bound hosts", () => {
  assert.equal(
    isThirdPartyPublicCdn("https://lh3.googleusercontent.com/d/1UEURFHkJXYHDl0yEzoAPH5o-mmI9kD-T=d"),
    true,
  );
  assert.equal(
    isThirdPartyPublicCdn("https://v16-webapp.tiktokcdn.com/obj/tos/seg1.ts"),
    true,
  );
  assert.equal(
    isThirdPartyPublicCdn("https://o7.so279tk.cc/file/1/master.m3u8"),
    false,
  );
});

test("fetchValidatedSegment performs extended rate-limit retries on HTTP 429 and recovers on 3rd attempt", async () => {
  let calls = 0;
  const payload = new Uint8Array([0x47, 1, 2, 3]);
  const mockFetch: typeof fetch = async () => {
    calls++;
    if (calls <= 2) {
      return new Response("Too Many Requests", {
        status: 429,
        headers: { "retry-after": "0" },
      });
    }
    return new Response(payload, {
      status: 206,
      headers: { "content-length": "4", "content-range": "bytes 3112-3115/10000" },
    });
  };

  const result = await fetchValidatedSegment({
    url: "https://lh3.googleusercontent.com/d/1AJDBu7=d",
    headers: { range: "bytes=3112-3115" },
    fetchFn: mockFetch,
    onWarn: () => {},
  });

  assert.equal(calls, 3);
  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.deepEqual(result.body, payload);
  }
});

test("isOkRuCdn matches okcdn.ru, mycdn.me, and VK/OK video CDN hosts (vkuser.net) and isOkRuReferer matches ok.ru", () => {
  assert.equal(isOkRuCdn("https://vd41.okcdn.ru/video.ts?token=1"), true);
  assert.equal(isOkRuCdn("https://vd123.mycdn.me/seg-001.ts"), true);
  assert.equal(isOkRuCdn("https://okcdn.ru/master.m3u8"), true);
  assert.equal(isOkRuCdn("https://ok6-30.vkuser.net/video/HIGH00001.ts"), true);
  assert.equal(isOkRuCdn("https://vd1.vkuservideo.net/seg.ts"), true);
  assert.equal(isOkRuCdn("https://evil-okcdn.ru/seg.ts"), false);
  assert.equal(isOkRuCdn("https://cdn.example.com/seg.ts"), false);

  assert.equal(isOkRuReferer("https://ok.ru/"), true);
  assert.equal(isOkRuReferer("https://m.ok.ru/video/123"), true);
  assert.equal(isOkRuReferer("https://odnoklassniki.ru/"), true);
  assert.equal(isOkRuReferer("https://evil-ok.ru/"), false);
  assert.equal(isOkRuReferer("https://poseidonhd.com/"), false);
  assert.equal(isOkRuReferer(null), false);
});

test("fetchValidatedSegment streams immediately without buffering when streamDirectly is true and preserves Content-Length", async () => {
  const payload = new Uint8Array([0x47, 1, 2, 3, 4, 5, 6, 7]);
  const mockFetch: typeof fetch = async () =>
    new Response(payload, {
      status: 200,
      headers: {
        "content-type": "video/mp2t",
        "content-length": String(payload.byteLength),
      },
    });

  const result = await fetchValidatedSegment({
    url: "https://vd41.mycdn.me/seg-0001.ts",
    headers: {},
    fetchFn: mockFetch,
    streamDirectly: true,
  });

  assert.equal(result.kind, "stream");
  const init = buildSegmentResponseInit(result);
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("content-length"), String(payload.byteLength));
  if (result.kind === "stream") {
    const reader = result.stream.getReader();
    const firstChunk = await reader.read();
    assert.deepEqual(firstChunk.value, payload);
    await reader.cancel();
  }
});

test("fetchParallelRangeSegment probes first range, fetches remaining chunks in parallel (even with HTTP 200 + Content-Range like okcdn.ru), and reassembles exact bytes", async () => {
  const fullSegment = new Uint8Array(1_200_000);
  for (let i = 0; i < fullSegment.length; i++) {
    fullSegment[i] = i % 251;
  }

  const seenRanges: string[] = [];
  const mockFetch: typeof fetch = async (_input, init) => {
    const headersObj = (init?.headers ?? {}) as Record<string, string>;
    const range = headersObj.range || headersObj.Range || "";
    seenRanges.push(range);
    const match = range.match(/^bytes=(\d+)-(\d+)$/);
    assert.ok(match, `Expected valid Range header, got: ${range}`);
    const start = Number.parseInt(match[1], 10);
    const end = Math.min(fullSegment.length - 1, Number.parseInt(match[2], 10));
    const slice = fullSegment.subarray(start, end + 1);
    return new Response(slice, {
      status: 200, // okcdn.ru returns 200 with Content-Range
      headers: {
        "content-type": "video/mp2t",
        "content-length": String(slice.byteLength),
        "content-range": `bytes ${start}-${end}/${fullSegment.length}`,
      },
    });
  };

  const result = await fetchParallelRangeSegment({
    url: "https://vd196.okcdn.ru/video/HIGH00000.ts",
    headers: { referer: "https://ok.ru/" },
    fetchFn: mockFetch,
  });

  assert.ok(result);
  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.equal(result.status, 200);
    assert.equal(result.body.byteLength, fullSegment.byteLength);
    assert.deepEqual(result.body, fullSegment);
    assert.equal(result.headers.get("content-range"), null);
  }
  assert.ok(seenRanges.length >= 3, `Expected multi-range parallel fetch, saw: ${seenRanges.join(", ")}`);
});

test("fetchParallelRangeSegment returns null on chunk failure so caller can fall back to standard single-connection fetch", async () => {
  let callCount = 0;
  const mockFetch: typeof fetch = async () => {
    callCount++;
    if (callCount === 1) {
      return new Response(new Uint8Array(262_144), {
        status: 206,
        headers: {
          "content-range": "bytes 0-262143/1048576",
          "content-length": "262144",
        },
      });
    }
    return new Response("Server Error", { status: 503 });
  };

  const result = await fetchParallelRangeSegment({
    url: "https://vd196.okcdn.ru/video/HIGH00000.ts",
    headers: {},
    fetchFn: mockFetch,
    onWarn: () => {},
  });

  assert.equal(result === null, true);
});

test("fetchValidatedSegment with streamLargePlainVideo streams >=256KB video/mp2t immediately while still buffering disguised image segments", async () => {
  const bigVideo = new Uint8Array(300 * 1024);
  bigVideo[0] = 0x47;
  const streamResult = await fetchValidatedSegment({
    url: "https://cdn-centaurus.example/seg-3-v1-a1.ts",
    headers: {},
    streamLargePlainVideo: true,
    fetchFn: async () =>
      new Response(bigVideo, {
        status: 200,
        headers: {
          "content-type": "video/MP2T",
          "content-length": String(bigVideo.byteLength),
        },
      }),
  });
  assert.equal(streamResult.kind, "stream");

  const hollowPng = new Uint8Array(70);
  hollowPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const disguisedResult = await fetchValidatedSegment({
    url: "https://cdn.example/hollow.png",
    headers: {},
    streamLargePlainVideo: true,
    retryDelaysMs: [1],
    onWarn: () => {},
    fetchFn: async () =>
      new Response(hollowPng, {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(hollowPng.byteLength),
        },
      }),
  });
  assert.equal(disguisedResult.kind, "upstream-error");
});

test("fetchParallelRangeSegment resolves full size via HEAD when upstream returns 206 without Content-Range (e.g. ok6-3.vkuser.net) instead of truncating at 256KB", async () => {
  const fullSegment = new Uint8Array(424_316);
  for (let i = 0; i < fullSegment.length; i++) {
    fullSegment[i] = (i * 13 + 7) % 256;
  }

  let headCalls = 0;
  const mockFetch: typeof fetch = async (_input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "HEAD") {
      headCalls++;
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": "video/MP2T",
          "content-length": String(fullSegment.byteLength),
          "accept-ranges": "bytes",
        },
      });
    }

    const headersObj = (init?.headers ?? {}) as Record<string, string>;
    const range = headersObj.range || headersObj.Range || "";
    const match = range.match(/^bytes=(\d+)-(\d+)$/);
    assert.ok(match, `Expected Range header, got: ${range}`);
    const start = Number.parseInt(match[1], 10);
    const end = Math.min(fullSegment.length - 1, Number.parseInt(match[2], 10));
    const slice = fullSegment.subarray(start, end + 1);
    // Simulate ok6-3.vkuser.net: HTTP 206 with Content-Length of the slice and NO Content-Range header
    return new Response(slice, {
      status: 206,
      headers: {
        "content-type": "video/MP2T",
        "content-length": String(slice.byteLength),
        "accept-ranges": "bytes",
      },
    });
  };

  const result = await fetchParallelRangeSegment({
    url: "https://ok6-3.vkuser.net/video/LOW00004.ts",
    headers: { referer: "https://ok.ru/" },
    fetchFn: mockFetch,
  });

  assert.equal(headCalls, 1);
  assert.ok(result);
  assert.equal(result.kind, "buffered");
  if (result.kind === "buffered") {
    assert.equal(result.body.byteLength, fullSegment.byteLength);
    assert.deepEqual(result.body, fullSegment);
  }
});

test("fetchParallelRangeSegment returns null instead of truncated 256KB chunk when 206 omits Content-Range and HEAD fails", async () => {
  const probeChunk = new Uint8Array(262_144).fill(0x47);
  const mockFetch: typeof fetch = async (_input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "HEAD") {
      return new Response(null, { status: 405 });
    }
    return new Response(probeChunk, {
      status: 206,
      headers: {
        "content-type": "video/MP2T",
        "content-length": String(probeChunk.byteLength),
      },
    });
  };

  const result = await fetchParallelRangeSegment({
    url: "https://ok6-3.vkuser.net/video/LOW00005.ts",
    headers: { referer: "https://ok.ru/" },
    fetchFn: mockFetch,
  });

  assert.equal(result === null, true);
});
