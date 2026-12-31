import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { upsertCustomSource } from "@/services/custom-source.store";
import {
  clearOkRuPlaybackCache,
  CustomSourceError,
  extractInputUrl,
  parseHlsMasterQualities,
  previewCustomSourceInput,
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
        mp4Url: "https://vd41.okcdn.ru/720.mp4",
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
          fetchFn: (async () => new Response("#EXTM3U\n", { status: 200 })) as typeof fetch,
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

    it("parses standard and cinema widescreen HLS master playlist qualities", () => {
      const manifest = [
        "#EXTM3U",
        "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
        "low.m3u8",
        "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x534",
        "hd-cinema.m3u8",
        "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x800",
        "fhd-cinema.m3u8",
        "#EXT-X-STREAM-INF:BANDWIDTH=5200000,RESOLUTION=1920x1080",
        "fhd-dup.m3u8",
      ].join("\n");

      const parsed = parseHlsMasterQualities(manifest);
      assert.equal(parsed.maxQualityHeight, 1080);
      assert.deepEqual(parsed.availableQualities, ["360p", "720p", "1080p"]);
    });

    it("extracts maxQualityHeight from a direct HLS master playlist during validateAndProbeCustomSource", async () => {
      const master = [
        "#EXTM3U",
        "#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720",
        "https://cdn.example.com/streams/720.m3u8",
      ].join("\n");

      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url === "https://cdn.example.com/streams/master.m3u8") {
          return new Response(master, {
            status: 200,
            headers: { "content-type": "application/vnd.apple.mpegurl" },
          });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const validated = await validateAndProbeCustomSource(
        "https://cdn.example.com/streams/master.m3u8",
        {
          fetchFn: mockFetch,
          dnsLookup: PUBLIC_DNS,
          healthChecker: async () => ({
            status: "healthy",
            effectiveReferer: "https://cdn.example.com/",
          }),
        },
      );

      assert.equal(validated.maxQualityHeight, 720);
      assert.deepEqual(validated.availableQualities, ["720p"]);
    });

    it("previewCustomSourceInput returns proxied streamUrl, okRuEmbedUrl, and qualities while enforcing SSRF", async () => {
      const metadata = {
        movie: { title: "El diario (2010)", duration: 5580 },
        hlsManifestUrl: "https://vd41.okcdn.ru/video.m3u8?expires=1800000000",
        videos: [
          { name: "sd", url: "https://vd41.okcdn.ru/480.mp4" },
          { name: "hd", url: "https://vd41.okcdn.ru/720.mp4" },
          { name: "full", url: "https://vd41.okcdn.ru/1080.mp4" },
        ],
      };
      const encoded = JSON.stringify({
        flashvars: { metadata: JSON.stringify(metadata) },
      }).replace(/"/g, "&quot;");

      const mockFetch = (async () =>
        new Response(`<div data-options="${encoded}"></div>`, {
          status: 200,
          headers: { "content-type": "text/html" },
        })) as typeof fetch;

      const preview = await previewCustomSourceInput(
        "https://ok.ru/video/4736989530741?fromTime=41",
        {
          fetchFn: mockFetch,
          dnsLookup: PUBLIC_DNS,
          healthChecker: async (_url, referer) => ({
            status: "healthy",
            effectiveReferer: referer,
          }),
        },
      );

      assert.equal(preview.normalizedUrl, "https://ok.ru/videoembed/4736989530741");
      assert.equal(preview.okRuEmbedUrl, "https://ok.ru/videoembed/4736989530741");
      assert.ok(preview.streamUrl.startsWith("/api/video/m3u8?"));
      assert.equal(preview.maxQualityHeight, 1080);
      assert.deepEqual(preview.availableQualities, ["480p", "720p", "1080p"]);

      await assert.rejects(
        () =>
          previewCustomSourceInput("http://127.0.0.1:8090/internal.m3u8", {
            dnsLookup: PUBLIC_DNS,
          }),
        (err: unknown) => err instanceof CustomSourceError && err.statusCode === 400,
      );

      // Redirect SSRF via previewCustomSourceInput must also be blocked with manual redirect
      const previewRequested: string[] = [];
      const previewRedirectModes: Array<RequestRedirect | undefined> = [];
      await assert.rejects(
        () =>
          previewCustomSourceInput("https://attacker.example/live.mp4", {
            dnsLookup: PUBLIC_DNS,
            fetchFn: (async (input: URL | RequestInfo, init?: RequestInit) => {
              previewRequested.push(String(input));
              previewRedirectModes.push(init?.redirect);
              return new Response(null, {
                status: 302,
                headers: { location: "http://127.0.0.1:8090/secret.mp4" },
              });
            }) as typeof fetch,
          }),
        (err: unknown) =>
          err instanceof CustomSourceError &&
          (err.statusCode === 400 || err.statusCode === 422),
      );
      assert.deepEqual(previewRequested, ["https://attacker.example/live.mp4"]);
      assert.ok(previewRedirectModes.every((m) => m === "manual"));
    });

    it("caps HLS manifest quality probe bytes and cancels oversized streams instead of calling unbounded res.text()", async () => {
      let textCalled = false;
      let cancelCalled = false;
      let chunksPulled = 0;

      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksPulled += 1;
          if (chunksPulled === 1) {
            controller.enqueue(
              new TextEncoder().encode(
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080\nhd.m3u8\n",
              ),
            );
            return;
          }
          // Emit large 64KB padding chunks to exceed the 256KB cap
          controller.enqueue(new Uint8Array(64 * 1024).fill(0x20));
        },
        cancel() {
          cancelCalled = true;
        },
      });

      const mockFetch = (async () => {
        const res = new Response(stream, {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
        Object.defineProperty(res, "text", {
          value: async () => {
            textCalled = true;
            return "";
          },
        });
        return res;
      }) as typeof fetch;

      const validated = await validateAndProbeCustomSource(
        "https://cdn.example.com/streams/huge.m3u8",
        {
          fetchFn: mockFetch,
          dnsLookup: PUBLIC_DNS,
          healthChecker: async () => ({
            status: "healthy",
            effectiveReferer: "https://cdn.example.com/",
          }),
        },
      );

      assert.equal(textCalled, false, "Expected bounded stream read instead of unbounded res.text()");
      assert.equal(cancelCalled, true, "Expected stream reader to cancel once byte cap is reached");
      assert.equal(validated.maxQualityHeight, 1080);
    });

    it("canonicalizes temporary MediaFire .bin URLs to durable /file/<key>, validates MP4 bytes, and re-extracts on playback", async () => {
      const freshDownloadUrl =
        "https://download947.mediafire.com/freshTokenABC/lxr3gquptgv1did/u70gcr71crqc.bin";
      const mp4Header = new Uint8Array([
        0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, // ....ftyp
        0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, // isom....
      ]);

      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url === "https://www.mediafire.com/file/lxr3gquptgv1did") {
          return new Response(
            `<div class="filename">u70gcr71crqc.bin</div><a id="downloadButton" href="${freshDownloadUrl}">Download</a>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if (url === freshDownloadUrl) {
          return new Response(mp4Header, {
            status: 206,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const validated = await validateAndProbeCustomSource(
        "https://download947.mediafire.com/expiredTokenXYZ/lxr3gquptgv1did/u70gcr71crqc.bin",
        {
          fetchFn: mockFetch,
          dnsLookup: PUBLIC_DNS,
        },
      );

      assert.equal(validated.normalizedUrl, "https://www.mediafire.com/file/lxr3gquptgv1did");
      assert.equal(validated.hostName, "MediaFire");
      assert.equal(validated.mediaType, "mp4");
      assert.equal(validated.videoTitle, "u70gcr71crqc.bin");

      const db = new Database(":memory:");
      const saved = upsertCustomSource(
        {
          mediaType: "movie",
          tmdbId: 33217,
          sourceUrl: validated.normalizedUrl,
          hostName: validated.hostName,
          language: "Latino",
          label: "MediaFire · Latino",
          videoTitle: validated.videoTitle,
        },
        { db },
      );

      const resolved = await resolveCustomSourceStream(saved.id, {
        db,
        fetchFn: mockFetch,
        dnsLookup: PUBLIC_DNS,
      });

      assert.ok(resolved.url?.startsWith("/api/video?"));
      assert.ok(resolved.url?.includes(encodeURIComponent(freshDownloadUrl)));
      assert.equal(resolved.referer, "https://www.mediafire.com/");
      db.close();
    });

    it("rejects MediaFire files whose bytes are a ZIP archive instead of a video container", async () => {
      const zipDownloadUrl =
        "https://download947.mediafire.com/freshZipToken/lxr3gquptgv1did/movie.zip";
      const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        if (url === "https://www.mediafire.com/file/lxr3gquptgv1did") {
          return new Response(
            `<div class="filename">movie.zip</div><a id="downloadButton" href="${zipDownloadUrl}">Download</a>`,
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        if (url === zipDownloadUrl) {
          return new Response(zipHeader, {
            status: 206,
            headers: { "content-type": "application/octet-stream" },
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      await assert.rejects(
        () =>
          validateAndProbeCustomSource("https://www.mediafire.com/file/lxr3gquptgv1did", {
            fetchFn: mockFetch,
            dnsLookup: PUBLIC_DNS,
          }),
        (err: unknown) => err instanceof CustomSourceError && err.statusCode === 422,
      );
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

    it("fast-resolves saved OK.ru playback without downloading HLS manifests/segments and caches briefly per sourceUrl", async () => {
      clearOkRuPlaybackCache();
      const db = new Database(":memory:");
      const saved = upsertCustomSource(
        {
          mediaType: "movie",
          tmdbId: 99123,
          sourceUrl: "https://ok.ru/videoembed/777777777777",
          hostName: "OK.ru",
          language: "Latino",
          label: "OK.ru · Latino",
          videoTitle: "Fast OK.ru Test",
          durationSeconds: 5400,
          createdBy: "admin@liss.tv",
        },
        { db },
      );

      const freshHls = "https://vd77.mycdn.me/video.m3u8?expires=1800000000";
      const requestedUrls: string[] = [];
      const mockFetch = (async (input: URL | RequestInfo) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url === "https://ok.ru/videoembed/777777777777") {
          return new Response(
            buildOkRuEmbedHtml({
              title: "Fast OK.ru Test",
              duration: 5400,
              hlsManifestUrl: freshHls,
            }),
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        throw new Error(`Unexpected upstream probe fetch during fast OK.ru playback: ${url}`);
      }) as typeof fetch;

      const first = await resolveCustomSourceStream(saved.id, {
        db,
        fetchFn: mockFetch,
        dnsLookup: PUBLIC_DNS,
      });

      assert.ok(first.url?.includes(encodeURIComponent(freshHls)));
      assert.deepEqual(
        requestedUrls,
        ["https://ok.ru/videoembed/777777777777"],
        "Fast OK.ru playback must not fetch HLS manifests or sample segments before returning URL",
      );

      // Second call within TTL hits in-memory cache without refetching ok.ru embed HTML
      const second = await resolveCustomSourceStream(saved.id, {
        db,
        fetchFn: mockFetch,
        dnsLookup: PUBLIC_DNS,
      });
      assert.equal(second.url, first.url);
      assert.equal(requestedUrls.length, 1);

      clearOkRuPlaybackCache();
      db.close();
    });
  });
});
