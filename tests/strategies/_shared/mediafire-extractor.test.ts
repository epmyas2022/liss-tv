import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  MEDIAFIRE_REFERER,
  MediaFireExtractor,
  fetchMediaFireMetadata,
  findHosterExtractor,
  normalizeMediaFireUrl,
  parseMediaFireMetadataFromHtml,
} from "@/strategies/_shared/extractors/index";

describe("Shared MediaFireExtractor", () => {
  it("normalizes /file/, /download/, /?<key>, and temporary downloadXXX.mediafire.com URLs to durable file URL", () => {
    const expected = {
      quickKey: "lxr3gquptgv1did",
      fileUrl: "https://www.mediafire.com/file/lxr3gquptgv1did",
    };

    assert.deepEqual(
      normalizeMediaFireUrl("https://www.mediafire.com/file/lxr3gquptgv1did"),
      expected,
    );
    assert.deepEqual(
      normalizeMediaFireUrl(
        "https://www.mediafire.com/file/lxr3gquptgv1did/u70gcr71crqc.bin/file",
      ),
      expected,
    );
    assert.deepEqual(
      normalizeMediaFireUrl("https://mediafire.com/download/lxr3gquptgv1did"),
      expected,
    );
    assert.deepEqual(
      normalizeMediaFireUrl("https://www.mediafire.com/?lxr3gquptgv1did"),
      expected,
    );
    assert.deepEqual(
      normalizeMediaFireUrl(
        "https://download947.mediafire.com/uijprcpgeq1gK2g7S-lRaPVu7LphL2zcLKSNnmHKqcp1ac_SD9ojr2aa-01OP-PXuXHU3yUsu3tTrd8JcUdO7OARURJfCGsp0vnX6aCP0eM2OTcehsDAGy_iONRPLs3-pVdCrXmqR2OKnOxlS7txoi5XpgFXYIOBVWRGqlc_jkjh/lxr3gquptgv1did/u70gcr71crqc.bin",
      ),
      expected,
    );

    assert.equal(normalizeMediaFireUrl("https://example.com/file/lxr3gquptgv1did"), null);
    assert.equal(normalizeMediaFireUrl("https://www.mediafire.com/login/"), null);
    assert.equal(normalizeMediaFireUrl("https://ok.ru/video/4736989530741"), null);
  });

  it("parses direct downloadButton href and base64 data-scrambled-url fallback from HTML", () => {
    const directUrl =
      "https://download947.mediafire.com/freshToken123/lxr3gquptgv1did/u70gcr71crqc.bin";
    const directHtml = `
      <html>
        <head><meta property="og:title" content="u70gcr71crqc.bin"></head>
        <body>
          <div class="filename">u70gcr71crqc.bin</div>
          <a aria-label="Download file" href="${directUrl}" id="downloadButton" rel="nofollow">Download</a>
        </body>
      </html>
    `;

    const parsed1 = parseMediaFireMetadataFromHtml(
      directHtml,
      "lxr3gquptgv1did",
      "https://www.mediafire.com/file/lxr3gquptgv1did",
    );
    assert.ok(parsed1);
    assert.equal(parsed1.downloadUrl, directUrl);
    assert.equal(parsed1.fileName, "u70gcr71crqc.bin");

    const scrambledBase64 = Buffer.from(directUrl, "utf8").toString("base64");
    const scrambledHtml = `
      <html>
        <body>
          <div class="filename">movie.mp4</div>
          <a id="downloadButton" href="#" data-scrambled-url="${scrambledBase64}">Download</a>
        </body>
      </html>
    `;
    const parsed2 = parseMediaFireMetadataFromHtml(
      scrambledHtml,
      "lxr3gquptgv1did",
      "https://www.mediafire.com/file/lxr3gquptgv1did",
    );
    assert.ok(parsed2);
    assert.equal(parsed2.downloadUrl, directUrl);
    assert.equal(parsed2.fileName, "movie.mp4");

    assert.equal(
      parseMediaFireMetadataFromHtml("<html><body>File removed</body></html>"),
      null,
    );

    // Regression: real MediaFire 200 pages embed Cloudflare's passive /cdn-cgi/challenge-platform beacon
    const htmlWithCfBeacon = `
      <html>
        <body>
          <div class="filename">u70gcr71crqc.bin</div>
          <a aria-label="Download file" href="${directUrl}" id="downloadButton" rel="nofollow">Download</a>
          <script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script>
        </body>
      </html>
    `;
    const parsedWithBeacon = parseMediaFireMetadataFromHtml(
      htmlWithCfBeacon,
      "lxr3gquptgv1did",
      "https://www.mediafire.com/file/lxr3gquptgv1did",
    );
    assert.ok(parsedWithBeacon);
    assert.equal(parsedWithBeacon.downloadUrl, directUrl);
  });

  it("fetches durable file page even when given a temporary download URL and registers in DEFAULT_HOSTER_EXTRACTORS", async () => {
    const freshDownloadUrl =
      "https://download947.mediafire.com/newFreshToken999/lxr3gquptgv1did/u70gcr71crqc.bin";
    let fetchedUrl = "";
    const mockFetch = (async (input: URL | RequestInfo) => {
      fetchedUrl = String(input);
      return new Response(
        `<div class="filename">u70gcr71crqc.bin</div><a id="downloadButton" href="${freshDownloadUrl}">Download</a>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }) as typeof fetch;

    assert.equal(MEDIAFIRE_REFERER, "https://www.mediafire.com/");
    assert.ok(DEFAULT_HOSTER_EXTRACTORS.some((e) => e.name === "mediafire"));
    assert.equal(
      findHosterExtractor(
        "",
        "https://download947.mediafire.com/expiredToken/lxr3gquptgv1did/u70gcr71crqc.bin",
      )?.name,
      "mediafire",
    );

    const meta = await fetchMediaFireMetadata(
      "https://download947.mediafire.com/expiredToken/lxr3gquptgv1did/u70gcr71crqc.bin",
      mockFetch,
    );
    assert.equal(fetchedUrl, "https://www.mediafire.com/file/lxr3gquptgv1did");
    assert.equal(meta?.downloadUrl, freshDownloadUrl);

    const extractor = new MediaFireExtractor();
    assert.equal(extractor.mediaType, "mp4");
    const extracted = await extractor.extract(
      "https://download947.mediafire.com/expiredToken/lxr3gquptgv1did/u70gcr71crqc.bin",
      { fetchFn: mockFetch },
    );
    assert.equal(extracted, freshDownloadUrl);
  });
});
