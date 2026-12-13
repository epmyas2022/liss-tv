# HLS Segment Integrity & Silent-Skip Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate silent ~10s HLS segment skips on Megadede by validating complete segment bodies and retrying mid-stream cuts inside `/api/video/m3u8`, and rejecting empty/truncated responses in `hls-concurrent-loader.ts`, without degrading playback fluidity.

**Architecture:** Extract a testable segment-fetching and integrity-validation helper (`utils/m3u8-segment.ts`) used by `app/api/video/m3u8/route.ts` so every normal HLS segment (≤ 25 MB) is read completely, verified against `Content-Length` and non-empty checks, and retried with a fresh socket if cut mid-transfer. Harden `utils/hls-concurrent-loader.ts` to reject 0-byte/truncated payloads and enforce load timeouts while keeping `PREFETCH_AHEAD_COUNT = 3` untouched.

**Tech Stack:** Next.js 16 App Router, TypeScript (strict), Undici/Fetch API, Node.js native test runner (`node:test` + `node:assert/strict`).

**Spec:** `docs/superpowers/specs/2026-12-12-hls-segment-integrity-design.md`

## Global Constraints

- Preserve `PREFETCH_AHEAD_COUNT = 3` and player buffer settings (`maxBufferLength`, etc.) so playback fluidity is untouched.
- Buffer segments up to `MAX_BUFFERED_SEGMENT_BYTES = 25 * 1024 * 1024` (25 MB); stream larger payloads without `immutable` and propagate `ctrl.error(err)` on read failure.
- Return `Cache-Control: public, max-age=86400, immutable` and `Content-Length` ONLY for verified complete buffered segments; return `Cache-Control: no-store` on all error/aborted responses (`502`, `403`/`404`, `499`).
- Strict TypeScript (`AGENTS.md`): no `any` in new code, explicit error handling, no empty `catch` blocks in new logic.
- Run `npm test` and `npm run lint` before completing.

## Review Focus

- Upstream sends `200 OK` with `Content-Length: 1000` but closes stream cleanly after 400 bytes → treated as truncated, logged with `warn`, retried, and never cached as `immutable` (pinned in Task 1).
- Upstream sends `200 OK` with `0` bytes and no `Content-Length` → rejected as empty, retried, returns `502` + `Cache-Control: no-store` if persistent (pinned in Task 1 & Task 2).
- Upstream sends `200 OK` headers then stalls mid-body → `bodyTimeoutMs` aborts read and triggers retry on a fresh socket (pinned in Task 1).
- Client aborts request (`req.signal` aborted) during body read or retry wait → stops immediately with `{ kind: "aborted" }` / `499` without further retries (pinned in Task 1).
- Upstream returns non-transient `403` or `404` → does not retry and responds with `Cache-Control: no-store` (pinned in Task 1 & Task 2).

---

### Task 1: Segment Integrity & Mid-Stream Retry Helper

**Files:**
- Create: `utils/m3u8-segment.ts`
- Test: `tests/utils/m3u8-segment.test.ts`

**Interfaces:**
- Consumes: standard Web Fetch `Response`, `Headers`, `AbortSignal`, `ReadableStream`.
- Produces:
  - `export const MAX_BUFFERED_SEGMENT_BYTES = 25 * 1024 * 1024;`
  - `export const SEGMENT_CONNECT_TIMEOUT_MS = 15_000;`
  - `export const SEGMENT_BODY_TIMEOUT_MS = 25_000;`
  - `export const SEGMENT_RETRY_DELAYS_MS = [350, 800, 1500, 2400] as const;`
  - `export type SegmentFetchResult = { kind: "buffered"; status: number; body: Uint8Array; headers: Headers } | { kind: "stream"; status: number; stream: ReadableStream<Uint8Array>; headers: Headers } | { kind: "upstream-error"; status: number } | { kind: "aborted" } | { kind: "failed"; errorMessage: string };`
  - `export interface FetchValidatedSegmentOptions { url: string; headers: Record<string, string>; signal?: AbortSignal; fetchFn?: typeof fetch; dispatcher?: unknown; retryDelaysMs?: readonly number[]; connectTimeoutMs?: number; bodyTimeoutMs?: number; maxBufferedBytes?: number; onWarn?: (message: string) => void; }`
  - `export function parseContentLength(value: string | null): number | null`
  - `export function fetchValidatedSegment(options: FetchValidatedSegmentOptions): Promise<SegmentFetchResult>`

- [ ] **Step 1: Write the failing unit tests in `tests/utils/m3u8-segment.test.ts`**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchValidatedSegment, parseContentLength } from "@/utils/m3u8-segment";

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
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/utils/m3u8-segment.test.ts`
Expected: FAIL with module not found (`@/utils/m3u8-segment`).

- [ ] **Step 3: Implement `utils/m3u8-segment.ts`**

Implement `parseContentLength`, `readBufferedBody`, `createErrorPropagatingStream`, and `fetchValidatedSegment` with:
- Retry loop over `retryDelaysMs` (attempt `0 .. retryDelaysMs.length`), checking `signal?.aborted` before each attempt and during retry delay.
- `connectTimeoutMs` (default 15_000) for initial `fetchFn(...)`; once headers arrive, clear connect timer and start `bodyTimeoutMs` (default 25_000) for reading the body.
- On retry attempts (`attempt > 0`), add `connection: "close"` header and omit `dispatcher` to avoid reusing poisoned keep-alive sockets.
- For transient HTTP statuses (`>= 500`, `429`, `408`), cancel body, call `onWarn`, and retry.
- For non-transient non-OK statuses (`!res.ok && res.status !== 206`), return `{ kind: "upstream-error", status: res.status }`.
- If `expectedLength !== null && expectedLength > maxBufferedBytes`, return `{ kind: "stream", status: res.status, stream: createErrorPropagatingStream(res.body), headers: res.headers }` (where `pull` calls `ctrl.error(err)` on read errors instead of `ctrl.close()`).
- Otherwise read all chunks into a single `Uint8Array` (tracking total bytes; if exceeding `maxBufferedBytes`, cancel reader and throw). Validate `totalBytes > 0` and `(expectedLength === null || totalBytes === expectedLength)`. On mismatch or read error, call `onWarn` with `Incomplete segment ...` and continue retry loop.
- Return `{ kind: "buffered", status: res.status, body, headers: res.headers }` on success, or `{ kind: "failed", errorMessage }` after exhausting retries.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import ./tests/register.mjs --test tests/utils/m3u8-segment.test.ts`
Expected: PASS (all 7 tests).

- [ ] **Step 5: Commit**

```bash
git add utils/m3u8-segment.ts tests/utils/m3u8-segment.test.ts
git commit -m "feat(m3u8): add segment integrity validation and mid-stream retry helper"
```

---

### Task 2: Wire Validated Segment Fetching into `/api/video/m3u8` Route

**Files:**
- Modify: `app/api/video/m3u8/route.ts:211-371`
- Test: `tests/m3u8-route-headers.test.ts`

**Interfaces:**
- Consumes: `fetchValidatedSegment` and `SegmentFetchResult` from `@/utils/m3u8-segment`.
- Produces: exported pure helper `buildSegmentResponse(result: SegmentFetchResult): NextResponse` in `app/api/video/m3u8/route.ts` (or in `utils/m3u8-segment.ts` if Next.js route export rules disallow extra exports in `route.ts` — Next.js App Router forbids non-HTTP-method exports in `route.ts`, so place `buildSegmentHeaders` / response builder helper in `utils/m3u8-segment.ts` and call it from `app/api/video/m3u8/route.ts`!).

> Note: Next.js App Router type-checks `route.ts` and rejects arbitrary named exports other than `GET`, `POST`, etc. Therefore `buildSegmentHeaders(result)` MUST live in `utils/m3u8-segment.ts`, NOT as an export of `app/api/video/m3u8/route.ts`.

- [ ] **Step 1: Add failing header-builder tests to `tests/m3u8-route-headers.test.ts`**

Add tests for `buildSegmentResponseInit(result: SegmentFetchResult)` from `@/utils/m3u8-segment`:
- `buffered` result → `status` (`200` if `206` without `content-range`, else `result.status`), `Cache-Control: public, max-age=86400, immutable`, `Content-Length: String(body.byteLength)`, `Access-Control-Allow-Origin: *`, `Content-Type: video/mp2t` fallback.
- `stream` result → `Cache-Control: no-store`, NO `Content-Length` header.
- `upstream-error` (e.g. `404`) → `status: 404`, `Cache-Control: no-store`.
- `failed` → `status: 502`, `Cache-Control: no-store`.
- `aborted` → `status: 499`, `Cache-Control: no-store`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/m3u8-route-headers.test.ts`
Expected: FAIL (`buildSegmentResponseInit` not exported).

- [ ] **Step 3: Add `buildSegmentResponseInit` in `utils/m3u8-segment.ts` and wire `fetchValidatedSegment` into `app/api/video/m3u8/route.ts`**

- In `utils/m3u8-segment.ts`, export `buildSegmentResponseInit(result: SegmentFetchResult): { status: number; headers: Headers }`.
- In `app/api/video/m3u8/route.ts`, replace lines 211–355 with a call to `fetchValidatedSegment({ url, headers: segmentHeaders, signal: req.signal, dispatcher: segmentAgent })` and build the `NextResponse` using `buildSegmentResponseInit(result)`:
  - `buffered`: `new NextResponse(Buffer.from(result.body), init)`
  - `stream`: `new NextResponse(result.stream, init)`
  - `upstream-error` / `aborted`: `new NextResponse(null, init)`
  - `failed`: `NextResponse.json({ error: "Failed to fetch upstream segment after retries", details: result.errorMessage }, init)`
- Also add `Cache-Control: no-store` to the outer `catch` error responses (`499` and `502`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --import ./tests/register.mjs --test tests/m3u8-route-headers.test.ts tests/utils/m3u8-segment.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add utils/m3u8-segment.ts app/api/video/m3u8/route.ts tests/m3u8-route-headers.test.ts
git commit -m "fix(m3u8): validate full segment integrity and retry mid-stream cuts in proxy"
```

---

### Task 3: Harden `hls-concurrent-loader.ts` Against Empty/Truncated & Stalled Segments

**Files:**
- Modify: `utils/hls-concurrent-loader.ts:194-231,339-475`
- Test: `tests/utils/hls-concurrent-loader.test.ts`

**Interfaces:**
- Consumes: `parseContentLength` from `@/utils/m3u8-segment` (or local `parseExpectedLength` if keeping client bundle clean — `utils/m3u8-segment.ts` is pure Web APIs, so importing `parseContentLength` is browser-safe).
- Produces:
  - `export function isCompleteSegmentResponse(res: Pick<Response, "headers">, byteLength: number): boolean`
  - `export function resolveLoaderTimeoutMs(config: unknown): number` (defaults to `20_000`)
  - Updated `prefetchSegment` and `ConcurrentFragmentLoader.executeNormalFetch` preserving `PREFETCH_AHEAD_COUNT = 3`.

- [ ] **Step 1: Write the failing unit tests in `tests/utils/hls-concurrent-loader.test.ts`**

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createConcurrentFragmentLoader,
  isCompleteSegmentResponse,
  prefetchSegment,
  resolveLoaderTimeoutMs,
} from "@/utils/hls-concurrent-loader";

test("isCompleteSegmentResponse rejects 0-byte bodies and Content-Length mismatches", () => {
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
});

test("resolveLoaderTimeoutMs reads loadPolicy or timeout and falls back to 20000", () => {
  assert.equal(resolveLoaderTimeoutMs({ loadPolicy: { default: { maxLoadTimeMs: 12000 } } }), 12000);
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import ./tests/register.mjs --test tests/utils/hls-concurrent-loader.test.ts`
Expected: FAIL (`isCompleteSegmentResponse` / `resolveLoaderTimeoutMs` not exported).

- [ ] **Step 3: Update `utils/hls-concurrent-loader.ts`**

- Export `isCompleteSegmentResponse(res, byteLength)` and `resolveLoaderTimeoutMs(config)`.
- In `prefetchSegment`: return `null` when `!isCompleteSegmentResponse(res, data.byteLength)`.
- In `ConcurrentFragmentLoader`:
  - Pass `config` into `executeNormalFetch`.
  - Set a timeout timer using `resolveLoaderTimeoutMs(config)`; when it fires, mark timed out, abort `this.abortController`, and invoke `callbacks.onTimeout?.(this.stats, context, null)` (fallback to `callbacks.onError` if `onTimeout` is undefined). Clear timer in `finally` and `abort()`.
  - After `await res.arrayBuffer()`, check `if (!isCompleteSegmentResponse(res, data.byteLength))` → call `callbacks.onError({ code: res.status || 0, text: "Incomplete segment response" }, context, res, this.stats)` and return.

- [ ] **Step 4: Run tests and lint**

Run: `node --import ./tests/register.mjs --test tests/utils/hls-concurrent-loader.test.ts`
Run: `npm test`
Run: `npm run lint`
Expected: All tests PASS, lint exits 0 with no new warnings/errors.

- [ ] **Step 5: Commit**

```bash
git add utils/hls-concurrent-loader.ts tests/utils/hls-concurrent-loader.test.ts
git commit -m "fix(hls): reject incomplete segments and enforce load timeout in concurrent loader"
```
