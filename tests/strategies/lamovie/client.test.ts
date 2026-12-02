import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LAMOVIE_API_BASE_URL,
  LAMOVIE_BASE_URL,
  LaMovieError,
  getGenreMap,
  lamovieFetchJson,
  resetGenreCache,
} from "../../../strategies/lamovie/client.ts";

test("lamovieFetchJson resolves relative Fast API paths with headers and throws LaMovieError on failure", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seenUrl = input.toString();
    seenHeaders = (init?.headers as Record<string, string>) ?? {};
    return new Response(JSON.stringify({ error: false, data: { ok: true } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  const data = await lamovieFetchJson<{ error: boolean; data: { ok: boolean } }>(
    "/listing/movies?page=1",
    {},
    okFetch,
  );
  assert.equal(data.data.ok, true);
  assert.equal(seenUrl, `${LAMOVIE_API_BASE_URL}/listing/movies?page=1`);
  assert.equal(seenHeaders.Referer, `${LAMOVIE_BASE_URL}/`);
  assert.equal(seenHeaders.Accept, "application/json");

  const errFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  await assert.rejects(
    () => lamovieFetchJson("/single/movies?slug=missing", {}, errFetch),
    (err: unknown) => err instanceof LaMovieError && err.status === 404,
  );

  const badJsonFetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => lamovieFetchJson("/single/movies?slug=bad", {}, badJsonFetch),
    (err: unknown) => err instanceof LaMovieError,
  );
});

test("getGenreMap decodes HTML entities, caches across calls, and degrades gracefully on network error", async () => {
  resetGenreCache();
  let calls = 0;
  const okFetch = (async () => {
    calls++;
    return new Response(
      JSON.stringify([
        { id: 32, name: "Acción" },
        { id: 705, name: "Action &amp; Adventure" },
        { id: 12, name: "Sci-Fi &#038; Fantasy" },
      ]),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const first = await getGenreMap(okFetch);
  const second = await getGenreMap(okFetch);
  assert.equal(calls, 1);
  assert.equal(first.get(32), "Acción");
  assert.equal(first.get(705), "Action & Adventure");
  assert.equal(second.get(12), "Sci-Fi & Fantasy");

  resetGenreCache();
  const failFetch = (async () => {
    throw new Error("ECONNREFUSED");
  }) as typeof fetch;
  const fallback = await getGenreMap(failFetch);
  assert.equal(fallback.size, 0);
  resetGenreCache();
});
