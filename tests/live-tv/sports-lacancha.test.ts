import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mapLacanchaHtmlToEvents } from "@/lib/live-tv/sports/providers/lacancha/mapper";
import { createLacanchaProvider } from "@/lib/live-tv/sports/providers/lacancha/index";
import {
  SportsDrmUnsupportedError,
  SportsProviderError,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";
import type { MediaUrlExtractor } from "@/lib/live-tv/sports/browser-pool";

const MOCK_LACANCHA_HTML = `
<!DOCTYPE html>
<html lang="es">
  <body>
    <section class="schedule">
      <article class="event-card" data-league="LaLiga" data-time="2026-04-19T19:00:00Z" data-live="true">
        <img src="/logos/laliga.png" alt="LaLiga" />
        <h3 class="event-title">Real Madrid vs Barcelona</h3>
        <div class="channels">
          <a href="/embed/rm-barca-1" data-channel="DAZN LaLiga">DAZN LaLiga HD</a>
          <a href="/embed/rm-barca-2" data-channel="ESPN 2 Latino">ESPN 2 Latino</a>
        </div>
      </article>
      <article class="event-card" data-league="Premier League">
        <time class="event-time">21:30</time>
        <h3 class="event-title">Arsenal vs Liverpool</h3>
        <div class="channels">
          <a href="https://lacancha.tv/embed/ars-liv-1">ESPN Deportes</a>
        </div>
      </article>
    </section>
  </body>
</html>
`;

function makeResponse(body: string, status = 200, contentType = "text/html"): Response {
  return new Response(body, {
    status,
    headers: { "content-type": contentType },
  });
}

describe("lacancha provider", () => {
  it("mapper extracts events, kickoff ISO timestamps, and multiple source options from mocked lacancha HTML", () => {
    const fixedNow = Date.parse("2026-04-19T19:30:00Z");

    const firstPass = mapLacanchaHtmlToEvents(MOCK_LACANCHA_HTML, {
      baseUrl: "https://lacancha.tv",
      nowMs: fixedNow,
    });
    const secondPass = mapLacanchaHtmlToEvents(MOCK_LACANCHA_HTML, {
      baseUrl: "https://lacancha.tv",
      nowMs: fixedNow,
    });

    assert.equal(firstPass.length, 2);

    const clasico = firstPass[0];
    assert.equal(clasico.providerId, "lacancha");
    assert.match(clasico.id, /^sports:lacancha:[a-f0-9]{16}$/);
    assert.equal(clasico.title, "Real Madrid vs Barcelona");
    assert.equal(clasico.league, "LaLiga");
    assert.equal(clasico.startsAt, "2026-04-19T19:00:00.000Z");
    assert.equal(clasico.isLive, true);
    assert.equal(clasico.logo, "https://lacancha.tv/logos/laliga.png");
    assert.equal(clasico.sources.length, 2);

    assert.match(clasico.sources[0].id, /^sports:lacancha:[a-f0-9]{16}$/);
    assert.equal(clasico.sources[0].id, secondPass[0].sources[0].id);
    assert.equal(clasico.sources[0].targetUrl, "https://lacancha.tv/embed/rm-barca-1");
    assert.equal(clasico.sources[0].channelHint, "DAZN LaLiga");

    assert.match(clasico.sources[1].id, /^sports:lacancha:[a-f0-9]{16}$/);
    assert.equal(clasico.sources[1].id, secondPass[0].sources[1].id);
    assert.notEqual(clasico.sources[0].id, clasico.sources[1].id);
    assert.equal(clasico.sources[1].channelHint, "ESPN 2 Latino");

    const premier = firstPass[1];
    assert.equal(premier.title, "Arsenal vs Liverpool");
    assert.equal(premier.league, "Premier League");
    assert.equal(premier.startsAt, "2026-04-19T21:30:00.000Z");
    assert.equal(premier.isLive, false);
    assert.equal(premier.sources.length, 1);
    assert.equal(premier.sources[0].channelHint, "ESPN Deportes");
  });

  it("mapper extracts real Next.js RSC self.__next_f.push agenda payload with embed_url and hlsUrl", () => {
    const rscPayload = JSON.stringify({
      agenda: [
        {
          key: "futbol",
          label: { es: "Fútbol" },
          events: [
            {
              id: "33471",
              name: "Borussia Dortmund vs. FC Augsburg",
              league: "Bundesliga",
              posterUrl: "https://static.ppvservices.st/assets/thumb/sample.jpg",
              startsAtMs: 1797085800000,
              isLive: true,
              alwaysLive: false,
              options: [
                {
                  id: "hub:1033471",
                  embed_name: "ESPN 2",
                  embed_url: "https://taifood-blog.asia/embed/bundesliga/dor-fca",
                  channel: { name: "ESPN 2", slug: "espn-2" },
                },
                {
                  id: "gen:espn-direct",
                  embed_name: "ESPN Directo",
                  embed_url: null,
                  hlsUrl: "https://cdn.example.test/live/espn/index.m3u8",
                  channel: { name: "ESPN", slug: "espn-directo" },
                },
              ],
            },
          ],
        },
      ],
    });
    const escapedChunk = JSON.stringify(`2c:${rscPayload}`);
    const rscHtml = `<!DOCTYPE html><html><body><script>self.__next_f.push([1,${escapedChunk}])</script></body></html>`;

    const events = mapLacanchaHtmlToEvents(rscHtml, {
      baseUrl: "https://lacancha.tv",
      nowMs: 1797086000000,
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].title, "Borussia Dortmund vs. FC Augsburg");
    assert.equal(events[0].league, "Bundesliga");
    assert.equal(events[0].isLive, true);
    assert.equal(events[0].startsAt, new Date(1797085800000).toISOString());
    assert.equal(events[0].sources.length, 2);
    assert.equal(
      events[0].sources[0].targetUrl,
      "https://taifood-blog.asia/embed/bundesliga/dor-fca",
    );
    assert.equal(events[0].sources[0].channelHint, "ESPN 2");
    assert.equal(
      events[0].sources[1].targetUrl,
      "https://cdn.example.test/live/espn/index.m3u8",
    );
    assert.equal(events[0].sources[1].channelHint, "ESPN");
  });

  it("getStream resolves direct .m3u8 + Referer/Origin via HTTP without invoking browserExtractor when embed HTML exposes the stream URL", async () => {
    let browserExtractorCalls = 0;
    const browserExtractor: MediaUrlExtractor = async () => {
      browserExtractorCalls += 1;
      throw new Error("browserExtractor should not be called");
    };

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://lacancha.tv/embed/rm-barca-1") {
        return makeResponse(`
          <html><body>
            <script>
              const playerConfig = { source: "https://edge.cdn-sports.test/live/ch1/master.m3u8?token=abc123" };
            </script>
          </body></html>
        `);
      }
      if (url === "https://edge.cdn-sports.test/live/ch1/master.m3u8?token=abc123") {
        return makeResponse(
          "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:6.0,\nseg001.ts\n",
          200,
          "application/vnd.apple.mpegurl",
        );
      }
      return makeResponse("Not found", 404);
    };

    const fixedNow = 1_750_000_000_000;
    const provider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetch,
      browserExtractor,
      nowFn: () => fixedNow,
    });

    const source: SportsSourceRef = {
      id: "sports:lacancha:0123456789abcdef",
      providerId: "lacancha",
      label: "DAZN LaLiga HD",
      targetUrl: "https://lacancha.tv/embed/rm-barca-1",
      channelHint: "DAZN LaLiga",
    };

    const resolved = await provider.resolveStream(source);

    assert.equal(browserExtractorCalls, 0);
    assert.equal(
      resolved.streamUrl,
      "https://edge.cdn-sports.test/live/ch1/master.m3u8?token=abc123",
    );
    assert.equal(resolved.format, "hls");
    assert.equal(resolved.headers.referer, "https://lacancha.tv/embed/rm-barca-1");
    assert.equal(resolved.headers.origin, "https://lacancha.tv");
    assert.ok(resolved.headers.userAgent && resolved.headers.userAgent.length > 0);
    assert.equal(resolved.expiresAt, fixedNow + 8 * 60_000);
  });

  it("getStream falls back to injected browserExtractor when HTTP HTML does not expose a direct .m3u8", async () => {
    let browserExtractorCalls = 0;
    let capturedTargetUrl = "";

    const browserExtractor: MediaUrlExtractor = async (targetUrl) => {
      browserExtractorCalls += 1;
      capturedTargetUrl = targetUrl;
      return {
        streamUrl: "https://dynamic-cdn.test/hls/stream.m3u8?sig=xyz",
        headers: {
          referer: "https://player-frame.test/embed",
          origin: "https://player-frame.test",
          userAgent: "TestAgent/1.0",
        },
        format: "hls",
      };
    };

    const mockFetch: typeof fetch = async () =>
      makeResponse("<html><body><div id='player'></div><script>bootObfuscatedPlayer();</script></body></html>");

    const fixedNow = 1_750_000_100_000;
    const provider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetch,
      browserExtractor,
      nowFn: () => fixedNow,
    });

    const source: SportsSourceRef = {
      id: "sports:lacancha:fedcba9876543210",
      providerId: "lacancha",
      label: "ESPN 2 Latino",
      targetUrl: "https://lacancha.tv/embed/obfuscated",
      channelHint: "ESPN 2 Latino",
    };

    const resolved = await provider.resolveStream(source);

    assert.equal(browserExtractorCalls, 1);
    assert.equal(capturedTargetUrl, "https://lacancha.tv/embed/obfuscated");
    assert.equal(resolved.streamUrl, "https://dynamic-cdn.test/hls/stream.m3u8?sig=xyz");
    assert.equal(resolved.headers.referer, "https://player-frame.test/embed");
    assert.equal(resolved.headers.origin, "https://player-frame.test");
    assert.equal(resolved.format, "hls");
    assert.equal(resolved.expiresAt, fixedNow + 8 * 60_000);
  });

  it("getStream throws SportsDrmUnsupportedError when manifest contains Widevine/PlayReady/ClearKey DRM or .mpd encrypted stream", async () => {
    const drmManifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:6",
      '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="data:text/plain;base64,AAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
      "#EXTINF:4.0,",
      "chunk1.m4s",
    ].join("\n");

    const mockFetchHlsDrm: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://lacancha.tv/embed/drm-hls") {
        return makeResponse(`<script>const src = "https://drm.cdn.test/live/widevine.m3u8";</script>`);
      }
      if (url === "https://drm.cdn.test/live/widevine.m3u8") {
        return makeResponse(drmManifest, 200, "application/vnd.apple.mpegurl");
      }
      return makeResponse("Not found", 404);
    };

    const providerHlsDrm = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetchHlsDrm,
      browserExtractor: async () => {
        throw new Error("should not fall back for DRM stream");
      },
    });

    await assert.rejects(
      () =>
        providerHlsDrm.resolveStream({
          id: "sports:lacancha:1111111111111111",
          providerId: "lacancha",
          label: "DRM HLS",
          targetUrl: "https://lacancha.tv/embed/drm-hls",
        }),
      (err: unknown) => {
        assert.ok(err instanceof SportsDrmUnsupportedError);
        assert.equal(err.providerId, "lacancha");
        return true;
      },
    );

    const mockFetchMpd: typeof fetch = async () =>
      makeResponse(`<script>const manifest = "https://drm.cdn.test/live/stream.mpd?enc=1";</script>`);

    const providerMpd = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetchMpd,
      browserExtractor: async () => {
        throw new Error("should not fall back for MPD DRM stream");
      },
    });

    await assert.rejects(
      () =>
        providerMpd.resolveStream({
          id: "sports:lacancha:2222222222222222",
          providerId: "lacancha",
          label: "DRM MPD",
          targetUrl: "https://lacancha.tv/embed/drm-mpd",
        }),
      (err: unknown) => {
        assert.ok(err instanceof SportsDrmUnsupportedError);
        assert.equal(err.providerId, "lacancha");
        return true;
      },
    );
  });

  it("getEvents fetches schedule HTML and wraps upstream HTTP/network failures in SportsProviderError", async () => {
    const okProvider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: async () => makeResponse(MOCK_LACANCHA_HTML),
      nowFn: () => Date.parse("2026-04-19T19:30:00Z"),
    });

    const events = await okProvider.getEvents();
    assert.equal(events.length, 2);
    assert.equal(events[0].title, "Real Madrid vs Barcelona");

    const httpErrorProvider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: async () => makeResponse("Service Unavailable", 503),
    });

    await assert.rejects(
      () => httpErrorProvider.getEvents(),
      (err: unknown) => {
        assert.ok(err instanceof SportsProviderError);
        assert.equal(err.providerId, "lacancha");
        assert.equal(err.code, "HTTP_ERROR");
        return true;
      },
    );
  });

  it("getStream follows iframe hops up to 2 levels before falling back to Playwright", async () => {
    let browserCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://lacancha.tv/embed/hop0") {
        return makeResponse(`<iframe src="https://frame1.test/player"></iframe>`);
      }
      if (url === "https://frame1.test/player") {
        return makeResponse(`<iframe src="/inner-frame"></iframe>`);
      }
      if (url === "https://frame1.test/inner-frame") {
        return makeResponse(`<script>load("https://hls.frame1.test/live/stream.m3u8");</script>`);
      }
      if (url === "https://hls.frame1.test/live/stream.m3u8") {
        return makeResponse("#EXTM3U\n#EXTINF:4,\nseg.ts\n", 200, "application/vnd.apple.mpegurl");
      }
      return makeResponse("Not found", 404);
    };

    const provider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetch,
      browserExtractor: async () => {
        browserCalls += 1;
        throw new Error("should not call browserExtractor");
      },
    });

    const resolved = await provider.resolveStream({
      id: "sports:lacancha:3333333333333333",
      providerId: "lacancha",
      label: "ESPN",
      targetUrl: "https://lacancha.tv/embed/hop0",
    });

    assert.equal(browserCalls, 0);
    assert.equal(resolved.streamUrl, "https://hls.frame1.test/live/stream.m3u8");
    assert.equal(resolved.headers.referer, "https://frame1.test/inner-frame");
    assert.equal(resolved.headers.origin, "https://frame1.test");
  });

  it("getStream rejects Playwright-extracted .m3u8 containing Widevine #EXT-X-KEY with SportsDrmUnsupportedError", async () => {
    const widevineManifest = [
      "#EXTM3U",
      "#EXT-X-VERSION:6",
      '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="data:text/plain;base64,AAA",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
      "#EXTINF:4.0,",
      "chunk1.m4s",
    ].join("\n");

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://lacancha.tv/embed/js-drm") {
        return makeResponse("<html><body><script>bootPlayer();</script></body></html>");
      }
      if (url === "https://drm-cdn.test/live/widevine.m3u8") {
        return makeResponse(widevineManifest, 200, "application/vnd.apple.mpegurl");
      }
      return makeResponse("Not found", 404);
    };

    const provider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: mockFetch,
      browserExtractor: async () => ({
        streamUrl: "https://drm-cdn.test/live/widevine.m3u8",
        headers: {
          referer: "https://lacancha.tv/embed/js-drm",
          origin: "https://lacancha.tv",
          userAgent: "TestAgent/1.0",
        },
        format: "hls",
      }),
    });

    await assert.rejects(
      () =>
        provider.resolveStream({
          id: "sports:lacancha:4444444444444444",
          providerId: "lacancha",
          label: "Playwright DRM HLS",
          targetUrl: "https://lacancha.tv/embed/js-drm",
        }),
      (err: unknown) => {
        assert.ok(err instanceof SportsDrmUnsupportedError);
        assert.equal(err.providerId, "lacancha");
        return true;
      },
    );
  });

  it("getStream does not invoke browserExtractor when signal is already aborted after HTTP attempt", async () => {
    const controller = new AbortController();
    let browserCalls = 0;

    const provider = createLacanchaProvider({
      baseUrl: "https://lacancha.tv",
      fetchFn: async () => {
        controller.abort(new Error("caller cancelled"));
        throw new Error("aborted");
      },
      browserExtractor: async () => {
        browserCalls += 1;
        throw new Error("should not be invoked");
      },
    });

    await assert.rejects(
      () =>
        provider.resolveStream(
          {
            id: "sports:lacancha:5555555555555555",
            providerId: "lacancha",
            label: "Aborted Source",
            targetUrl: "https://lacancha.tv/embed/aborted",
          },
          controller.signal,
        ),
      /aborted/i,
    );
    assert.equal(browserCalls, 0);
  });
});
