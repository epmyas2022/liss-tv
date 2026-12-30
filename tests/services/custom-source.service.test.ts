import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { upsertCustomSource } from "@/services/custom-source.store";
import {
  CustomSourceError,
  extractInputUrl,
  resolveCustomSourceStream,
  validateAndProbeCustomSource,
} from "@/services/custom-source.service";

const PUBLIC_DNS = async () => [{ address: "5.61.23.11", family: 4 }] as const;

function buildOkRuEmbedHtml(params: {
  title: string;
  duration: number;
  hlsManifestUrl?: string;
  mp4Url?: string;
}): string {
  const metadata = {
    movie: {
      title: params.title,
      duration: params.duration,
    },
    ...(params.hlsManifestUrl ? { hlsManifestUrl: params.hlsManifestUrl } : {}),
    videos: params.mp4Url
      ? [{ name: "hd", url: params.mp4Url }]
      : [],
  };

  const options = {
    flashvars: {
      metadata: JSON.stringify(metadata),
    },
  };

  const encoded = JSON.stringify(options).replace(/"/g, "&quot;");
  return `<html><body><div data-options="${encoded}"></div></body></html>`;
}

describe("custom-source.service", () => {
  describe("extractInputUrl", () => {
    it("extracts URL from double-quoted and single-quoted iframe snippets, protocol-relative URLs, and plain URLs", () => {
      assert.equal(
        extractInputUrl(
          '<iframe width="560" height="315" src="//ok.ru/videoembed/9390937999998?nochat=1" frameborder="0" allow="autoplay" allowfullscreen></iframe>',
        ),
        "https://ok.ru/videoembed/9390937999998?nochat=1",
      );

      assert.equal(
        extractInputUrl(
          "<iframe width='560' src='https://ok.ru/video/4736989530741?fromTime=41' allowfullscreen></iframe>",
        ),
        "https://ok.ru/video/4736989530741?fromTime=41",
      );

      assert.equal(
        extractInputUrl("  //ok.ru/video/1234567890  "),
        "https://ok.ru/video/1234567890",
      );

      assert.equal(
        extractInputUrl("https://cdn.example.com/movie/master.m3u8"),
        "https://cdn.example.com/movie/master.m3u8",
      );

      assert.equal(
        extractInputUrl(
          '<iframe src="//ok.ru/videoembed/9390937999998?nochat=1&amp;autoplay=1" data-src="https://tracker.example/lazy" allowfullscreen></iframe>',
        ),
        "https://ok.ru/videoembed/9390937999998?nochat=1&autoplay=1",
      );

      assert.equal(extractInputUrl("   "), null);
    });
  });

  describe("validateAndProbeCustomSource", () => {
    it("canonicalizes OK.ru video/iframe input, probes stream health, and returns metadata", async () => {
      const embedHtml = buildOkRuEmbedHtml({
        title: "El diario de un chico en apuros (2010) Latino",
        duration: 5580,
        hlsManifestUrl: "https://vd41.okcdn.ru/video.m3u8?expires=1799000000",
      });

      const fetchedUrls: string[] = [];
      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        fetchedUrls.push(url);
        if (url === "https://ok.ru/videoembed/4736989530741") {
          return new Response(embedHtml, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const validated = await validateAndProbeCustomSource(
        "https://ok.ru/video/4736989530741?fromTime=41",
        {
          fetchFn: mockFetch,
          dnsLookup: PUBLIC_DNS,
          healthChecker: async (url, referer) => {
            assert.equal(url, "https://vd41.okcdn.ru/video.m3u8?expires=1799000000");
            assert.equal(referer, "https://ok.ru/");
            return { status: "healthy", effectiveReferer: referer };
          },
        },
      );

      assert.equal(validated.normalizedUrl, "https://ok.ru/videoembed/4736989530741");
      assert.equal(validated.hostName, "OK.ru");
      assert.equal(validated.mediaType, "hls");
      assert.equal(validated.videoTitle, "El diario de un chico en apuros (2010) Latino");
      assert.equal(validated.durationSeconds, 5580);
      assert.deepEqual(fetchedUrls, ["https://ok.ru/videoembed/4736989530741"]);
    });

    it("rejects dead or unplayable OK.ru streams with CustomSourceError(422)", async () => {
      const embedHtml = buildOkRuEmbedHtml({
        title: "Deleted video",
        duration: 120,
        hlsManifestUrl: "https://vd41.okcdn.ru/video.m3u8?dead=1",
      });

      const mockFetch = (async () =>
        new Response(embedHtml, {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          validateAndProbeCustomSource("https://ok.ru/video/4736989530741", {
            fetchFn: mockFetch,
            dnsLookup: PUBLIC_DNS,
            healthChecker: async () => ({ status: "dead", reason: "http-403" }),
          }),
        (err: unknown) => {
          assert.ok(err instanceof CustomSourceError);
          assert.equal(err.statusCode, 422);
          return true;
        },
      );
    });

    it("blocks SSRF and non-public URLs with CustomSourceError(400) without calling fetchFn", async () => {
      let fetchCalled = false;
      const mockFetch = (async () => {
        fetchCalled = true;
        return new Response("ok", { status: 200 });
      }) as typeof fetch;

      const forbiddenInputs = [
        "http://127.0.0.1:8090/a.m3u8",
        "http://169.254.169.254/latest/meta-data",
        "file:///etc/passwd",
        "http://localhost:3000/secret.mp4",
      ];

      for (const badInput of forbiddenInputs) {
        await assert.rejects(
          () =>
            validateAndProbeCustomSource(badInput, {
              fetchFn: mockFetch,
              dnsLookup: PUBLIC_DNS,
            }),
          (err: unknown) => {
            assert.ok(err instanceof CustomSourceError, `Expected CustomSourceError for ${badInput}`);
            assert.equal(err.statusCode, 400);
            return true;
          },
        );
      }

      assert.equal(fetchCalled, false);
    });

    it("accepts direct .m3u8 and .mp4 URLs as hostName Directo", async () => {
      const m3u8Result = await validateAndProbeCustomSource(
        "https://cdn.example.com/streams/video.m3u8?token=abc",
        {
          dnsLookup: PUBLIC_DNS,
          healthChecker: async () => ({
            status: "healthy",
            effectiveReferer: "https://cdn.example.com/",
          }),
        },
      );

      assert.equal(m3u8Result.hostName, "Directo");
      assert.equal(m3u8Result.mediaType, "hls");
      assert.equal(
        m3u8Result.normalizedUrl,
        "https://cdn.example.com/streams/video.m3u8?token=abc",
      );

      const mp4Result = await validateAndProbeCustomSource(
        "https://cdn.example.com/files/movie.mp4",
        {
          dnsLookup: PUBLIC_DNS,
          healthChecker: async () => ({
            status: "healthy",
            effectiveReferer: "https://cdn.example.com/",
          }),
        },
      );

      assert.equal(mp4Result.hostName, "Directo");
      assert.equal(mp4Result.mediaType, "mp4");
      assert.equal(mp4Result.normalizedUrl, "https://cdn.example.com/files/movie.mp4");
    });

    it("blocks HTTP redirect SSRF to private IP during probe using manual redirect validation", async () => {
      const requestedUrls: string[] = [];
      const seenRedirectModes: Array<RequestRedirect | undefined> = [];
      const mockFetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
        const url = String(input);
        requestedUrls.push(url);
        seenRedirectModes.push(init?.redirect);
        if (url === "https://attacker.example/movie.mp4") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:8090/internal.mp4" },
          });
        }
        return new Response("secret-internal-data", {
          status: 200,
          headers: { "content-type": "video/mp4" },
        });
      }) as typeof fetch;

      await assert.rejects(
        () =>
          validateAndProbeCustomSource("https://attacker.example/movie.mp4", {
            fetchFn: mockFetch,
            dnsLookup: PUBLIC_DNS,
          }),
        (err: unknown) => {
          assert.ok(err instanceof CustomSourceError);
          assert.ok(err.statusCode === 400 || err.statusCode === 422);
          return true;
        },
      );

      assert.deepEqual(requestedUrls, ["https://attacker.example/movie.mp4"]);
      assert.ok(
        seenRedirectModes.every((mode) => mode === "manual"),
        `Expected manual redirect mode for SSRF protection, got: ${JSON.stringify(seenRedirectModes)}`,
      );
    });

    it("rejects private/internal candidate URLs extracted from embed HTML before probing", async () => {
      let healthCheckerCalled = false;
      const embedHtml = buildOkRuEmbedHtml({
        title: "Malicious Embed",
        duration: 5000,
        hlsManifestUrl: "http://169.254.169.254/latest/meta-data/video.m3u8",
      });

      const mockFetch = (async () =>
        new Response(embedHtml, {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;

      await assert.rejects(
        () =>
          validateAndProbeCustomSource("https://ok.ru/video/4736989530741", {
            fetchFn: mockFetch,
            dnsLookup: PUBLIC_DNS,
            healthChecker: async () => {
              healthCheckerCalled = true;
              return { status: "healthy" };
            },
          }),
        (err: unknown) => {
          assert.ok(err instanceof CustomSourceError);
          assert.equal(err.statusCode, 422);
          return true;
        },
      );

      assert.equal(healthCheckerCalled, false);
    });
  });

  describe("resolveCustomSourceStream", () => {
    it("loads saved OK.ru source from SQLite and returns freshly extracted proxied HLS URL", async () => {
      const db = new Database(":memory:");
      const saved = upsertCustomSource(
        {
          mediaType: "movie",
          tmdbId: 33217,
          sourceUrl: "https://ok.ru/videoembed/4736989530741",
          hostName: "OK.ru",
          language: "Latino",
          label: "OK.ru · Latino",
          videoTitle: "El diario de un chico en apuros",
          durationSeconds: 5580,
          createdBy: "admin@liss.tv",
        },
        { db },
      );

      const freshHls = "https://vd99.okcdn.ru/video.m3u8?expires=1800000000";
      const mockFetch = (async () =>
        new Response(
          buildOkRuEmbedHtml({
            title: "El diario de un chico en apuros",
            duration: 5580,
            hlsManifestUrl: freshHls,
          }),
          { status: 200, headers: { "content-type": "text/html" } },
        )) as typeof fetch;

      const resolved = await resolveCustomSourceStream(saved.id, {
        db,
        fetchFn: mockFetch,
        dnsLookup: PUBLIC_DNS,
        healthChecker: async (url, referer) => ({
          status: "healthy",
          effectiveReferer: referer,
        }),
      });

      assert.ok(resolved.url);
      assert.ok(
        resolved.url.startsWith("/api/video/m3u8?"),
        `Expected /api/video/m3u8 proxy URL, got: ${resolved.url}`,
      );
      assert.ok(resolved.url.includes(encodeURIComponent(freshHls)));
      assert.ok(resolved.url.includes("referer=https%3A%2F%2Fok.ru%2F"));
      assert.equal(resolved.directSegments, false);
      assert.equal(resolved.referer, "https://ok.ru/");

      db.close();
    });

    it("throws CustomSourceError(404) when sourceId does not exist in SQLite", async () => {
      const db = new Database(":memory:");
      await assert.rejects(
        () =>
          resolveCustomSourceStream("non-existent-id", {
            db,
            dnsLookup: PUBLIC_DNS,
          }),
        (err: unknown) => {
          assert.ok(err instanceof CustomSourceError);
          assert.equal(err.statusCode, 404);
          return true;
        },
      );
      db.close();
    });
  });
});
