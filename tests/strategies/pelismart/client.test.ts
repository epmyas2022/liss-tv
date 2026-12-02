import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PELISMART_BASE_URL,
  PelismartError,
  pelismartFetch,
} from "../../../strategies/pelismart/client.ts";

test("pelismartFetch resolves relative endpoints with Pelismart headers", async () => {
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seenUrl = input.toString();
    seenHeaders = (init?.headers as Record<string, string>) ?? {};
    return new Response("<html>ok</html>", { status: 200 });
  }) as typeof fetch;

  const res = await pelismartFetch("/peliculas?page=2", {}, mockFetch);
  assert.equal(res.status, 200);
  assert.equal(seenUrl, `${PELISMART_BASE_URL}/peliculas?page=2`);
  assert.equal(seenHeaders.Referer, `${PELISMART_BASE_URL}/`);
  assert.ok(seenHeaders["User-Agent"]?.includes("Mozilla/5.0"));
});

test("pelismartFetch throws PelismartError with status on non-OK response", async () => {
  const mockFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  await assert.rejects(
    () => pelismartFetch("/pelicula/missing", {}, mockFetch),
    (err: unknown) => err instanceof PelismartError && err.status === 404,
  );
});
