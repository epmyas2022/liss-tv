import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";
import {
  VidurlResolverError,
  decryptAesLink,
  formatM3u8ProxyUrl,
  parseVidurlPayload,
  resolveVidurlStreams,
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
