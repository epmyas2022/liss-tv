import { test } from "node:test";
import assert from "node:assert/strict";
import {
  extractPaulinitoM3u8,
  resolvePaulinitoStream,
} from "../../../strategies/pelis182/paulinito.resolver.ts";

test("extractPaulinitoM3u8 extracts JWPlayer file URLs, unescapes slashes, and falls back to raw m3u8", () => {
  const jwHtml = `<script>var config = { sources: [{"file":"https://spark.9bg.net/abc/def/video.m3u8","label":"HD"}] };</script>`;
  assert.equal(
    extractPaulinitoM3u8(jwHtml),
    "https://spark.9bg.net/abc/def/video.m3u8",
  );

  const escapedHtml = `<script>var s={"file":"https:\\/\\/spark.9bg.net\\/esc\\/video.m3u8?k=1"};</script>`;
  assert.equal(
    extractPaulinitoM3u8(escapedHtml),
    "https://spark.9bg.net/esc/video.m3u8?k=1",
  );

  const rawHtml = `<video src="https://spark.9bg.net/raw/index.m3u8"></video>`;
  assert.equal(
    extractPaulinitoM3u8(rawHtml),
    "https://spark.9bg.net/raw/index.m3u8",
  );
});

test("extractPaulinitoM3u8 rejects dead CDNs and aviso.mp4 placeholders", () => {
  assert.equal(
    extractPaulinitoM3u8(`{"file":"https://radiantgroveproduction.cfd/v/video.m3u8"}`),
    null,
  );
  assert.equal(
    extractPaulinitoM3u8(`{"file":"https://spark.9bg.net/aviso.mp4"}`),
    null,
  );
});

test("resolvePaulinitoStream forwards pelis182 Referer, checks manifest health with paulinito origin Referer, and handles errors", async () => {
  let fetchReferer = "";
  let healthArgs: [string, string] | null = null;

  const mockFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    fetchReferer = ((init?.headers ?? {}) as Record<string, string>).Referer ?? "";
    return new Response(
      `<script>var config = { sources: [{"file":"https://spark.9bg.net/ok/video.m3u8"}] };</script>`,
      { status: 200 },
    );
  }) as typeof fetch;

  const stream = await resolvePaulinitoStream("https://paulinito.com/player/LdKA3WKlkgOYBUb/", {
    fetchFn: mockFetch,
    healthChecker: async (url, ref) => {
      healthArgs = [url, ref];
      return true;
    },
  });

  assert.equal(fetchReferer, "https://pelis182.net/");
  assert.deepEqual(healthArgs, [
    "https://spark.9bg.net/ok/video.m3u8",
    "https://paulinito.com/",
  ]);
  assert.deepEqual(stream, {
    m3u8Url: "https://spark.9bg.net/ok/video.m3u8",
    hosterReferer: "https://paulinito.com/",
  });

  // Unhealthy manifest -> null
  assert.equal(
    await resolvePaulinitoStream("https://paulinito.com/player/bad/", {
      fetchFn: mockFetch,
      healthChecker: async () => false,
    }),
    null,
  );

  // HTTP 500 -> null
  assert.equal(
    await resolvePaulinitoStream("https://paulinito.com/player/err/", {
      fetchFn: (async () => new Response("err", { status: 500 })) as typeof fetch,
      healthChecker: async () => true,
    }),
    null,
  );

  // Network error -> null
  assert.equal(
    await resolvePaulinitoStream("https://paulinito.com/player/net/", {
      fetchFn: (async () => {
        throw new Error("ECONNRESET");
      }) as typeof fetch,
      healthChecker: async () => true,
    }),
    null,
  );
});
