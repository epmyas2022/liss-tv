import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PELIS182_BASE_URL,
  PELIS182_USER_AGENT,
  Pelis182Error,
  pelis182Fetch,
} from "../../../strategies/pelis182/client.ts";

test("pelis182Fetch resolves relative paths against PELIS182_BASE_URL with expected headers", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response("<html>ok</html>", { status: 200 });
  }) as typeof fetch;

  const html = await pelis182Fetch("/catalogo/", { fetchFn: mockFetch });
  assert.equal(html, "<html>ok</html>");
  assert.equal(capturedUrl, `${PELIS182_BASE_URL}/catalogo/`);
  assert.equal(capturedHeaders["User-Agent"], PELIS182_USER_AGENT);
  assert.equal(capturedHeaders["Accept-Language"], "es-419,es;q=0.9");
  assert.equal(capturedHeaders.Referer, `${PELIS182_BASE_URL}/`);
});

test("pelis182Fetch accepts absolute URLs and merges custom headers", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const body = await pelis182Fetch("https://paulinito.com/player/abc/", {
    headers: { Referer: "https://pelis182.net/" },
    fetchFn: mockFetch,
  });

  assert.equal(body, "ok");
  assert.equal(capturedUrl, "https://paulinito.com/player/abc/");
  assert.equal(capturedHeaders.Referer, "https://pelis182.net/");
});

test("pelis182Fetch throws typed Pelis182Error on non-OK HTTP status and network errors", async () => {
  await assert.rejects(
    () =>
      pelis182Fetch("/missing/", {
        fetchFn: (async () => new Response("Not Found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Pelis182Error);
      assert.equal(err.statusCode, 404);
      assert.equal(err.url, `${PELIS182_BASE_URL}/missing/`);
      return true;
    },
  );

  await assert.rejects(
    () =>
      pelis182Fetch("/catalogo/", {
        fetchFn: (async () => {
          throw new Error("ETIMEDOUT");
        }) as typeof fetch,
      }),
    (err: unknown) => {
      assert.ok(err instanceof Pelis182Error);
      assert.match(err.message, /ETIMEDOUT/);
      return true;
    },
  );
});
