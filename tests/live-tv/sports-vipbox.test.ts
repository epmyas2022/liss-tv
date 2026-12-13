import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decodeVipboxEncodedField,
  parseVipboxEventsHtml,
  VipboxSportsProvider,
} from "@/lib/live-tv/sports/providers/vipbox/index";
import {
  SportsDrmUnsupportedError,
  SportsProviderError,
  SportsStreamNotFoundError,
} from "@/lib/live-tv/sports/types";

const SAMPLE_LIST_HTML = `
<html><body>
  <details class="col-12 disclosure" tv-data-events-row>
    <summary class="event-summary" title="Real Madrid vs Osasuna">
      <a class="mb-1 text-start text-rose" data-bs-target="#1" href="/football/real-madrid-vs-osasuna-stream-live" title="Real Madrid vs Osasuna">
        <span class="align-bottom me-2 event-icon spain "></span>
        <time content="2026-12-13T20:00+00:00" class="tv_time">20:00</time> Real Madrid vs Osasuna
      </a>
    </summary>
  </details>
  <details class="col-12 disclosure" tv-data-events-row>
    <summary class="event-summary" title="Arsenal vs Chelsea">
      <a class="mb-1 text-start text-light" data-bs-target="#2" href="/football/arsenal-vs-chelsea-stream-live" title="Arsenal vs Chelsea">
        <span class="align-bottom me-2 event-icon england "></span>
        <time content="2026-12-13T22:30+00:00" class="tv_time">22:30</time> Arsenal vs Chelsea
      </a>
    </summary>
  </details>
</body></html>
`;

function makeMatchPageHtml(options: {
  playToken: string;
  pldm?: string;
  openUris?: string[];
}): string {
  const buttons = (options.openUris ?? [])
    .map((uri) => `<button data-openuri="${uri}">Stream</button>`)
    .join("");
  return `
    <html><body>
      ${buttons}
      <script>
        const siteConfig = {"csrf":"csrf-token-1","csrf_ip":"enc-ip-1","sec_expires":"1797209000","sec_hash":"hash-1"};
      </script>
      <script
        src="https://sts.ninguno.cc/scripts/v2/embedv4.min.js"
        data-pldm="${options.pldm ?? "ninguno.cc"}"
        data-fallback-domains="myawsgame.sbs"
        data-gc="football"
        data-pid="6"
        data-play="${options.playToken}"
        data-player="jw">
      </script>
    </body></html>
  `;
}

function makeHlsEmbedHtml(streamUrl: string, secTokenUrl: string): string {
  const encodedStream = Buffer.from(streamUrl, "utf8").toString("base64");
  const encodedSec = Buffer.from(secTokenUrl, "utf8").toString("base64");
  const encodedCsrf = Buffer.from("secret-csrf-header", "utf8").toString("base64");
  const cfg = {
    jwp123: {
      urlSource: encodedStream,
      secTokenUrl: encodedSec,
      sCode: "sv2.abc",
      strUnqId: "spa10hd",
      expireTs: 1797205000,
      device_id: "stlan-dev-1",
      session_id: "sess-1",
      edgeHostId: "s-c1",
      csrf_token: encodedCsrf,
      tokenName: "X-CSRF-Auth",
      tokenName_2: "Accept",
      tokenValue_2: "application/json",
      kelVal: "abc123",
    },
  };
  return `<html><body><script>window.SecKeyPlayerConfig=${JSON.stringify(cfg)};</script></body></html>`;
}

const DRM_EMBED_HTML = `
<html><body><script>
window.STUDY_CONFIG={"source":{"dash":"https://otte.cache.aiv-cdn.net/cenc.mpd","drm":{"clearkey":[{"kid":"1","key":"2"}]}}};
</script></body></html>
`;

describe("VipboxSportsProvider", () => {
  it("parses live and upcoming football events with league, timestamp, and 3 slot sources", () => {
    const events = parseVipboxEventsHtml(SAMPLE_LIST_HTML);
    assert.equal(events.length, 2);

    const liveEvent = events[0];
    assert.equal(liveEvent.providerId, "vipbox");
    assert.equal(liveEvent.title, "Real Madrid vs Osasuna");
    assert.equal(liveEvent.league, "España / LaLiga");
    assert.equal(liveEvent.startsAt, "2026-12-13T20:00+00:00");
    assert.equal(liveEvent.isLive, true);
    assert.equal(liveEvent.sources.length, 3);
    assert.equal(
      liveEvent.sources[0]?.targetUrl,
      "https://www.vipboxtv.st/football/real-madrid-vs-osasuna-stream-live#slot=1",
    );
    assert.equal(
      liveEvent.sources[1]?.targetUrl,
      "https://www.vipboxtv.st/football/real-madrid-vs-osasuna-stream-live#slot=2",
    );

    const upcoming = events[1];
    assert.equal(upcoming.title, "Arsenal vs Chelsea");
    assert.equal(upcoming.league, "Inglaterra / Premier");
    assert.equal(upcoming.isLive, false);
  });

  it("decodes base64 strings, ASCII byte arrays, and plain URLs", () => {
    const raw = "https://s-c1.example/master.m3u8";
    const b64 = Buffer.from(raw, "utf8").toString("base64");
    const asciiArr = Array.from(b64, (ch) => ch.charCodeAt(0));

    assert.equal(decodeVipboxEncodedField(raw), raw);
    assert.equal(decodeVipboxEncodedField(b64), raw);
    assert.equal(decodeVipboxEncodedField(asciiArr), raw);
  });

  it("skips DASH+ClearKey streams and dead edges to resolve the requested HLS slot", async () => {
    const nowMs = 1_797_200_000_000;
    const authHeadersCaptured: Record<string, string> = {};

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://www.vipboxtv.st/football/real-madrid-vs-osasuna-stream-live") {
        return new Response(
          makeMatchPageHtml({
            playToken: "play-drm-1",
            openUris: [
              "/football/1/stream-real-madrid-vs-osasuna-live",
              "/football/2/stream-real-madrid-vs-osasuna-live",
              "/football/3/stream-real-madrid-vs-osasuna-live",
              "/football/4/stream-real-madrid-vs-osasuna-live",
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/football/1/stream-real-madrid-vs-osasuna-live")) {
        return new Response(makeMatchPageHtml({ playToken: "play-drm-1" }), { status: 200 });
      }
      if (url.endsWith("/football/2/stream-real-madrid-vs-osasuna-live")) {
        return new Response(makeMatchPageHtml({ playToken: "play-dead-edge" }), { status: 200 });
      }
      if (url.endsWith("/football/3/stream-real-madrid-vs-osasuna-live")) {
        return new Response(makeMatchPageHtml({ playToken: "play-hls-1", pldm: "ninguno.cc" }), {
          status: 200,
        });
      }
      if (url.endsWith("/football/4/stream-real-madrid-vs-osasuna-live")) {
        return new Response(makeMatchPageHtml({ playToken: "play-hls-2", pldm: "posamari.me" }), {
          status: 200,
        });
      }
      if (url === "https://ninguno.cc/vimpl/football" || url === "https://posamari.me/vimpl/football") {
        const body = String(init?.body ?? "");
        const payloadParam = new URLSearchParams(body).get("payload") ?? "";
        const payload = JSON.parse(Buffer.from(payloadParam, "base64").toString("utf8")) as {
          vimg: string;
        };
        if (payload.vimg === "play-drm-1") {
          return new Response(DRM_EMBED_HTML, { status: 200 });
        }
        if (payload.vimg === "play-dead-edge") {
          return new Response(
            makeHlsEmbedHtml("https://dead-edge.example/master.m3u8", "https://seckyes.cc"),
            { status: 200 },
          );
        }
        if (payload.vimg === "play-hls-1") {
          return new Response(
            makeHlsEmbedHtml("https://edge-1.example/master.m3u8", "https://seckyes.cc"),
            { status: 200 },
          );
        }
        if (payload.vimg === "play-hls-2") {
          return new Response(
            makeHlsEmbedHtml("https://edge-2.example/master.m3u8", "https://seckyes.cc"),
            { status: 200 },
          );
        }
      }
      if (url.startsWith("https://seckyes.cc")) {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        Object.assign(authHeadersCaptured, hdrs);
        return new Response(
          JSON.stringify({
            success: true,
            valid_until: Math.floor(nowMs / 1000) + 300,
            refresh_after: 300,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://dead-edge.example/master.m3u8") {
        return new Response("timeout", { status: 504 });
      }
      if (url === "https://edge-1.example/master.m3u8" || url === "https://edge-2.example/master.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3500000\n720.m3u8\n", {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    };

    const provider = new VipboxSportsProvider({
      fetchFn: fakeFetch,
      nowFn: () => nowMs,
    });

    const slot1 = await provider.resolveStream({
      id: "sports:vipbox:1",
      providerId: "vipbox",
      label: "Señal 1",
      targetUrl: "https://www.vipboxtv.st/football/real-madrid-vs-osasuna-stream-live#slot=1",
    });
    assert.equal(slot1.streamUrl, "https://edge-1.example/master.m3u8");
    assert.equal(slot1.format, "hls");
    assert.equal(slot1.headers.origin, "https://ninguno.cc");
    assert.equal(slot1.headers.referer, "https://ninguno.cc/");
    assert.equal(authHeadersCaptured["X-CSRF-Auth"], "secret-csrf-header");
    assert.equal(slot1.expiresAt, nowMs + (300 - 45) * 1000);

    const slot2 = await provider.resolveStream({
      id: "sports:vipbox:2",
      providerId: "vipbox",
      label: "Señal 2",
      targetUrl: "https://www.vipboxtv.st/football/real-madrid-vs-osasuna-stream-live#slot=2",
    });
    assert.equal(slot2.streamUrl, "https://edge-2.example/master.m3u8");
    assert.equal(slot2.headers.origin, "https://posamari.me");
  });

  it("throws SportsDrmUnsupportedError when only ClearKey DASH streams exist", async () => {
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/football/")) {
        return new Response(makeMatchPageHtml({ playToken: "only-drm" }), { status: 200 });
      }
      if (url.includes("/vimpl/")) {
        return new Response(DRM_EMBED_HTML, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const provider = new VipboxSportsProvider({ fetchFn: fakeFetch });
    await assert.rejects(
      () =>
        provider.resolveStream({
          id: "sports:vipbox:drm",
          providerId: "vipbox",
          label: "Señal 1",
          targetUrl: "https://www.vipboxtv.st/football/only-drm-stream-live#slot=1",
        }),
      (err: unknown) => err instanceof SportsDrmUnsupportedError,
    );
  });

  it("throws SportsProviderError on schedule HTTP failure and SportsStreamNotFoundError when event page fails", async () => {
    const fakeFetch: typeof fetch = async () => new Response("error", { status: 503 });
    const provider = new VipboxSportsProvider({ fetchFn: fakeFetch });

    await assert.rejects(
      () => provider.getEvents(),
      (err: unknown) => err instanceof SportsProviderError,
    );
    await assert.rejects(
      () =>
        provider.resolveStream({
          id: "sports:vipbox:missing",
          providerId: "vipbox",
          label: "Señal 1",
          targetUrl: "https://www.vipboxtv.st/football/missing-stream-live#slot=1",
        }),
      (err: unknown) => err instanceof SportsStreamNotFoundError,
    );
  });
});
