import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clearSegmentCache,
  configureHlsInstance,
  createConcurrentFragmentLoader,
  createDeadSegmentRecoveryController,
  findAlternateVariantFragmentUrls,
  isCompleteSegmentResponse,
  isOkRuProxiedUrl,
  MAX_CONSECUTIVE_SEGMENT_SKIPS,
  OKRU_ABR_HLS_CONFIG,
  pickFastStartLevelIndex,
  prefetchSegment,
  registerLevelFragments,
  resolveLoaderTimeoutMs,
  SEGMENT_SKIP_OFFSET_SEC,
} from "@/utils/hls-concurrent-loader";

test("isCompleteSegmentResponse rejects 0-byte bodies and Content-Length mismatches, but allows compressed responses", () => {
  assert.equal(isCompleteSegmentResponse({ headers: new Headers() }, 0), false);
  assert.equal(isCompleteSegmentResponse({ headers: new Headers() }, 10), true);
  assert.equal(
    isCompleteSegmentResponse({ headers: new Headers({ "content-length": "100" }) }, 40),
    false,
  );
  assert.equal(
    isCompleteSegmentResponse({ headers: new Headers({ "content-length": "100" }) }, 100),
    true,
  );
  assert.equal(
    isCompleteSegmentResponse(
      { headers: new Headers({ "content-length": "45", "content-encoding": "gzip" }) },
      400,
    ),
    true,
  );
});

test("resolveLoaderTimeoutMs reads hls.js loadPolicy.maxLoadTimeMs, legacy nested default, or timeout", () => {
  assert.equal(
    resolveLoaderTimeoutMs({ loadPolicy: { maxLoadTimeMs: 9000 } }),
    9000,
  );
  assert.equal(
    resolveLoaderTimeoutMs({ loadPolicy: { default: { maxLoadTimeMs: 12000 } } }),
    12000,
  );
  assert.equal(resolveLoaderTimeoutMs({ timeout: 15000 }), 15000);
  assert.equal(resolveLoaderTimeoutMs(undefined), 35000);
});

test("ConcurrentFragmentLoader calls onError instead of onSuccess for truncated response", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(new Uint8Array([1, 2]), {
      status: 200,
      headers: { "content-length": "10" },
    });

  try {
    const LoaderClass = createConcurrentFragmentLoader();
    const loader = new LoaderClass();

    const outcome = await new Promise<{ type: "success" | "error"; text?: string }>((resolve) => {
      loader.load(
        { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Ftrunc-test.ts" },
        {},
        {
          onSuccess: () => resolve({ type: "success" }),
          onError: (err: { text?: string }) => resolve({ type: "error", text: err?.text }),
          onTimeout: () => resolve({ type: "error", text: "timeout" }),
        },
      );
    });

    assert.equal(outcome.type, "error");
    assert.match(outcome.text ?? "", /Incomplete segment/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ConcurrentFragmentLoader calls onTimeout when fetch exceeds configured timeout", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });

  try {
    const LoaderClass = createConcurrentFragmentLoader();
    const loader = new LoaderClass();

    const timedOut = await new Promise<boolean>((resolve) => {
      loader.load(
        { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Ftimeout-test.ts" },
        { loadPolicy: { default: { maxLoadTimeMs: 30 } } },
        {
          onSuccess: () => resolve(false),
          onError: () => resolve(false),
          onTimeout: () => resolve(true),
        },
      );
    });

    assert.equal(timedOut, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("prefetchSegment does not cache truncated responses", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(new Uint8Array([1, 2]), {
        status: 200,
        headers: { "content-length": "10" },
      });
    }
    return new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { "content-length": "4" },
    });
  };

  try {
    const url = "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Fprefetch-trunc.ts";
    prefetchSegment(url);
    await new Promise((r) => setTimeout(r, 20));

    const LoaderClass = createConcurrentFragmentLoader();
    const loader = new LoaderClass();
    const loadedBytes = await new Promise<number>((resolve, reject) => {
      loader.load(
        { url },
        {},
        {
          onSuccess: (res: { data: ArrayBuffer }) => resolve(res.data.byteLength),
          onError: (err: unknown) => reject(err),
        },
      );
    });

    assert.equal(calls, 2);
    assert.equal(loadedBytes, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ConcurrentFragmentLoader calls onTimeout when joining a stalled pending prefetch", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });

  try {
    const url = "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Fstalled-prefetch.ts";
    prefetchSegment(url);

    const LoaderClass = createConcurrentFragmentLoader();
    const loader = new LoaderClass();

    const timedOut = await new Promise<boolean>((resolve) => {
      loader.load(
        { url },
        { loadPolicy: { maxLoadTimeMs: 35 } },
        {
          onSuccess: () => resolve(false),
          onError: () => resolve(false),
          onTimeout: () => resolve(true),
        },
      );
    });

    assert.equal(timedOut, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ConcurrentFragmentLoader falls back to alternate level fragment URL for the same sn when primary fails", async () => {
  const originalFetch = globalThis.fetch;
  clearSegmentCache();
  registerLevelFragments(0, [
    { sn: 5, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F480p%2Fseg5.ts" },
  ]);
  registerLevelFragments(1, [
    { sn: 5, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F720p%2Fseg5.ts" },
  ]);
  registerLevelFragments(2, [
    { sn: 5, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F1080p%2Fseg5.ts" },
  ]);

  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    const reqUrl = String(input);
    requestedUrls.push(reqUrl);
    if (reqUrl.includes("1080p")) {
      return new Response("bad gateway", { status: 502 });
    }
    if (reqUrl.includes("720p")) {
      return new Response(new Uint8Array([0x47, 0x40, 0x00, 0x10]), {
        status: 200,
        headers: { "content-length": "4" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  try {
    assert.deepEqual(findAlternateVariantFragmentUrls(2, 5), [
      "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F720p%2Fseg5.ts",
      "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F480p%2Fseg5.ts",
    ]);
    // Missing sn in alternate variants never throws
    assert.deepEqual(findAlternateVariantFragmentUrls(2, 999), []);

    const LoaderClass = createConcurrentFragmentLoader();
    const loader = new LoaderClass();
    const outcome = await new Promise<{ type: "success" | "error"; bytes?: number }>((resolve) => {
      loader.load(
        {
          url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2F1080p%2Fseg5.ts",
          frag: { sn: 5, level: 2 },
        },
        {},
        {
          onSuccess: (res: { data: ArrayBuffer }) =>
            resolve({ type: "success", bytes: res.data.byteLength }),
          onError: () => resolve({ type: "error" }),
        },
      );
    });

    assert.equal(outcome.type, "success");
    assert.equal(outcome.bytes, 4);
    assert.equal(requestedUrls.length, 2);
  } finally {
    clearSegmentCache();
    globalThis.fetch = originalFetch;
  }
});

test("createDeadSegmentRecoveryController skips isolated dead segment, deduplicates same sn, resets on load, and stops after 3 consecutive skips or near EOF", () => {
  assert.equal(MAX_CONSECUTIVE_SEGMENT_SKIPS, 3);
  assert.equal(SEGMENT_SKIP_OFFSET_SEC, 0.15);

  const recovery = createDeadSegmentRecoveryController();
  const startLoads: number[] = [];
  const media = { currentTime: 20, duration: 600 };
  const fakeInstance = {
    media,
    startLoad: (pos?: number) => {
      if (typeof pos === "number") startLoads.push(pos);
    },
  };

  // 1st dead segment (sn=5, start=20, duration=4) -> skip to 24.15
  const skipped1 = recovery.handleFragError(fakeInstance, {
    fatal: true,
    details: "fragLoadError",
    frag: { sn: 5, level: 0, start: 20, duration: 4 },
  });
  assert.equal(skipped1, true);
  assert.ok(Math.abs(media.currentTime - 24.15) < 0.001);
  assert.equal(startLoads.length, 1);
  assert.equal(recovery.getConsecutiveSkips(), 1);

  // Duplicate fatal error for same sn=5 does NOT increment breaker, re-arms startLoad at target
  const dup = recovery.handleFragError(fakeInstance, {
    fatal: true,
    details: "fragLoadError",
    frag: { sn: 5, level: 0, start: 20, duration: 4 },
  });
  assert.equal(dup, true);
  assert.equal(startLoads.length, 2);
  assert.ok(Math.abs(startLoads[1] - 24.15) < 0.001);
  assert.equal(recovery.getConsecutiveSkips(), 1);

  // Successful fragment load resets consecutive counter
  recovery.recordFragLoaded(6);
  assert.equal(recovery.getConsecutiveSkips(), 0);

  // 3 consecutive distinct dead segments at playhead allowed; 4th trips circuit breaker
  media.currentTime = 40;
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 10, level: 0, start: 40, duration: 4 },
    }),
    true,
  );
  media.currentTime = 44;
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 11, level: 0, start: 44, duration: 4 },
    }),
    true,
  );
  media.currentTime = 48;
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 12, level: 0, start: 48, duration: 4 },
    }),
    true,
  );
  media.currentTime = 52;
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 13, level: 0, start: 52, duration: 4 },
    }),
    false,
  );

  // Near-EOF guard: never seek past duration - 0.25s
  recovery.recordFragLoaded(14);
  media.currentTime = 596;
  const eofSkipped = recovery.handleFragError(fakeInstance, {
    fatal: true,
    details: "fragLoadError",
    frag: { sn: 149, level: 0, start: 596, duration: 4 },
  });
  assert.equal(eofSkipped, false);
});

test("dead-segment recovery skips BEFORE fatal error (on 2nd non-fatal retry), ignores audio/older sn resets, and clears levelFragmentsMap on new video", () => {
  const recovery = createDeadSegmentRecoveryController();
  const startLoads: number[] = [];
  const media = { currentTime: 20, duration: 600 };
  const fakeInstance = {
    media,
    startLoad: (pos?: number) => {
      if (typeof pos === "number") startLoads.push(pos);
    },
  };

  // 1st non-fatal attempt for sn=5: let hls.js retry once
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadError",
      frag: { sn: 5, type: "main", level: 0, start: 20, duration: 4 },
    }),
    false,
  );
  assert.equal(recovery.getConsecutiveSkips(), 0);

  // 2nd non-fatal attempt for sn=5: skip BEFORE fatal so Vidstack never tears down the player
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadError",
      frag: { sn: 5, type: "main", level: 0, start: 20, duration: 4 },
    }),
    true,
  );
  assert.equal(recovery.getConsecutiveSkips(), 1);
  assert.ok(Math.abs(media.currentTime - 24.15) < 0.001);

  // Audio track or older sn (< 5) must NOT reset consecutiveSkips
  recovery.recordFragLoaded(10, "audio");
  assert.equal(recovery.getConsecutiveSkips(), 1);
  recovery.recordFragLoaded(4, "main");
  assert.equal(recovery.getConsecutiveSkips(), 1);

  // Main track with sn > 5 DOES reset consecutiveSkips
  recovery.recordFragLoaded(6, "main");
  assert.equal(recovery.getConsecutiveSkips(), 0);
});

test("dead-segment recovery triggers onDegradedStream on 2nd dead segment even when non-consecutive", () => {
  let degradedCalls = 0;
  const recovery = createDeadSegmentRecoveryController({
    onDegradedStream: () => {
      degradedCalls += 1;
    },
  });
  const media = { currentTime: 20, duration: 600 };
  const fakeInstance = { media, startLoad: () => {} };

  // 1st dead segment -> skip once
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 5, type: "main", level: 0, start: 20, duration: 4 },
    }),
    true,
  );
  assert.equal(degradedCalls, 0);

  // Healthy segment plays in between
  recovery.recordFragLoaded(6, "main");

  // 2nd dead segment later in episode at playhead -> switch to fallback server instead of skipping again
  media.currentTime = 80;
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 20, type: "main", level: 0, start: 80, duration: 4 },
    }),
    true,
  );
  assert.equal(degradedCalls, 1);
});

test("createDeadSegmentRecoveryController never skips scenes on slow CDN fragLoadTimeOut and retries same segment instead", () => {
  const recovery = createDeadSegmentRecoveryController();
  const startLoads: Array<number | undefined> = [];
  const media = { currentTime: 20, duration: 4590 };
  const fakeInstance = {
    media,
    startLoad: (pos?: number) => {
      startLoads.push(pos);
    },
  };

  // Non-fatal timeouts never skip
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadTimeOut",
      frag: { sn: 2, type: "main", level: 0, start: 20, duration: 10 },
    }),
    false,
  );
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadTimeOut",
      frag: { sn: 2, type: "main", level: 0, start: 20, duration: 10 },
    }),
    false,
  );
  assert.equal(media.currentTime, 20);

  // Fatal timeout retries the SAME segment (start=20) instead of skipping to 30.15
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadTimeOut",
      frag: { sn: 2, type: "main", level: 0, start: 20, duration: 10 },
    }),
    true,
  );
  assert.equal(media.currentTime, 20);
  assert.deepEqual(startLoads, [20]);
  assert.equal(recovery.getConsecutiveSkips(), 0);
});

test("createDeadSegmentRecoveryController never jumps media.currentTime ahead on future read-ahead segment errors and never seeks backwards on past segments", () => {
  const recovery = createDeadSegmentRecoveryController();
  const startLoads: Array<number | undefined> = [];
  const media = { currentTime: 60, duration: 5400 };
  const fakeInstance = {
    media,
    startLoad: (pos?: number) => {
      startLoads.push(pos);
    },
  };

  // Non-fatal errors on a future read-ahead segment (start=150 while watching 60s) must NEVER jump playhead
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadTimeOut",
      frag: { sn: 15, type: "main", level: 0, start: 150, duration: 10 },
    }),
    false,
  );
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadTimeOut",
      frag: { sn: 15, type: "main", level: 0, start: 150, duration: 10 },
    }),
    false,
  );
  assert.equal(media.currentTime, 60);
  assert.equal(recovery.getConsecutiveSkips(), 0);

  // Fatal error on a future read-ahead segment restarts loading at frag.start WITHOUT jumping media.currentTime
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadTimeOut",
      frag: { sn: 15, type: "main", level: 0, start: 150, duration: 10 },
    }),
    true,
  );
  assert.equal(media.currentTime, 60);
  assert.deepEqual(startLoads, [150]);
  assert.equal(recovery.getConsecutiveSkips(), 0);

  // Already-played segment (start=20, dur=10 -> end=30 while watching 60s) must be ignored
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 2, type: "main", level: 0, start: 20, duration: 10 },
    }),
    false,
  );
  assert.equal(media.currentTime, 60);
});

test("configureHlsInstance prefetches audio track fragments instead of main video fragments when frag.type is audio", async () => {
  const originalFetch = globalThis.fetch;
  clearSegmentCache();
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    return new Response(new Uint8Array([0x47, 1, 2, 3]), {
      status: 206,
      headers: { "content-length": "4" },
    });
  };

  try {
    const handlers = new Map<string, (event: unknown, data: unknown) => void>();
    const fakeInstance = {
      levels: [
        {
          details: {
            fragments: [
              { sn: 1, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.test%2Fvideo-1.ts" },
              { sn: 2, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.test%2Fvideo-2.ts" },
            ],
          },
        },
      ],
      on(event: string, cb: (event: unknown, data: unknown) => void) {
        handlers.set(event, cb);
      },
    };

    configureHlsInstance({ instance: fakeInstance });

    const onFragLoading = handlers.get("hlsFragLoading");
    assert.ok(onFragLoading);
    onFragLoading("hlsFragLoading", {
      frag: {
        sn: 1,
        type: "audio",
        level: 0,
        levelDetails: {
          fragments: [
            { sn: 1, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.test%2Faudio-1.ts" },
            { sn: 2, url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.test%2Faudio-2.ts" },
          ],
        },
      },
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(requestedUrls, [
      "/api/video/m3u8?url=https%3A%2F%2Fcdn.test%2Faudio-2.ts",
    ]);
  } finally {
    clearSegmentCache();
    globalThis.fetch = originalFetch;
  }
});

test("createDeadSegmentRecoveryController restarts loading on fatal audio fragLoadError instead of letting audio stall permanently", () => {
  const recovery = createDeadSegmentRecoveryController();
  const startLoads: Array<number | undefined> = [];
  const media = { currentTime: 45, duration: 1400 };
  const fakeInstance = {
    media,
    startLoad: (pos?: number) => {
      startLoads.push(pos);
    },
  };

  // Non-fatal audio error lets hls.js run its normal retry
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: false,
      details: "fragLoadError",
      frag: { sn: 26, type: "audio", level: 0, start: 130, duration: 5 },
    }),
    false,
  );
  assert.equal(startLoads.length, 0);

  // Fatal audio error calls startLoad() so AudioStreamController exits State.ERROR without jumping video playhead
  assert.equal(
    recovery.handleFragError(fakeInstance, {
      fatal: true,
      details: "fragLoadError",
      frag: { sn: 26, type: "audio", level: 0, start: 130, duration: 5 },
    }),
    true,
  );
  assert.equal(startLoads.length, 1);
  assert.equal(media.currentTime, 45);
});

test("isOkRuProxiedUrl detects direct and /api/video/m3u8-proxied OK.ru CDN URLs including vkuser.net and ok.ru referer", () => {
  assert.equal(
    isOkRuProxiedUrl(
      "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fvideo.m3u8%3Fsig%3D1&referer=https%3A%2F%2Fok.ru%2F",
    ),
    true,
  );
  assert.equal(
    isOkRuProxiedUrl(
      "/api/video/m3u8?url=https%3A%2F%2Fvd77.mycdn.me%2Fseg0.ts",
    ),
    true,
  );
  assert.equal(
    isOkRuProxiedUrl(
      "/api/video/m3u8?url=https%3A%2F%2Fok6-30.vkuser.net%2Fvideo%2FHIGH00001.ts",
    ),
    true,
  );
  assert.equal(
    isOkRuProxiedUrl(
      "/api/video/m3u8?url=https%3A%2F%2Ffuture-cdn.example%2Fvideo.m3u8&referer=https%3A%2F%2Fok.ru%2F",
    ),
    true,
  );
  assert.equal(
    isOkRuProxiedUrl("https://vd482.okcdn.ru/video.m3u8"),
    true,
  );
  assert.equal(
    isOkRuProxiedUrl(
      "/api/video/m3u8?url=https%3A%2F%2Fcdn.example.com%2Fmaster.m3u8",
    ),
    false,
  );
});

test("pickFastStartLevelIndex picks the lowest level >= 440p (e.g. 448p/480p) and falls back to highest available when all are < 440p", () => {
  assert.equal(
    pickFastStartLevelIndex([
      { height: 134, bitrate: 213_000 },
      { height: 224, bitrate: 444_000 },
      { height: 336, bitrate: 902_000 },
      { height: 448, bitrate: 1_217_000 },
      { height: 672, bitrate: 2_595_000 },
    ]),
    3,
  );

  // Unsorted levels: picks 480p (lowest >= 440p)
  assert.equal(
    pickFastStartLevelIndex([
      { height: 1080, bitrate: 5_000_000 },
      { height: 480, bitrate: 1_200_000 },
      { height: 720, bitrate: 2_500_000 },
    ]),
    1,
  );

  // Only low levels (< 440p): picks highest available
  assert.equal(
    pickFastStartLevelIndex([
      { height: 240, bitrate: 370_000 },
      { height: 360, bitrate: 750_000 },
      { height: 144, bitrate: 180_000 },
    ]),
    1,
  );
});

test("configureHlsInstance with fastStart sets startLevel without touching nextLoadLevel (avoiding hls.js invalid level idx error), blocks prefetch before first fragment loads, and limits prefetch to 1 ahead afterwards", async () => {
  const originalFetch = globalThis.fetch;
  clearSegmentCache();
  const requestedUrls: string[] = [];
  globalThis.fetch = async (input) => {
    requestedUrls.push(String(input));
    return new Response(new Uint8Array([0x47, 1, 2, 3]), {
      status: 200,
      headers: { "content-length": "4" },
    });
  };

  try {
    const handlers = new Map<string, (event: unknown, data: unknown) => void>();
    const fragments = [
      { sn: 0, url: "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fseg0.ts" },
      { sn: 1, url: "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fseg1.ts" },
      { sn: 2, url: "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fseg2.ts" },
      { sn: 3, url: "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fseg3.ts" },
    ];
    const nextLoadLevelAssignments: number[] = [];
    const fakeInstance = {
      levels: [
        { height: 224, bitrate: 444_000, details: { fragments } },
        { height: 336, bitrate: 902_000, details: { fragments } },
        { height: 448, bitrate: 1_217_000, details: { fragments } },
        { height: 672, bitrate: 2_595_000, details: { fragments } },
      ],
      autoLevelCapping: 0,
      startLevel: -1,
      get nextLoadLevel() {
        return nextLoadLevelAssignments[nextLoadLevelAssignments.length - 1] ?? -1;
      },
      set nextLoadLevel(val: number) {
        if (val < 0 || val >= this.levels.length) {
          throw new Error("invalid level idx");
        }
        nextLoadLevelAssignments.push(val);
      },
      currentLevel: -1,
      loadLevel: -1,
      on(event: string, cb: (event: unknown, data: unknown) => void) {
        handlers.set(event, cb);
      },
    };

    configureHlsInstance({ instance: fakeInstance }, { fastStart: true });

    handlers.get("hlsManifestParsed")?.("hlsManifestParsed", {});
    assert.equal(fakeInstance.startLevel, 2, "Must start on 448p+ crisp level");
    assert.deepEqual(
      nextLoadLevelAssignments,
      [],
      "Must NOT assign nextLoadLevel during hlsManifestParsed",
    );
    assert.equal(fakeInstance.autoLevelCapping, -1);

    // Before first fragment completes: zero prefetches fired
    handlers.get("hlsFragLoading")?.("hlsFragLoading", {
      frag: { sn: 0, type: "main", level: 1, levelDetails: { fragments } },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(requestedUrls, []);

    // Once first main fragment finishes loading: keeps ABR automatic (never locks nextLoadLevel) and allows 1-ahead prefetch
    handlers.get("hlsFragLoaded")?.("hlsFragLoaded", {
      frag: { sn: 0, type: "main", level: 1 },
    });
    assert.deepEqual(
      nextLoadLevelAssignments,
      [],
      "Must keep ABR fully automatic so hls.js adapts smoothly between 336p, 448p, and 720p based on measured bandwidth",
    );

    handlers.get("hlsFragLoading")?.("hlsFragLoading", {
      frag: { sn: 1, type: "main", level: 1, levelDetails: { fragments } },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.deepEqual(requestedUrls, [
      "/api/video/m3u8?url=https%3A%2F%2Fvd482.okcdn.ru%2Fseg2.ts",
    ]);

    // Quality-prioritized ABR tuning for OK.ru starts at ~3.5 Mbps and avoids viewport down-capping
    assert.ok(OKRU_ABR_HLS_CONFIG.abrEwmaDefaultEstimate >= 3_000_000);
    assert.ok(OKRU_ABR_HLS_CONFIG.abrBandWidthUpFactor >= 0.85);
    assert.equal(OKRU_ABR_HLS_CONFIG.capLevelToPlayerSize, false);
    assert.ok(OKRU_ABR_HLS_CONFIG.abrEwmaSlowVoD <= 5);
    assert.equal(OKRU_ABR_HLS_CONFIG.startFragPrefetch, false);
  } finally {
    clearSegmentCache();
    globalThis.fetch = originalFetch;
  }
});
