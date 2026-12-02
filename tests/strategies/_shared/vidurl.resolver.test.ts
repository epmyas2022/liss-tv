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
