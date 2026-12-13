import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createConcurrentFragmentLoader,
  isCompleteSegmentResponse,
  prefetchSegment,
  resolveLoaderTimeoutMs,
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
  assert.equal(resolveLoaderTimeoutMs(undefined), 20000);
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
