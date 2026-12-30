import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { searchOkRuSuggestions } from "@/services/okru-search.service";

function buildEmbedHtml(params: {
  title: string;
  duration: number;
  hlsUrl?: string;
  mp4Url?: string;
}): string {
  const metadata = {
    movie: {
      title: params.title,
      duration: params.duration,
    },
    ...(params.hlsUrl ? { hlsManifestUrl: params.hlsUrl } : {}),
    videos: params.mp4Url ? [{ name: "hd", url: params.mp4Url }] : [],
  };
  const encoded = JSON.stringify({
    flashvars: { metadata: JSON.stringify(metadata) },
  }).replace(/"/g, "&quot;");
  return `<html><body><div data-options="${encoded}"></div></body></html>`;
}

describe("okru-search.service", () => {
  it("extracts plain and URL-encoded ok.ru IDs, filters unplayable videos, and ranks by duration and year match", async () => {
    const ddgHtml = `
      <html><body>
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fok.ru%2Fvideo%2F1111111111111">Trailer</a>
        <a class="result__a" href="https://ok.ru/video/2222222222222">Sequel 2011</a>
        <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fok.ru%2Fvideo%2F3333333333333">Dead Video</a>
        <a class="result__a" href="https://ok.ru/video/4736989530741?fromTime=12">2010 Movie</a>
        <a class="result__a" href="https://ok.ru/video/4736989530741">Duplicate</a>
      </body></html>
    `;

    const embeds: Record<string, string> = {
      "1111111111111": buildEmbedHtml({
        title: "El diario de un chico en apuros Trailer Oficial",
        duration: 180, // 3 min trailer
        hlsUrl: "https://vd1.okcdn.ru/trailer.m3u8",
      }),
      "2222222222222": buildEmbedHtml({
        title: "El diario de un chico en apuros 2: Las reglas de Rodrick (2011)",
        duration: 6000, // 100 min sequel
        hlsUrl: "https://vd2.okcdn.ru/sequel.m3u8",
      }),
      "3333333333333": buildEmbedHtml({
        title: "Video sin stream",
        duration: 5600,
      }),
      "4736989530741": buildEmbedHtml({
        title: "El diario de un chico en apuros (2010) Latino HD",
        duration: 5580, // 93 min exact match
        hlsUrl: "https://vd3.okcdn.ru/movie2010.m3u8",
      }),
    };

    const mockFetch = (async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.startsWith("https://html.duckduckgo.com/html/")) {
        return new Response(ddgHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      const match = url.match(/ok\.ru\/videoembed\/(\d+)/);
      if (match && embeds[match[1]]) {
        return new Response(embeds[match[1]], {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const result = await searchOkRuSuggestions(
      {
        title: "El diario de un chico en apuros",
        year: "2010",
        mediaType: "movie",
        runtimeMinutes: 94,
      },
      { fetchFn: mockFetch },
    );

    assert.equal(result.warning, undefined);
    assert.equal(result.suggestions.length, 3);
    assert.equal(result.suggestions[0].videoId, "4736989530741");
    assert.equal(result.suggestions[0].embedUrl, "https://ok.ru/videoembed/4736989530741");
    assert.equal(result.suggestions[0].hasHls, true);
    assert.equal(result.suggestions[0].durationSeconds, 5580);
    // Dead video (3333333333333) must be excluded
    assert.ok(!result.suggestions.some((s) => s.videoId === "3333333333333"));
    // Trailer (3 min) must rank below full-length movies
    assert.equal(result.suggestions[result.suggestions.length - 1].videoId, "1111111111111");
  });

  it("returns empty suggestions with friendly Spanish warning on DuckDuckGo CAPTCHA or 429/403 without throwing", async () => {
    const challengeFetch = (async () =>
      new Response(
        '<html><body><div class="anomaly-modal">Unfortunately, bots use DuckDuckGo too.</div></body></html>',
        { status: 202, headers: { "content-type": "text/html" } },
      )) as typeof fetch;

    const challengeResult = await searchOkRuSuggestions(
      { title: "Dexter", mediaType: "serie", season: 8, episode: 8 },
      { fetchFn: challengeFetch },
    );

    assert.deepEqual(challengeResult.suggestions, []);
    assert.ok(challengeResult.warning && challengeResult.warning.length > 10);

    const rateLimitFetch = (async () =>
      new Response("Too Many Requests", { status: 429 })) as typeof fetch;

    const rateLimitResult = await searchOkRuSuggestions(
      { title: "Dexter", mediaType: "serie", season: 8, episode: 8 },
      { fetchFn: rateLimitFetch },
    );

    assert.deepEqual(rateLimitResult.suggestions, []);
    assert.ok(rateLimitResult.warning && rateLimitResult.warning.length > 10);
  });

  it("falls back to query without 'latino' only when the first query succeeds with zero OK.ru IDs", async () => {
    const queriedUrls: string[] = [];
    const mockFetch = (async (input: URL | RequestInfo) => {
      const url = String(input);
      queriedUrls.push(url);
      if (url.includes("latino")) {
        return new Response("<html><body>No results</body></html>", { status: 200 });
      }
      if (url.startsWith("https://html.duckduckgo.com/html/")) {
        return new Response(
          '<a href="https://ok.ru/video/9390937999998">Result</a>',
          { status: 200 },
        );
      }
      return new Response(
        buildEmbedHtml({
          title: "Diary of a Wimpy Kid 2010",
          duration: 5600,
          hlsUrl: "https://vd9.okcdn.ru/video.m3u8",
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const result = await searchOkRuSuggestions(
      { title: "Diary of a Wimpy Kid", year: "2010", mediaType: "movie", runtimeMinutes: 94 },
      { fetchFn: mockFetch },
    );

    assert.equal(result.suggestions.length, 1);
    assert.equal(result.suggestions[0].videoId, "9390937999998");
    assert.equal(
      queriedUrls.filter((u) => u.startsWith("https://html.duckduckgo.com/html/")).length,
      2,
    );
  });

  it("returns friendly warning instead of throwing when DuckDuckGo response body read aborts", async () => {
    const abortingFetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => {
        throw new Error("socket hang up");
      },
    })) as unknown as typeof fetch;

    const result = await searchOkRuSuggestions(
      { title: "Dexter", mediaType: "serie", season: 8, episode: 8 },
      { fetchFn: abortingFetch },
    );

    assert.deepEqual(result.suggestions, []);
    assert.ok(result.warning && result.warning.length > 10);
  });

  it("includes maxQualityHeight and availableQualities and ranks 1080p above 360p for equal duration", async () => {
    const ddgHtml = `
      <a href="https://ok.ru/video/5555555555551">Low copy</a>
      <a href="https://ok.ru/video/5555555555552">HD copy</a>
    `;

    const buildWithVideos = (title: string, videos: { name: string; url: string }[]) => {
      const encoded = JSON.stringify({
        flashvars: {
          metadata: JSON.stringify({
            movie: { title, duration: 5580 },
            hlsManifestUrl: "https://vd1.okcdn.ru/video.m3u8",
            videos,
          }),
        },
      }).replace(/"/g, "&quot;");
      return `<div data-options="${encoded}"></div>`;
    };

    const mockFetch = (async (input: URL | RequestInfo) => {
      const url = String(input);
      if (url.startsWith("https://html.duckduckgo.com/html/")) {
        return new Response(ddgHtml, { status: 200 });
      }
      if (url.includes("5555555555551")) {
        return new Response(
          buildWithVideos("El diario de un chico en apuros (2010) Latino", [
            { name: "low", url: "https://vd1.okcdn.ru/360.mp4" },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("5555555555552")) {
        return new Response(
          buildWithVideos("El diario de un chico en apuros (2010) Latino", [
            { name: "sd", url: "https://vd2.okcdn.ru/480.mp4" },
            { name: "full", url: "https://vd2.okcdn.ru/1080.mp4" },
          ]),
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const result = await searchOkRuSuggestions(
      {
        title: "El diario de un chico en apuros",
        year: "2010",
        mediaType: "movie",
        runtimeMinutes: 94,
      },
      { fetchFn: mockFetch },
    );

    assert.equal(result.suggestions.length, 2);
    assert.equal(result.suggestions[0].videoId, "5555555555552");
    assert.equal(result.suggestions[0].maxQualityHeight, 1080);
    assert.deepEqual(result.suggestions[0].availableQualities, ["480p", "1080p"]);
    assert.equal(result.suggestions[1].videoId, "5555555555551");
    assert.equal(result.suggestions[1].maxQualityHeight, 360);
  });
});
