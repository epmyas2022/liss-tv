import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  OKRU_REFERER,
  OkRuExtractor,
  fetchOkRuMetadata,
  findHosterExtractor,
  normalizeOkRuUrl,
  parseOkRuMetadataFromHtml,
} from "@/strategies/_shared/extractors/index";

describe("Shared OkRuExtractor", () => {
  it("normalizes ok.ru /video/, /videoembed/, protocol-relative URLs, and raw iframe snippets", () => {
    assert.deepEqual(
      normalizeOkRuUrl("https://ok.ru/video/4736989530741?fromTime=41"),
      {
        videoId: "4736989530741",
        embedUrl: "https://ok.ru/videoembed/4736989530741",
      },
    );
    assert.deepEqual(
      normalizeOkRuUrl("//ok.ru/videoembed/9390937999998?nochat=1"),
      {
        videoId: "9390937999998",
        embedUrl: "https://ok.ru/videoembed/9390937999998",
      },
    );
    assert.deepEqual(
      normalizeOkRuUrl(
        '<iframe width="560" height="315" src="//ok.ru/videoembed/9390937999998?nochat=1" frameborder="0" allow="autoplay" allowfullscreen></iframe>',
      ),
      {
        videoId: "9390937999998",
        embedUrl: "https://ok.ru/videoembed/9390937999998",
      },
    );
    assert.deepEqual(
      normalizeOkRuUrl("https://m.ok.ru/video/3552498158184"),
      {
        videoId: "3552498158184",
        embedUrl: "https://ok.ru/videoembed/3552498158184",
      },
    );
    assert.deepEqual(
      normalizeOkRuUrl(
        '<iframe src="//ok.ru/videoembed/9390937999998?nochat=1&amp;autoplay=1" data-src="https://tracker.example/lazy" allowfullscreen></iframe>',
      ),
      {
        videoId: "9390937999998",
        embedUrl: "https://ok.ru/videoembed/9390937999998",
      },
    );
    assert.equal(normalizeOkRuUrl("https://voe.sx/e/abc123"), null);
    assert.equal(normalizeOkRuUrl("https://ok.ru/profile/12345"), null);
  });

  it("parses stringified and object flashvars.metadata with title, duration, HLS, and best MP4", () => {
    const innerMeta = {
      movie: { title: "El diario de un chico en apuros 1 (2010)", duration: 5580 },
      hlsManifestUrl: "https://vd482.okcdn.ru/video.m3u8?cmd=videoPlayerCdn&expires=123",
      videos: [
        { name: "low", url: "https://vd482.okcdn.ru/low.mp4" },
        { name: "hd", url: "https://vd482.okcdn.ru/hd.mp4" },
      ],
    };
    const stringifiedOptions = JSON.stringify({
      flashvars: { metadata: JSON.stringify(innerMeta) },
    }).replace(/"/g, "&quot;");
    const htmlStringMeta = `<div data-options="${stringifiedOptions}"></div>`;

    const parsed1 = parseOkRuMetadataFromHtml(
      htmlStringMeta,
      "4736989530741",
      "https://ok.ru/videoembed/4736989530741",
    );
    assert.ok(parsed1);
    assert.equal(parsed1.title, "El diario de un chico en apuros 1 (2010)");
    assert.equal(parsed1.durationSeconds, 5580);
    assert.deepEqual(parsed1.hlsUrls, [
      "https://vd482.okcdn.ru/video.m3u8?cmd=videoPlayerCdn&expires=123",
    ]);
    assert.equal(parsed1.mp4Url, "https://vd482.okcdn.ru/hd.mp4");
    assert.equal(parsed1.maxQualityHeight, 720);
    assert.deepEqual(parsed1.availableQualities, ["360p", "720p"]);

    const fullHdMeta = {
      movie: { title: "Movie 1080p", duration: 5400 },
      videos: [
        { name: "mobile", url: "https://vd1.okcdn.ru/144.mp4" },
        { name: "sd", url: "https://vd1.okcdn.ru/480.mp4" },
        { name: "full", url: "https://vd1.okcdn.ru/1080.mp4" },
      ],
    };
    const fullOptions = JSON.stringify({
      flashvars: { metadata: JSON.stringify(fullHdMeta) },
    }).replace(/"/g, "&quot;");
    const parsedFull = parseOkRuMetadataFromHtml(`<div data-options="${fullOptions}"></div>`);
    assert.ok(parsedFull);
    assert.equal(parsedFull.maxQualityHeight, 1080);
    assert.deepEqual(parsedFull.availableQualities, ["144p", "480p", "1080p"]);

    const objectOptions = JSON.stringify({
      flashvars: { metadata: innerMeta },
    }).replace(/"/g, "&quot;");
    const parsed2 = parseOkRuMetadataFromHtml(`<div data-options="${objectOptions}"></div>`);
    assert.ok(parsed2);
    assert.equal(parsed2.durationSeconds, 5580);
    assert.equal(parsed2.hlsUrls.length, 1);
  });

  it("extracts HLS candidates via OkRuExtractor and registers in DEFAULT_HOSTER_EXTRACTORS", async () => {
    const innerMeta = {
      movie: { title: "Diario de un Chico en Apuros (2010)", duration: 5580 },
      hlsManifestUrl: "https://vd468.okcdn.ru/video.m3u8?cmd=videoPlayerCdn",
      videos: [{ name: "hd", url: "https://vd468.okcdn.ru/hd.mp4" }],
    };
    const encoded = JSON.stringify({ flashvars: { metadata: JSON.stringify(innerMeta) } }).replace(
      /"/g,
      "&quot;",
    );
    let requestedUrl = "";
    const mockFetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(`<div data-options="${encoded}"></div>`, { status: 200 });
    }) as typeof fetch;

    assert.equal(OKRU_REFERER, "https://ok.ru/");
    assert.ok(DEFAULT_HOSTER_EXTRACTORS.some((e) => e.name === "okru"));
    assert.equal(
      findHosterExtractor("", "https://ok.ru/video/4736989530741")?.name,
      "okru",
    );

    const meta = await fetchOkRuMetadata("https://ok.ru/video/4736989530741?fromTime=41", mockFetch);
    assert.equal(requestedUrl, "https://ok.ru/videoembed/4736989530741");
    assert.equal(meta?.title, "Diario de un Chico en Apuros (2010)");

    const extractor = new OkRuExtractor();
    const candidates = await extractor.extractCandidates(
      "https://ok.ru/video/4736989530741",
      { fetchFn: mockFetch },
    );
    assert.deepEqual(candidates, [
      "https://vd468.okcdn.ru/video.m3u8?cmd=videoPlayerCdn",
      "https://vd468.okcdn.ru/hd.mp4",
    ]);
  });
});
