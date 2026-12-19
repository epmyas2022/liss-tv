import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  VidurlResolverError,
  decryptAesLink,
  formatM3u8ProxyUrl,
  parseVidurlPayload,
  resolveVidurlStreams,
  verifyHlsManifestHealth,
} from "../../../strategies/_shared/embed69/vidurl.resolver.ts";
import {
  checkDirectVideoHealth,
  checkHlsManifestHealth,
  formatDirectVideoProxyUrl,
  pickSampleSegmentUris,
} from "../../../strategies/_shared/extractors/health.ts";
import type { HosterExtractor } from "../../../strategies/_shared/extractors/types.ts";

function encryptPayload(plainText: string, challenge: string, salt: string): string {
  const key = crypto.createHash("sha256").update(challenge + salt).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([iv, cipher.update(plainText, "utf8"), cipher.final()]).toString("base64");
}

test("decryptAesLink and formatM3u8ProxyUrl preserve manifest flag for non-.m3u8 URLs", () => {
  const encrypted = encryptPayload("https://voe.sx/e/abc123", "chal1", "salt1");
  assert.equal(decryptAesLink(encrypted, "chal1", "salt1"), "https://voe.sx/e/abc123");
  assert.equal(
    formatM3u8ProxyUrl("https://cdn.example.com/master.m3u8", "https://voe.sx/"),
    `/api/video/m3u8?url=${encodeURIComponent("https://cdn.example.com/master.m3u8")}&referer=${encodeURIComponent("https://voe.sx/")}`,
  );
  assert.ok(
    formatM3u8ProxyUrl("https://cdn.example.com/master.txt", "https://morencius.com/").endsWith(
      "&manifest=true",
    ),
  );
});

test("resolveVidurlStreams uses injected custom HosterExtractors (OCP) and falls back from LAT to JAP", async () => {
  const challenge = "c123";
  const salt = "s456";
  const japPrimary = encryptPayload("https://custom-a.example/e/1", challenge, salt);
  const japBackup = encryptPayload("https://custom-b.example/e/2", challenge, salt);

  const html = `<script>
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
    const dataLink = [
      {
        video_language: "JAP",
        sortedEmbeds: [
          { servername: "customB", link: "${japBackup}" },
          { servername: "customA", link: "${japPrimary}" }
        ]
      }
    ];
  </script>`;

  let seenReferer: string | undefined;
  const extractors: HosterExtractor[] = [
    {
      name: "customA",
      priority: 1,
      canHandle: (s) => s.toLowerCase().includes("customa"),
      async extract(_url, opts) {
        seenReferer = opts?.referer;
        return "https://cdn-a.example/master.m3u8";
      },
    },
    {
      name: "customB",
      priority: 2,
      canHandle: (s) => s.toLowerCase().includes("customb"),
      async extract() {
        return "https://cdn-b.example/master.txt";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://pelismart.mov/",
    preferredLanguage: "LAT",
    extractors,
    logPrefix: "[Pelismart]",
  });

  assert.equal(seenReferer, "https://pelismart.mov/");
  assert.ok(result.url?.includes(encodeURIComponent("https://cdn-a.example/master.m3u8")));
  assert.ok(result.fallbackUrl?.includes(encodeURIComponent("https://cdn-b.example/master.txt")));
  assert.ok(result.fallbackUrl?.includes("&manifest=true"));
  assert.equal(result.directSegments, false);
  assert.equal(result.headers?.Referer, "https://custom-a.example/");
});

test("parseVidurlPayload and resolveVidurlStreams throw classifyStreamError-compatible VidurlResolverError messages", async () => {
  assert.throws(
    () => parseVidurlPayload("<html>no keys</html>", "/vidurl/tt1/", "[Pelismart]"),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "MISSING_KEYS" &&
      err.message.toLowerCase().includes("missing cryptographic keys"),
  );

  assert.throws(
    () =>
      parseVidurlPayload(
        "const LINK_CHALLENGE='a'; const LINK_SALT='b';",
        "/vidurl/tt1/",
        "[Pelismart]",
      ),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "MISSING_DATALINK" &&
      err.message.toLowerCase().includes("no datalink"),
  );

  const deadCipher = encryptPayload("https://x.radiantgroveproduction.cfd/e/1", "a", "b");
  const deadHtml = `const LINK_CHALLENGE='a'; const LINK_SALT='b'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"vidhide",link:"${deadCipher}"}]}];`;
  await assert.rejects(
    () =>
      resolveVidurlStreams(deadHtml, {
        defaultReferer: "https://pelismart.mov/",
        logPrefix: "[Pelismart]",
      }),
    (err: unknown) =>
      err instanceof VidurlResolverError &&
      err.code === "NO_STREAMS" &&
      err.message.toLowerCase().includes("could not extract any playable hls stream"),
  );
});

test("verifyHlsManifestHealth accepts valid #EXTM3U manifests and rejects 502, HTML, aviso.mp4, and network errors", async () => {
  const okFetch = (async () =>
    new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await verifyHlsManifestHealth("https://cdn.example/master.m3u8", "https://morencius.com/", okFetch),
    true,
  );

  const bad502Fetch = (async () => new Response("<html>500</html>", { status: 502 })) as typeof fetch;
  assert.equal(
    await verifyHlsManifestHealth("https://dramiyos-cdn.com/master.m3u8", "https://morencius.com/", bad502Fetch),
    false,
  );

  const avisoFetch = (async () =>
    new Response("#EXTM3U\nhttps://cdn.example/aviso.mp4", { status: 200 })) as typeof fetch;
  assert.equal(
    await verifyHlsManifestHealth("https://cdn.example/master.m3u8", "https://morencius.com/", avisoFetch),
    false,
  );

  const htmlFetch = (async () =>
    new Response("<html><body>error</body></html>", { status: 200 })) as typeof fetch;
  assert.equal(
    await verifyHlsManifestHealth("https://cdn.example/master.m3u8", "https://morencius.com/", htmlFetch),
    false,
  );

  const errFetch = (async () => {
    throw new Error("ECONNRESET");
  }) as typeof fetch;
  assert.equal(
    await verifyHlsManifestHealth("https://cdn.example/master.m3u8", "https://morencius.com/", errFetch),
    false,
  );
});

test("resolveVidurlStreams skips streams failing validateStream and falls back to next healthy language group", async () => {
  const challenge = "c1";
  const salt = "s1";
  const latDead = encryptPayload("https://morencius.com/embed/dead502", challenge, salt);
  const subAlive = encryptPayload("https://hanerix.com/e/alive200", challenge, salt);

  const html = `<script>
    const LINK_CHALLENGE = '${challenge}';
    const LINK_SALT = '${salt}';
    const dataLink = [
      { video_language: "LAT", sortedEmbeds: [{ servername: "vidhide", link: "${latDead}" }] },
      { video_language: "SUB", sortedEmbeds: [{ servername: "streamwish", link: "${subAlive}" }] }
    ];
  </script>`;

  const extractors: HosterExtractor[] = [
    {
      name: "vidhide",
      priority: 3,
      canHandle: (s) => s.toLowerCase().includes("vidhide"),
      async extract() {
        return "https://dd2stliwt0bc.dramiyos-cdn.com/hls2/master.m3u8";
      },
    },
    {
      name: "streamwish",
      priority: 1,
      canHandle: (s) => s.toLowerCase().includes("streamwish"),
      async extract() {
        return "https://hanerix.com/stream/healthy/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://pelismart.mov/",
    preferredLanguage: "LAT",
    extractors,
    validateStream: async (m3u8Url) => !m3u8Url.includes("dramiyos-cdn.com"),
    logPrefix: "[Pelismart]",
  });

  assert.ok(result.url?.includes(encodeURIComponent("https://hanerix.com/stream/healthy/master.m3u8")));
  assert.equal(result.headers?.Referer, "https://hanerix.com/");
});

test("checkHlsManifestHealth classifies 502 and timeout as transient_failure in a single fast attempt", async () => {
  let calls = 0;
  const badGatewayFetch = (async () => {
    calls++;
    return new Response("Bad Gateway", { status: 502 });
  }) as typeof fetch;

  const transient502 = await checkHlsManifestHealth(
    "https://cdn.example/master.m3u8",
    "https://host.example/",
    badGatewayFetch,
  );
  assert.equal(transient502.status, "transient_failure");
  assert.equal(calls, 1);

  const alwaysTimeoutFetch = (async () => {
    throw new DOMException("Timed out", "TimeoutError");
  }) as typeof fetch;
  const transient = await checkHlsManifestHealth(
    "https://cdn.example/master.m3u8",
    "https://host.example/",
    alwaysTimeoutFetch,
  );
  assert.equal(transient.status, "transient_failure");
});

test("checkHlsManifestHealth recovers from 403 by trying stream origin and no-referer, and marks 404/aviso as dead", async () => {
  const seenReferers: (string | undefined)[] = [];
  const refererPickFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const ref = (init?.headers as Record<string, string> | undefined)?.Referer;
    seenReferers.push(ref);
    if (ref === "https://cdn.stream-origin.example/") {
      return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nindex.m3u8", {
        status: 200,
      });
    }
    return new Response("Forbidden", { status: 403 });
  }) as typeof fetch;

  const res = await checkHlsManifestHealth(
    "https://cdn.stream-origin.example/hls/master.m3u8",
    "https://old-embed.example/",
    refererPickFetch,
    { retryDelayMs: 0, verifySegments: false },
  );
  assert.equal(res.status, "healthy");
  assert.equal(res.effectiveReferer, "https://cdn.stream-origin.example/");
  assert.deepEqual(seenReferers, [
    "https://old-embed.example/",
    "https://cdn.stream-origin.example/",
  ]);

  const notFoundFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  const dead404 = await checkHlsManifestHealth(
    "https://cdn.example/missing.m3u8",
    "https://host.example/",
    notFoundFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(dead404.status, "dead");

  const avisoFetch = (async () =>
    new Response("#EXTM3U\nhttps://cdn.example/aviso.mp4", { status: 200 })) as typeof fetch;
  const deadAviso = await checkHlsManifestHealth(
    "https://cdn.example/aviso.m3u8",
    "https://host.example/",
    avisoFetch,
    { retryDelayMs: 0 },
  );
  assert.equal(deadAviso.status, "dead");
});

test("resolveVidurlStreams returns unverified fallback on transient_failure only, never on dead streams", async () => {
  const challenge = "c2";
  const salt = "s2";
  const linkA = encryptPayload("https://voe.sx/e/transient1", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"voe",link:"${linkA}"}]}];`;

  const voeExtractor: HosterExtractor = {
    name: "voe",
    priority: 2,
    canHandle: (s) => s.toLowerCase().includes("voe"),
    async extract() {
      return "https://cdn.voe.example/hls/master.m3u8";
    },
  };

  const fallbackResult = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors: [voeExtractor],
    checkStreamHealth: async () => ({ status: "transient_failure", reason: "timeout" }),
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt1/",
  });
  assert.ok(
    fallbackResult.url?.includes(encodeURIComponent("https://cdn.voe.example/hls/master.m3u8")),
  );

  await assert.rejects(
    () =>
      resolveVidurlStreams(html, {
        defaultReferer: "https://megadede.mobi/",
        extractors: [voeExtractor],
        checkStreamHealth: async () => ({ status: "dead", reason: "http-404" }),
        logPrefix: "[Megadede]",
        sourceLabel: "/vidurl/tt1/",
      }),
    (err: unknown) => err instanceof VidurlResolverError && err.code === "NO_STREAMS",
  );
});

test("resolveVidurlStreams prefers later healthy stream over earlier transient_failure and propagates effectiveReferer", async () => {
  const challenge = "c3";
  const salt = "s3";
  const linkSlow = encryptPayload("https://streamwish.to/e/slow", challenge, salt);
  const linkGood = encryptPayload("https://voe.sx/e/good", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"streamwish",link:"${linkSlow}"},{servername:"voe",link:"${linkGood}"}]}];`;

  const extractors: HosterExtractor[] = [
    {
      name: "streamwish",
      priority: 1,
      canHandle: (s) => s.includes("streamwish"),
      async extract() {
        return "https://cdn.slow.example/master.m3u8";
      },
    },
    {
      name: "voe",
      priority: 2,
      canHandle: (s) => s.includes("voe"),
      async extract() {
        return "https://cdn.good-origin.example/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors,
    checkStreamHealth: async (m3u8Url) => {
      if (m3u8Url.includes("slow.example")) {
        return { status: "transient_failure", reason: "timeout" };
      }
      return {
        status: "healthy",
        effectiveReferer: "https://cdn.good-origin.example/",
      };
    },
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt2/",
  });

  assert.ok(
    result.url?.includes(encodeURIComponent("https://cdn.good-origin.example/master.m3u8")),
  );
  assert.ok(
    result.url?.includes(encodeURIComponent("https://cdn.good-origin.example/")),
  );
  assert.equal(result.headers?.Referer, "https://cdn.good-origin.example/");
});

test("checkHlsManifestHealth does not mark no-referer-only streams healthy and verifyHlsManifestHealth stays strict on 403", async () => {
  const onlyNoRefererFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const ref = (init?.headers as Record<string, string> | undefined)?.Referer;
    if (!ref) return new Response("#EXTM3U\nseg.ts", { status: 200 });
    return new Response("Forbidden", { status: 403 });
  }) as typeof fetch;

  const deadBecauseProxySendsOrigin = await checkHlsManifestHealth(
    "https://cdn.strict.example/hls/master.m3u8",
    "https://old-embed.example/",
    onlyNoRefererFetch,
  );
  assert.equal(deadBecauseProxySendsOrigin.status, "dead");

  const originOnlyFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const ref = (init?.headers as Record<string, string> | undefined)?.Referer;
    if (ref === "https://cdn.origin-only.example/") {
      return new Response("#EXTM3U\nseg.ts", { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }) as typeof fetch;

  assert.equal(
    await verifyHlsManifestHealth(
      "https://cdn.origin-only.example/hls/master.m3u8",
      "https://old-embed.example/",
      originOnlyFetch,
    ),
    false,
  );
});

test("resolveVidurlStreams stops probing when maxDurationMs budget is exceeded and returns unverifiedFallback immediately", async () => {
  const challenge = "c4";
  const salt = "s4";
  const linkA = encryptPayload("https://streamwish.to/e/a", challenge, salt);
  const linkB = encryptPayload("https://voe.sx/e/b", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"streamwish",link:"${linkA}"},{servername:"voe",link:"${linkB}"}]}];`;

  let voeCalled = false;
  const extractors: HosterExtractor[] = [
    {
      name: "streamwish",
      priority: 1,
      canHandle: (s) => s.includes("streamwish"),
      async extract() {
        await new Promise((r) => setTimeout(r, 25));
        return "https://cdn.fast-fallback.example/master.m3u8";
      },
    },
    {
      name: "voe",
      priority: 2,
      canHandle: (s) => s.includes("voe"),
      async extract() {
        voeCalled = true;
        return "https://cdn.voe.example/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors,
    maxDurationMs: 15,
    checkStreamHealth: async () => ({ status: "transient_failure", reason: "TimeoutError" }),
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt-budget/",
  });

  assert.equal(voeCalled, false);
  assert.ok(result.url?.includes(encodeURIComponent("https://cdn.fast-fallback.example/master.m3u8")));
});

test("deprioritizes degraded acek-cdn.com streams behind reliable CDNs", async () => {
  const challenge = "chal";
  const salt = "salt";
  const cipher1 = encryptPayload("https://streamwish.to/e/acek1", challenge, salt);
  const cipher2 = encryptPayload("https://voe.sx/e/reliable1", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"streamwish",link:"${cipher1}"},{servername:"voe",link:"${cipher2}"}]}];`;

  const extractors: HosterExtractor[] = [
    {
      name: "streamwish",
      priority: 1,
      canHandle: (server) => server === "streamwish",
      async extract() {
        return "https://hi3thh5oxxww.acek-cdn.com/hls2/01/08834/master.m3u8";
      },
    },
    {
      name: "voe",
      priority: 2,
      canHandle: (server) => server === "voe",
      async extract() {
        return "https://hanerix.com/stream/reliable/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors,
    checkStreamHealth: async (_u, ref) => ({ status: "healthy", effectiveReferer: ref }),
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt-acek/",
  });

  assert.ok(result.url?.includes(encodeURIComponent("https://hanerix.com/stream/reliable/master.m3u8")));
  assert.ok(result.fallbackUrl?.includes(encodeURIComponent("https://hi3thh5oxxww.acek-cdn.com/hls2/01/08834/master.m3u8")));
});

test("deprioritizes degraded tiktokcdn.com streams behind reliable CDNs", async () => {
  const challenge = "chal";
  const salt = "salt";
  const cipher1 = encryptPayload("https://vimeos.net/embed-tik1.html", challenge, salt);
  const cipher2 = encryptPayload("https://streamwish.to/e/han1", challenge, salt);
  const html = `const LINK_CHALLENGE='${challenge}'; const LINK_SALT='${salt}'; const dataLink=[{video_language:"LAT",sortedEmbeds:[{servername:"vimeos",link:"${cipher1}"},{servername:"streamwish",link:"${cipher2}"}]}];`;

  const extractors: HosterExtractor[] = [
    {
      name: "vimeos",
      priority: 1,
      canHandle: (server) => server === "vimeos",
      async extract() {
        return "https://p19-ad-site-sign-sg.tiktokcdn.com/ad-site-i18n-sg/master.m3u8";
      },
    },
    {
      name: "streamwish",
      priority: 2,
      canHandle: (server) => server === "streamwish",
      async extract() {
        return "https://hanerix.com/stream/reliable/master.m3u8";
      },
    },
  ];

  const result = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors,
    checkStreamHealth: async (_u, ref) => ({ status: "healthy", effectiveReferer: ref }),
    logPrefix: "[Megadede]",
    sourceLabel: "/vidurl/tt-tiktok/",
  });

  assert.ok(result.url?.includes(encodeURIComponent("https://hanerix.com/stream/reliable/master.m3u8")));
  assert.ok(result.fallbackUrl?.includes(encodeURIComponent("https://p19-ad-site-sign-sg.tiktokcdn.com/ad-site-i18n-sg/master.m3u8")));
});

test("pickSampleSegmentUris selects first and middle segments and deduplicates single-segment playlists", () => {
  const multi = [
    "#EXTM3U",
    "#EXTINF:4.0,",
    "seg0.ts",
    "#EXTINF:4.0,",
    "seg1.ts",
    "#EXTINF:4.0,",
    "seg2.ts",
    "#EXTINF:4.0,",
    "seg3.ts",
    "#EXTINF:4.0,",
    "seg4.ts",
  ].join("\n");
  assert.deepEqual(
    pickSampleSegmentUris(multi, "https://cdn.example/hls/media.m3u8"),
    [
      "https://cdn.example/hls/seg0.ts",
      "https://cdn.example/hls/seg2.ts",
    ],
  );

  const single = "#EXTM3U\n#EXTINF:4.0,\nonly.ts\n";
  assert.deepEqual(
    pickSampleSegmentUris(single, "https://cdn.example/hls/media.m3u8"),
    ["https://cdn.example/hls/only.ts"],
  );
});

test("checkHlsManifestHealth rejects hollow 70-byte disguised PNG and 404 sample segments as dead", async () => {
  const hollowPng = new Uint8Array(70);
  hollowPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);

  const validTs = new Uint8Array(188 * 3);
  validTs[0] = 0x47;
  validTs[188] = 0x47;
  validTs[376] = 0x47;

  const masterBody =
    "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720\n720p/media.m3u8\n";
  const mediaBody = [
    "#EXTM3U",
    "#EXTINF:4.0,",
    "https://p19-ad-site-sign-sg.tiktokcdn.com/seg0.image",
    "#EXTINF:4.0,",
    "https://p19-ad-site-sign-sg.tiktokcdn.com/seg1.image",
    "#EXTINF:4.0,",
    "https://p19-ad-site-sign-sg.tiktokcdn.com/seg2.image",
  ].join("\n");

  const hollowFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("master.m3u8")) return new Response(masterBody, { status: 200 });
    if (url.endsWith("720p/media.m3u8")) return new Response(mediaBody, { status: 200 });
    if (url.endsWith("seg0.image")) {
      const disguisedValid = new Uint8Array(70 + validTs.length);
      disguisedValid.set(hollowPng, 0);
      disguisedValid.set(validTs, 70);
      return new Response(disguisedValid, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    if (url.endsWith("seg1.image")) {
      return new Response(hollowPng, {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const hollowRes = await checkHlsManifestHealth(
    "https://vimeos.example/master.m3u8",
    "https://vimeos.net/",
    hollowFetch,
  );
  assert.equal(hollowRes.status, "dead");
  assert.equal(hollowRes.reason, "hollow-disguised-segment");

  const missingFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("master.m3u8")) return new Response(masterBody, { status: 200 });
    if (url.endsWith("720p/media.m3u8")) return new Response(mediaBody, { status: 200 });
    if (url.endsWith("seg0.image")) return new Response(validTs, { status: 200 });
    return new Response('{"code":4404}', { status: 404 });
  }) as typeof fetch;

  const missingRes = await checkHlsManifestHealth(
    "https://vimeos.example/master.m3u8",
    "https://vimeos.net/",
    missingFetch,
  );
  assert.equal(missingRes.status, "dead");
  assert.equal(missingRes.reason, "segment-http-404");
});

test("checkHlsManifestHealth accepts valid disguised PNG+TS, AES-128 encrypted segments, and retries when server rejects Range (416)", async () => {
  const pngPrefix = new Uint8Array(70);
  pngPrefix.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const validTs = new Uint8Array(188 * 3);
  validTs[0] = 0x47;
  validTs[188] = 0x47;
  validTs[376] = 0x47;
  const disguisedValid = new Uint8Array(70 + validTs.length);
  disguisedValid.set(pngPrefix, 0);
  disguisedValid.set(validTs, 70);

  // 1. Valid disguised PNG+TS with 416 Range fallback
  let sawNonRangeRetry = false;
  const range416Fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.endsWith("media.m3u8")) {
      return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.image\n#EXTINF:4.0,\nseg1.image\n", {
        status: 200,
      });
    }
    if (headers.Range) {
      return new Response("range not satisfiable", { status: 416 });
    }
    sawNonRangeRetry = true;
    return new Response(disguisedValid, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  }) as typeof fetch;

  const rangeRes = await checkHlsManifestHealth(
    "https://cdn.example/media.m3u8",
    "https://cdn.example/",
    range416Fetch,
  );
  assert.equal(rangeRes.status, "healthy");
  assert.equal(sawNonRangeRetry, true);

  // 2. AES-128 encrypted playlist (non-0x47 encrypted bytes >= 188B)
  const encryptedBytes = new Uint8Array(512).fill(0xab);
  const encryptedFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("enc.m3u8")) {
      return new Response(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example/k"\n#EXTINF:4.0,\nseg0.ts\n',
        { status: 200 },
      );
    }
    return new Response(encryptedBytes, { status: 206 });
  }) as typeof fetch;

  const encRes = await checkHlsManifestHealth(
    "https://cdn.example/enc.m3u8",
    "https://cdn.example/",
    encryptedFetch,
  );
  assert.equal(encRes.status, "healthy");
});

test("checkHlsManifestHealth strips Referer for tiktokcdn segments, preserves real dead reason after 403 fallback, and allows encrypted segments with image magic bytes", async () => {
  const validTs = new Uint8Array(188 * 3);
  validTs[0] = 0x47;
  validTs[188] = 0x47;
  validTs[376] = 0x47;

  // 1. Third-party public CDN (tiktokcdn.com) must NOT receive Referer header
  let tiktokSawReferer = false;
  const tiktokFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.endsWith("media.m3u8")) {
      return new Response(
        "#EXTM3U\n#EXTINF:4.0,\nhttps://p19-ad-site-sign-sg.tiktokcdn.com/seg0.image\n",
        { status: 200 },
      );
    }
    if (headers.Referer) {
      tiktokSawReferer = true;
      return new Response("Forbidden", { status: 403 });
    }
    return new Response(validTs, { status: 200 });
  }) as typeof fetch;

  const tiktokRes = await checkHlsManifestHealth(
    "https://vimeos.example/media.m3u8",
    "https://vimeos.net/",
    tiktokFetch,
  );
  assert.equal(tiktokRes.status, "healthy");
  assert.equal(tiktokSawReferer, false);

  // 2. 403 manifest fallback preserves real segment failure reason instead of masking as http-403
  const hollowPng = new Uint8Array(70);
  hollowPng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const maskedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const ref = (init?.headers as Record<string, string> | undefined)?.Referer;
    if (url.endsWith("master.m3u8")) {
      if (ref === "https://cdn.fallback-reason.example/") {
        return new Response("#EXTM3U\n#EXTINF:4.0,\nseg0.image\n", { status: 200 });
      }
      return new Response("Forbidden", { status: 403 });
    }
    return new Response(hollowPng, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  }) as typeof fetch;

  const fallbackDeadRes = await checkHlsManifestHealth(
    "https://cdn.fallback-reason.example/master.m3u8",
    "https://wrong-embed.example/",
    maskedFetch,
  );
  assert.equal(fallbackDeadRes.status, "dead");
  assert.equal(fallbackDeadRes.reason, "hollow-disguised-segment");

  // 3. AES-128 encrypted segment starting with JPEG magic bytes (FF D8 FF) >= 188B is accepted
  const encWithJpegMagic = new Uint8Array(512).fill(0xcd);
  encWithJpegMagic.set([0xff, 0xd8, 0xff], 0);
  const encJpegFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("enc.m3u8")) {
      return new Response(
        '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example/k"\n#EXTINF:4.0,\nseg0.ts\n',
        { status: 200 },
      );
    }
    return new Response(encWithJpegMagic, { status: 206 });
  }) as typeof fetch;

  const encJpegRes = await checkHlsManifestHealth(
    "https://cdn.example/enc.m3u8",
    "https://cdn.example/",
    encJpegFetch,
  );
  assert.equal(encJpegRes.status, "healthy");
});

test("resolveVidurlStreams iterates extractCandidates when earlier candidate fails health check and falls back to transient candidate", async () => {
  const challenge = "cand-chal";
  const salt = "cand-salt";
  const swLink = encryptPayload("https://hglink.to/e/ep1", challenge, salt);
  const html = `
    <script>
      const LINK_CHALLENGE = "${challenge}";
      const LINK_SALT = "${salt}";
      const dataLink = [
        { video_language: "LAT", sortedEmbeds: [{ servername: "streamwish", link: "${swLink}" }] }
      ];
    </script>
  `;

  // Case 1: first candidate is transient_failure, second is dead, third is healthy -> picks third
  const multiExtractor: HosterExtractor = {
    name: "streamwish",
    priority: 0,
    canHandle: (server) => server.toLowerCase().includes("wish"),
    extract: async () => "https://cdn-centaurus.example/hls2/master.m3u8",
    extractCandidates: async () => [
      "https://cdn-centaurus.example/hls2/master.m3u8",
      "https://hanerix.example/stream/hollow/master.m3u8",
      "https://premilkyway.example/hls3/master.m3u8",
    ],
  };

  const resHealthy = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors: [multiExtractor],
    checkStreamHealth: async (url) => {
      if (url.includes("cdn-centaurus")) {
        return { status: "transient_failure", reason: "segment-http-502" };
      }
      if (url.includes("hollow")) {
        return { status: "dead", reason: "hollow-disguised-segment" };
      }
      return { status: "healthy", effectiveReferer: "https://hanerix.example/" };
    },
  });
  assert.ok(
    resHealthy.url?.includes(encodeURIComponent("https://premilkyway.example/hls3/master.m3u8")),
    `Expected healthy third candidate, got ${resHealthy.url}`,
  );

  // Case 2: first candidate is transient_failure, second is dead -> uses transient fallback instead of throwing
  const partialExtractor: HosterExtractor = {
    name: "streamwish",
    priority: 0,
    canHandle: (server) => server.toLowerCase().includes("wish"),
    extract: async () => "https://cdn-centaurus.example/hls2/master.m3u8",
    extractCandidates: async () => [
      "https://cdn-centaurus.example/hls2/master.m3u8",
      "https://hanerix.example/stream/hollow/master.m3u8",
    ],
  };

  const resFallback = await resolveVidurlStreams(html, {
    defaultReferer: "https://megadede.mobi/",
    extractors: [partialExtractor],
    checkStreamHealth: async (url) => {
      if (url.includes("cdn-centaurus")) {
        return { status: "transient_failure", reason: "segment-http-502" };
      }
      return { status: "dead", reason: "segment-http-404" };
    },
  });
  assert.ok(
    resFallback.url?.includes(encodeURIComponent("https://cdn-centaurus.example/hls2/master.m3u8")),
    `Expected transient fallback candidate, got ${resFallback.url}`,
  );
});

test("checkDirectVideoHealth validates video/mp4 byte ranges and formatDirectVideoProxyUrl avoids m3u8 route", async () => {
  const mp4Header = new Uint8Array(64);
  mp4Header.set([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70], 0);

  const okFetch = (async () =>
    new Response(mp4Header, {
      status: 206,
      headers: { "content-type": "video/mp4", "content-range": "bytes 0-63/100000" },
    })) as typeof fetch;

  const htmlFetch = (async () =>
    new Response("<html>deleted</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as typeof fetch;

  const err502Fetch = (async () => new Response("Bad Gateway", { status: 502 })) as typeof fetch;

  const healthy = await checkDirectVideoHealth(
    "https://ck601fl.cloudatacdn.com/u5kj/video~abcdefghij?token=t&expiry=1",
    "https://doodstream.com/",
    okFetch,
  );
  assert.equal(healthy.status, "healthy");

  const deadHtml = await checkDirectVideoHealth(
    "https://ck601fl.cloudatacdn.com/u5kj/video~abcdefghij?token=t&expiry=1",
    "https://doodstream.com/",
    htmlFetch,
  );
  assert.equal(deadHtml.status, "dead");

  const transient502 = await checkDirectVideoHealth(
    "https://ck601fl.cloudatacdn.com/u5kj/video~abcdefghij?token=t&expiry=1",
    "https://doodstream.com/",
    err502Fetch,
  );
  assert.equal(transient502.status, "transient_failure");

  const proxyUrl = formatDirectVideoProxyUrl(
    "https://ck601fl.cloudatacdn.com/u5kj/video~abcdefghij?token=t&expiry=1",
    "https://doodstream.com/",
  );
  assert.ok(proxyUrl.startsWith("/api/video?url="));
  assert.equal(proxyUrl.includes("m3u8"), false);
  assert.ok(proxyUrl.includes(`referer=${encodeURIComponent("https://doodstream.com/")}`));
});
