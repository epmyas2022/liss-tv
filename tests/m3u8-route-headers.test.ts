import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSegmentResponseInit,
  type SegmentFetchResult,
} from "@/utils/m3u8-segment";

test("buffered complete segment sets immutable public cache headers and Content-Length", () => {
  const result: SegmentFetchResult = {
    kind: "buffered",
    status: 200,
    body: new Uint8Array([1, 2, 3, 4]),
    headers: new Headers({
      "content-type": "video/mp2t",
      "accept-ranges": "bytes",
    }),
  };

  const init = buildSegmentResponseInit(result);
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("Cache-Control"), "public, max-age=86400, immutable");
  assert.equal(init.headers.get("Content-Length"), "4");
  assert.equal(init.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(init.headers.get("Content-Type"), "video/mp2t");
  assert.ok(init.headers.get("Access-Control-Expose-Headers")?.includes("Content-Range"));
});

test("buffered 206 without Content-Range normalizes status to 200", () => {
  const result: SegmentFetchResult = {
    kind: "buffered",
    status: 206,
    body: new Uint8Array([1, 2]),
    headers: new Headers(),
  };

  const init = buildSegmentResponseInit(result);
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("Content-Type"), "video/mp2t");
});

test("large streamed segment sets no-store and omits Content-Length", () => {
  const result: SegmentFetchResult = {
    kind: "stream",
    status: 200,
    stream: new ReadableStream<Uint8Array>(),
    headers: new Headers({ "content-type": "video/mp4" }),
  };

  const init = buildSegmentResponseInit(result);
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("Cache-Control"), "no-store");
  assert.equal(init.headers.get("Content-Length"), null);
});

test("upstream-error, failed, and aborted results always set Cache-Control: no-store", () => {
  const errInit = buildSegmentResponseInit({ kind: "upstream-error", status: 404 });
  assert.equal(errInit.status, 404);
  assert.equal(errInit.headers.get("Cache-Control"), "no-store");

  const failedInit = buildSegmentResponseInit({ kind: "failed", errorMessage: "timeout" });
  assert.equal(failedInit.status, 502);
  assert.equal(failedInit.headers.get("Cache-Control"), "no-store");

  const abortedInit = buildSegmentResponseInit({ kind: "aborted" });
  assert.equal(abortedInit.status, 499);
  assert.equal(abortedInit.headers.get("Cache-Control"), "no-store");
});
