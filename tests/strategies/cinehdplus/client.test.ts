import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CINEHDPLUS_BASE_URL,
  CINEHDPLUS_IMG_BASE_URL,
  CINEHDPLUS_USER_AGENT,
  CineHdPlusError,
  cineHdPlusFetch,
} from "../../../strategies/cinehdplus/client.ts";

test("cineHdPlusFetch resolves relative paths against CINEHDPLUS_BASE_URL with expected headers", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response("<html>ok</html>", { status: 200 });
  }) as typeof fetch;

  const html = await cineHdPlusFetch("/film", { fetchFn: mockFetch });
  assert.equal(html, "<html>ok</html>");
  assert.equal(capturedUrl, `${CINEHDPLUS_BASE_URL}/film`);
  assert.equal(CINEHDPLUS_IMG_BASE_URL, "https://img.cinehdplus.stream");
  assert.equal(capturedHeaders["User-Agent"], CINEHDPLUS_USER_AGENT);
  assert.equal(capturedHeaders["Accept-Language"], "es-419,es;q=0.9");
  assert.equal(capturedHeaders.Referer, `${CINEHDPLUS_BASE_URL}/`);
});

test("cineHdPlusFetch accepts absolute URLs and merges custom headers", async () => {
  let capturedUrl = "";
  let capturedHeaders: Record<string, string> = {};

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(input);
    capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
    return new Response("{\"ok\":true}", { status: 200 });
  }) as typeof fetch;

  const body = await cineHdPlusFetch("https://playlatinsrc.co/api/embed-links", {
    method: "POST",
    headers: { "Content-Type": "application/json", Referer: "https://playlatinsrc.co/" },
    body: JSON.stringify({ type: "movie" }),
    fetchFn: mockFetch,
  });

  assert.equal(body, "{\"ok\":true}");
  assert.equal(capturedUrl, "https://playlatinsrc.co/api/embed-links");
  assert.equal(capturedHeaders["Content-Type"], "application/json");
  assert.equal(capturedHeaders.Referer, "https://playlatinsrc.co/");
});

test("cineHdPlusFetch throws typed CineHdPlusError on non-OK HTTP status", async () => {
  const mockFetch = (async () =>
    new Response("Service Unavailable", { status: 503 })) as typeof fetch;

  await assert.rejects(
    () => cineHdPlusFetch("/film", { fetchFn: mockFetch }),
    (err: unknown) => {
      assert.ok(err instanceof CineHdPlusError);
      assert.equal(err.statusCode, 503);
      assert.equal(err.url, `${CINEHDPLUS_BASE_URL}/film`);
      return true;
    },
  );
});

test("cineHdPlusFetch wraps network errors into CineHdPlusError", async () => {
  const mockFetch = (async () => {
    throw new Error("ECONNREFUSED");
  }) as typeof fetch;

  await assert.rejects(
    () => cineHdPlusFetch("/series", { fetchFn: mockFetch }),
    (err: unknown) => {
      assert.ok(err instanceof CineHdPlusError);
      assert.equal(err.url, `${CINEHDPLUS_BASE_URL}/series`);
      assert.match(err.message, /ECONNREFUSED/);
      return true;
    },
  );
});
