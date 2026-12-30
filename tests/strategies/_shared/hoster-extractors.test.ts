import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  DoodstreamExtractor,
  StreamwishExtractor,
  VidhideExtractor,
  VimeosExtractor,
  VoeExtractor,
  checkHlsManifestHealth,
  findHosterExtractor,
  getHosterPriority,
} from "../../../strategies/_shared/extractors/index.ts";
import {
  isDeadCdn,
  unpackDeanEdwards,
} from "../../../strategies/_shared/extractors/dean-edwards.ts";

test("DEFAULT_HOSTER_EXTRACTORS enforces Streamwish (0) < Doodstream (1) < VOE (2) < Vidhide (3) < Vimeos (4) priority and matches hoster aliases", () => {
  assert.equal(getHosterPriority("streamwish"), 0);
  assert.equal(getHosterPriority("hanerix"), 0);
  assert.equal(getHosterPriority("doodstream"), 1);
  assert.equal(getHosterPriority("d000d", "https://my3cloud.com/e/abc"), 1);
  assert.equal(getHosterPriority("voe"), 2);
  assert.equal(getHosterPriority("vidhide"), 3);
  assert.equal(getHosterPriority("vimeos"), 4);
  assert.equal(getHosterPriority("custom-label", "https://vimeos.net/embed-abc.html"), 4);
  assert.equal(getHosterPriority("unknown-host"), Number.MAX_SAFE_INTEGER);
  assert.equal(findHosterExtractor("custom-label", "https://vimeos.net/embed-abc.html")?.name, "vimeos");
  assert.equal(findHosterExtractor("hglink", "https://hglink.to/e/abc")?.name, "streamwish");
  assert.equal(findHosterExtractor("doodstream", "https://doodstream.com/e/abc")?.name, "doodstream");
  assert.equal(findHosterExtractor("morencius", "https://morencius.com/embed/abc")?.name, "vidhide");
  assert.equal(DEFAULT_HOSTER_EXTRACTORS.length, 11);
  assert.deepEqual(
    DEFAULT_HOSTER_EXTRACTORS.map((e) => e.name),
    [
      "vidara",
      "fastream",
      "streamwish",
      "doodstream",
      "voe",
      "vidhide",
      "dropload",
      "supervideo",
      "vimeos",
      "okru",
      "mediafire",
    ],
  );
});

test("VoeExtractor fast-fails cleanly on Altcha human-verification challenge pages", async () => {
  const challengeHtml = `
    <html><head><title>Confirm you&#039;re human to start the video.</title></head>
    <body>
      <altcha-widget challenge="https://allisonargueworker.com/chal"></altcha-widget>
      <script>var decoy = "${Buffer.from("https://decoy.example/master.m3u8").toString("base64")}";</script>
    </body></html>
  `;
  const mockFetch = (async () => new Response(challengeHtml, { status: 200 })) as typeof fetch;
  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://allisonargueworker.com/e/abc", {
    fetchFn: mockFetch,
  });
  assert.equal(result, null);
});

test("VimeosExtractor injects caller referer and extracts packed master.m3u8", async () => {
  let seenReferer: string | undefined;
  const mockHtml = `
    <script>
      eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c+'\\\\b','g'),k[c]);return p}('jwplayer("vplayer").setup({sources:[{file:"https://p7.vimeos.zip/hls2/03/00015/8qk9cev8uoem_,l,n,h,x,.urlset/master.m3u8?t=tok1&e=43200"}]});',0,0,''.split('|')))
    </script>
  `;
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenReferer = (init?.headers as Record<string, string> | undefined)?.Referer;
    return new Response(mockHtml, { status: 200 });
  }) as typeof fetch;

  const extractor = new VimeosExtractor();
  const result = await extractor.extract("https://vimeos.net/embed-8qk9cev8uoem.html", {
    referer: "https://example.org/",
    fetchFn: mockFetch,
  });

  assert.equal(
    result,
    "https://p7.vimeos.zip/hls2/03/00015/8qk9cev8uoem_,l,n,h,x,.urlset/master.m3u8?t=tok1&e=43200",
  );
  assert.equal(seenReferer, "https://example.org/");
});

test("VidhideExtractor injects caller referer instead of hardcoding any provider domain", async () => {
  let seenReferer: string | undefined;
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenReferer = (init?.headers as Record<string, string> | undefined)?.Referer;
    return new Response('var links = { hls: "https://cdn.example.com/hls/master.m3u8" };', {
      status: 200,
    });
  }) as typeof fetch;

  const extractor = new VidhideExtractor();
  const result = await extractor.extract("https://morencius.com/embed/abc", {
    referer: "https://pelismart.mov/",
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.example.com/hls/master.m3u8");
  assert.equal(seenReferer, "https://pelismart.mov/");
});

test("VidhideExtractor omits Referer header when caller does not provide one and filters dead CDNs", async () => {
  let hasRefererHeader = false;
  const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    hasRefererHeader = "Referer" in headers;
    return new Response('var links = { hls: "https://clean.example.com/master.m3u8" };', {
      status: 200,
    });
  }) as typeof fetch;

  const extractor = new VidhideExtractor();
  const url = await extractor.extract("https://morencius.com/embed/no-ref", {
    fetchFn: mockFetch,
  });
  assert.equal(url, "https://clean.example.com/master.m3u8");
  assert.equal(hasRefererHeader, false);
  assert.equal(isDeadCdn("https://sub.radiantgroveproduction.cfd/master.txt"), true);
  assert.equal(isDeadCdn("https://sub.riverstonelearninghub.sbs/master.txt"), true);
});

test("VoeExtractor injects caller referer and terminates cyclic window.location.href redirects safely", async () => {
  let calls = 0;
  let seenReferer: string | undefined;
  const loopFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    seenReferer = (init?.headers as Record<string, string> | undefined)?.Referer;
    return new Response('<script>window.location.href = "https://voe.sx/e/loop";</script>', {
      status: 200,
    });
  }) as typeof fetch;

  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://voe.sx/e/loop", {
    referer: "https://pelismart.mov/",
    fetchFn: loopFetch,
  });

  assert.equal(result, null);
  assert.equal(seenReferer, "https://pelismart.mov/");
  assert.ok(calls <= 4, `Expected bounded redirect hops, got ${calls}`);
});

test("StreamwishExtractor uses injected referer candidate after origin/no-referer and recovers via alternate mirror", async () => {
  const seenReferers: (string | undefined)[] = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString();
    seenReferers.push((init?.headers as Record<string, string> | undefined)?.Referer);
    if (url.includes("hglink.to")) {
      return new Response('<div class="loading-container">Page is loading</div>', { status: 200 });
    }
    if (url.includes("hanerix.com")) {
      return new Response('var links = { hls: "https://cdn.hanerix.com/master.m3u8" };', {
        status: 200,
      });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const extractor = new StreamwishExtractor();
  const result = await extractor.extract("https://hglink.to/e/xyz", {
    referer: "https://pelismart.mov/",
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.hanerix.com/master.m3u8");
  assert.ok(seenReferers.includes("https://pelismart.mov/"));
  assert.ok(!seenReferers.includes("https://megadede.mobi/"));
});

test("unpackDeanEdwards decodes standard P.A.C.K.E.R payload", () => {
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0 1="2://3.4/5.6";',7,7,'var|u|https|cdn|test|master|m3u8'.split('|')))`;
  assert.equal(unpackDeanEdwards(packed), 'var u="https://cdn.test/master.m3u8";');
});

function encodeVoeJsonPayload(payload: Record<string, unknown>): string {
  const b64Inner = Buffer.from(JSON.stringify(payload), "utf-8").toString("base64");
  const reversed = b64Inner.split("").reverse().join("");
  const shifted = [...reversed]
    .map((ch) => String.fromCharCode(ch.charCodeAt(0) + 3))
    .join("");
  const b64Outer = Buffer.from(shifted, "utf-8").toString("base64");
  const withNoise = `${b64Outer.slice(0, 4)}^^${b64Outer.slice(4, 10)}@$` + `${b64Outer.slice(10)}#&`;
  return withNoise.replace(/[a-zA-Z]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= 97 ? 97 : 65;
    return String.fromCharCode(((code - base + 13) % 26) + base);
  });
}

test("VoeExtractor decodes obfuscated application/json script payload source URL", async () => {
  const encoded = encodeVoeJsonPayload({
    source: "https://cdn.voe-test.example/engine/hls2/master.m3u8?t=abc",
    fallback: "https://cdn.voe-test.example/fallback/master.m3u8",
  });
  const html = `<html><body><script type="application/json">${JSON.stringify([encoded])}</script></body></html>`;
  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://voe.sx/e/test123", {
    referer: "https://pelismart.mov/",
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.voe-test.example/engine/hls2/master.m3u8?t=abc");
});

test("VoeExtractor uses fallback URL from application/json payload when source is missing", async () => {
  const encoded = encodeVoeJsonPayload({
    fallback: "https://cdn.voe-test.example/fallback/index.m3u8",
  });
  const html = `<script type="application/json">${JSON.stringify([encoded])}</script>`;
  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://voe.sx/e/fallback123", {
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://cdn.voe-test.example/fallback/index.m3u8");
});

test("VoeExtractor ignores malformed application/json script and falls back to legacy hls match", async () => {
  const html = `
    <script type="application/json">{not valid json</script>
    <script type="application/json">["not-a-valid-voe-token"]</script>
    <script>var sources = { 'hls': 'https://legacy.voe-test.example/stream.m3u8' };</script>
  `;
  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const extractor = new VoeExtractor();
  const result = await extractor.extract("https://voe.sx/e/legacy123", {
    fetchFn: mockFetch,
  });

  assert.equal(result, "https://legacy.voe-test.example/stream.m3u8");
});

test("VoeExtractor and VidhideExtractor attach AbortSignal timeouts to fetch requests", async () => {
  let voeHasSignal = false;
  const voeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    voeHasSignal = init?.signal instanceof AbortSignal;
    return new Response("var s = { 'hls': 'https://cdn.voe.example/master.m3u8' };", {
      status: 200,
    });
  }) as typeof fetch;

  await new VoeExtractor().extract("https://voe.sx/e/sig1", { fetchFn: voeFetch });
  assert.equal(voeHasSignal, true);

  let vidhideHasSignal = false;
  const vidhideFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    vidhideHasSignal = init?.signal instanceof AbortSignal;
    return new Response('var links = { hls: "https://cdn.vidhide.example/master.m3u8" };', {
      status: 200,
    });
  }) as typeof fetch;

  await new VidhideExtractor().extract("https://morencius.com/embed/sig1", {
    fetchFn: vidhideFetch,
  });
  assert.equal(vidhideHasSignal, true);
});

test("StreamwishExtractor bounds mirror fallback attempts to 4 distinct mirrors", async () => {
  const triedHosts = new Set<string>();
  const deadFetch = (async (input: RequestInfo | URL) => {
    triedHosts.add(new URL(input.toString()).hostname);
    return new Response("blocked", { status: 403 });
  }) as typeof fetch;

  const result = await new StreamwishExtractor().extract("https://hglink.to/e/dead123", {
    referer: "https://megadede.mobi/",
    fetchFn: deadFetch,
  });

  assert.equal(result, null);
  assert.ok(triedHosts.size <= 5, `Expected at most 5 hosts tried, got ${triedHosts.size}`);
});

test("StreamwishExtractor short-circuits remaining referer candidates when a host times out", async () => {
  const callsPerHost = new Map<string, number>();
  const timeoutFetch = (async (input: RequestInfo | URL) => {
    const host = new URL(input.toString()).hostname;
    callsPerHost.set(host, (callsPerHost.get(host) ?? 0) + 1);
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  }) as typeof fetch;

  const result = await new StreamwishExtractor().extract("https://hglink.to/e/timeout123", {
    referer: "https://megadede.mobi/",
    fetchFn: timeoutFetch,
  });

  assert.equal(result, null);
  for (const [host, count] of callsPerHost.entries()) {
    assert.equal(count, 1, `Expected 1 attempt on timed-out host ${host}, got ${count}`);
  }
});

test("StreamwishExtractor prioritizes direct hls2 over hls4 and exposes all candidates via extractCandidates", async () => {
  const html = `
    <script>
      var links = {
        hls4: "/stream/tiktok-proxy/master.m3u8",
        hls3: "https://mirror.space/hls3/master.txt",
        hls2: "https://node1.premilkyway.com/hls2/master.m3u8"
      };
    </script>
  `;
  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const extractor = new StreamwishExtractor();
  const candidates = await extractor.extractCandidates("https://hanerix.com/e/abc123", {
    fetchFn: mockFetch,
  });

  assert.deepEqual(candidates, [
    "https://node1.premilkyway.com/hls2/master.m3u8",
    "https://mirror.space/hls3/master.txt",
    "https://hanerix.com/stream/tiktok-proxy/master.m3u8",
  ]);
  const primary = await extractor.extract("https://hanerix.com/e/abc123", {
    fetchFn: mockFetch,
  });
  assert.equal(primary, "https://node1.premilkyway.com/hls2/master.m3u8");
});

test("VidhideExtractor deprioritizes degraded acek-cdn hls2 behind hls4 and returns all candidates", async () => {
  const html = `
    <script>
      var links = {
        hls2: "https://hi3.acek-cdn.com/hls2/master.m3u8",
        hls4: "/stream/good-proxy/master.m3u8",
        hls3: "https://backup.example.com/hls3/master.txt"
      };
    </script>
  `;
  const mockFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

  const extractor = new VidhideExtractor();
  const candidates = await extractor.extractCandidates("https://morencius.com/embed/xyz", {
    fetchFn: mockFetch,
  });

  assert.deepEqual(candidates, [
    "https://backup.example.com/hls3/master.txt",
    "https://morencius.com/stream/good-proxy/master.m3u8",
    "https://hi3.acek-cdn.com/hls2/master.m3u8",
  ]);
});

test("DoodstreamExtractor resolves pass_md5 MP4 URL using redirected embed origin and fast-fails on challenge HTML", async () => {
  const seenRequests: Array<{ url: string; referer?: string }> = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const referer = (init?.headers as Record<string, string> | undefined)?.Referer;
    seenRequests.push({ url, referer });

    if (url === "https://doodstream.com/e/btxw1qdc8mj7") {
      const res = new Response(
        `<html><script>$.get('/pass_md5/175596571-1-1-1797713402-abc/tok123xyz', function(data){});</script></html>`,
        { status: 200 },
      );
      Object.defineProperty(res, "url", { value: "https://my3cloud.com/e/btxw1qdc8mj7" });
      return res;
    }

    if (url === "https://my3cloud.com/pass_md5/175596571-1-1-1797713402-abc/tok123xyz") {
      return new Response("https://ck601fl.cloudatacdn.com/u5kj/video~", { status: 200 });
    }

    if (url.includes("challenge")) {
      return new Response("<html><title>Just a moment...</title><altcha-widget></altcha-widget></html>", {
        status: 200,
      });
    }

    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const extractor = new DoodstreamExtractor();
  assert.equal(extractor.mediaType, "mp4");

  const mp4Url = await extractor.extract("https://doodstream.com/e/btxw1qdc8mj7", {
    fetchFn: mockFetch,
  });
  assert.ok(mp4Url !== null, "Expected Doodstream MP4 URL");
  assert.match(
    mp4Url,
    /^https:\/\/ck601fl\.cloudatacdn\.com\/u5kj\/video~[A-Za-z0-9]{10}\?token=tok123xyz&expiry=\d+$/,
  );
  assert.equal(seenRequests[1]?.url, "https://my3cloud.com/pass_md5/175596571-1-1-1797713402-abc/tok123xyz");
  assert.equal(seenRequests[1]?.referer, "https://my3cloud.com/e/btxw1qdc8mj7");

  const blocked = await extractor.extract("https://doodstream.com/e/challenge", {
    fetchFn: mockFetch,
  });
  assert.equal(blocked, null);
});

test("checkHlsManifestHealth honors #EXT-X-BYTERANGE offsets and omits Referer/Origin on lh3.googleusercontent.com segments", async () => {
  const mediaPlaylist = [
    "#EXTM3U",
    "#EXT-X-VERSION:4",
    "#EXT-X-TARGETDURATION:7",
    "#EXTINF:7.09,",
    "#EXT-X-BYTERANGE:265644@5000",
    "https://lh3.googleusercontent.com/d/1UEURFHkJXYHDl0yEzoAPH5o-mmI9kD-T=d",
    "#EXT-X-ENDLIST",
  ].join("\n");

  // Build fake file where bytes 0..4999 are a 5000-byte PNG header and MPEG-TS starts at offset 5000
  const fileBytes = new Uint8Array(5000 + 188 * 6);
  fileBytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  for (let p = 0; p < 6; p++) {
    fileBytes[5000 + p * 188] = 0x47;
  }

  let segmentHeaders: Record<string, string> = {};
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers as Record<string, string> | undefined) ?? {};
    if (url.endsWith("/video.m3u8")) {
      return new Response(mediaPlaylist, { status: 200 });
    }
    if (url.includes("lh3.googleusercontent.com")) {
      segmentHeaders = headers;
      // Mirror Google's per-referer 429 throttle if Referer is sent!
      if (headers.Referer || headers.referer || headers.Origin || headers.origin) {
        return new Response("Too Many Requests", { status: 429 });
      }
      const rangeMatch = (headers.Range || headers.range || "").match(/bytes=(\d+)-(\d+)/);
      const start = rangeMatch ? Number.parseInt(rangeMatch[1], 10) : 0;
      const end = rangeMatch ? Number.parseInt(rangeMatch[2], 10) + 1 : 4096;
      const slice = fileBytes.subarray(start, Math.min(end, fileBytes.byteLength));
      return new Response(slice, {
        status: 206,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;

  const health = await checkHlsManifestHealth(
    "https://o7.so279tk.cc/file/1/video/video.m3u8",
    "https://embedorigin.cc/",
    mockFetch,
  );

  assert.equal(health.status, "healthy");
  assert.equal(segmentHeaders.Referer, undefined);
  assert.equal(segmentHeaders.Origin, undefined);
  assert.match(segmentHeaders.Range ?? "", /^bytes=5000-/);
});
