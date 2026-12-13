import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sealLiveToken, openLiveToken } from "@/lib/live-tv/token";
import { rewriteLiveManifest } from "@/lib/live-tv/manifest-rewriter";

describe("sealLiveToken & openLiveToken", () => {
  it("encrypts and decrypts payload, rejects tampering and expiry", () => {
    const token = sealLiveToken(
      { url: "http://secret.iptv/seg1.ts", headers: { referer: "https://ref.example/" } },
      { secret: "test-secret", ttlMs: 1000, nowMs: 10_000 },
    );
    assert.equal(token.includes("secret.iptv"), false);

    const decoded = openLiveToken(token, { secret: "test-secret", nowMs: 10_500 });
    assert.equal(decoded?.url, "http://secret.iptv/seg1.ts");
    assert.equal(decoded?.headers?.referer, "https://ref.example/");

    const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    assert.equal(openLiveToken(tampered, { secret: "test-secret", nowMs: 10_500 }), null);

    assert.equal(openLiveToken(token, { secret: "test-secret", nowMs: 12_000 }), null);
    assert.equal(openLiveToken(token, { secret: "wrong-secret", nowMs: 10_500 }), null);
  });

  it("uses an unguessable per-process random fallback secret when LIVE_TOKEN_SECRET is unset (rejecting hardcoded/env-forged tokens)", () => {
    const prevSecret = process.env.LIVE_TOKEN_SECRET;
    const prevPlaylists = process.env.LIVE_PLAYLISTS;
    delete process.env.LIVE_TOKEN_SECRET;
    process.env.LIVE_PLAYLISTS = "https://gist.example/public.m3u";

    try {
      const legit = sealLiveToken({ url: "https://live.example/seg.ts" });
      assert.equal(openLiveToken(legit)?.url, "https://live.example/seg.ts");

      const forgedWithHardcoded = sealLiveToken(
        { url: "http://127.0.0.1:8090/internal" },
        { secret: "liss-tv-live-default-secret-key" },
      );
      assert.equal(openLiveToken(forgedWithHardcoded), null);

      const forgedWithPlaylists = sealLiveToken(
        { url: "http://127.0.0.1:8090/internal" },
        { secret: "https://gist.example/public.m3u" },
      );
      assert.equal(openLiveToken(forgedWithPlaylists), null);
    } finally {
      if (prevSecret === undefined) delete process.env.LIVE_TOKEN_SECRET;
      else process.env.LIVE_TOKEN_SECRET = prevSecret;
      if (prevPlaylists === undefined) delete process.env.LIVE_PLAYLISTS;
      else process.env.LIVE_PLAYLISTS = prevPlaylists;
    }
  });

  it("seals and opens deferred token with dynamicSourceId and no raw url", () => {
    const token = sealLiveToken(
      { dynamicSourceId: "sports:demo-sports:match-1:op1" },
      { secret: "test-secret", ttlMs: 1000, nowMs: 10_000 },
    );
    assert.equal(token.includes("demo-sports"), false);

    const decoded = openLiveToken(token, { secret: "test-secret", nowMs: 10_500 });
    assert.ok(decoded);
    assert.equal(decoded.dynamicSourceId, "sports:demo-sports:match-1:op1");
    assert.equal(decoded.url, undefined);
  });
});

describe("rewriteLiveManifest", () => {
  it("rewrites variant playlists, #EXT-X-KEY, #EXT-X-MAP, extensionless #EXT-X-MEDIA / #EXT-X-I-FRAME-STREAM-INF, and segments without leaking upstream URLs", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="ES",URI="audio?lang=es"',
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=86000,URI="iframes/1"',
      "#EXT-X-STREAM-INF:BANDWIDTH=1200000",
      "video/720p.m3u8",
      "#EXTINF:4.0,",
      "seg_01.ts",
    ].join("\n");

    const rewritten = rewriteLiveManifest(
      manifest,
      "https://cdn.secret.iptv/live/master.m3u8",
      { secret: "test-secret" },
    );

    assert.equal(rewritten.includes("cdn.secret.iptv"), false);
    assert.equal(rewritten.includes("enc.key"), false);
    assert.equal(rewritten.includes("init.mp4"), false);
    assert.equal(rewritten.includes("audio?lang=es"), false);
    assert.equal(rewritten.includes("iframes/1"), false);
    assert.equal(rewritten.includes("720p.m3u8"), false);
    assert.equal(rewritten.includes("seg_01.ts"), false);
    assert.ok(rewritten.includes("/api/live/stream?t="));
    assert.ok(rewritten.includes("&kind=manifest"));
    assert.ok(rewritten.includes("&kind=segment"));

    const lines = rewritten.split("\n");
    const mediaLine = lines.find((l) => l.startsWith("#EXT-X-MEDIA:"));
    const iframeLine = lines.find((l) => l.startsWith("#EXT-X-I-FRAME-STREAM-INF:"));
    assert.ok(mediaLine?.includes("&kind=manifest"));
    assert.ok(iframeLine?.includes("&kind=manifest"));
  });

  it("strips redundant #EXT-X-MEDIA audio tracks on Flussonic muxed variants (tracks-v1a1) to prevent hls.js mediaSourceRequiresReset", () => {
    const flussonicMaster = [
      "#EXTM3U",
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="spa a1",DEFAULT=YES,AUTOSELECT=YES,LANGUAGE="spa",URI="tracks-a1/mono.m3u8"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="eng a2",DEFAULT=NO,AUTOSELECT=YES,LANGUAGE="eng",URI="tracks-a2/mono.m3u8"',
      '#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1050000,BANDWIDTH=1310000,AUDIO="aac",RESOLUTION=1920x1080,FRAME-RATE=29.970,CODECS="avc1.640028,mp4a.40.2",CLOSED-CAPTIONS=NONE',
      "tracks-v1a1/mono.m3u8",
    ].join("\n");

    const rewritten = rewriteLiveManifest(
      flussonicMaster,
      "http://15.204.246.24:8080/DisneyHD/index.m3u8",
      { secret: "test-secret" },
    );

    assert.equal(rewritten.includes("#EXT-X-MEDIA:TYPE=AUDIO"), false);
    assert.equal(rewritten.includes('AUDIO="aac"'), false);
    assert.ok(rewritten.includes("#EXT-X-STREAM-INF:"));
    assert.ok(rewritten.includes("/api/live/stream?t="));
    assert.ok(rewritten.includes("&kind=manifest"));
  });

  it("rewriteLiveManifest propagates dynamicSourceId into rewritten manifest and segment tokens", () => {
    const manifest = [
      "#EXTM3U",
      "#EXT-X-STREAM-INF:BANDWIDTH=1200000",
      "video/720p.m3u8",
      "#EXTINF:4.0,",
      "seg_01.ts",
    ].join("\n");

    const rewritten = rewriteLiveManifest(
      manifest,
      "https://cdn.secret.iptv/live/master.m3u8",
      {
        secret: "test-secret",
        dynamicSourceId: "sports:demo-sports:match-42:op2",
      },
    );

    const lines = rewritten.split("\n");
    const manifestLine = lines.find((line) => line.includes("&kind=manifest"));
    const segmentLine = lines.find((line) => line.includes("&kind=segment"));
    assert.ok(manifestLine);
    assert.ok(segmentLine);

    const manifestToken = new URL(manifestLine, "http://localhost").searchParams.get("t");
    const segmentToken = new URL(segmentLine, "http://localhost").searchParams.get("t");
    assert.ok(manifestToken);
    assert.ok(segmentToken);

    const decodedManifest = openLiveToken(manifestToken, { secret: "test-secret" });
    const decodedSegment = openLiveToken(segmentToken, { secret: "test-secret" });

    assert.equal(decodedManifest?.dynamicSourceId, "sports:demo-sports:match-42:op2");
    assert.equal(decodedManifest?.url, "https://cdn.secret.iptv/live/video/720p.m3u8");
    assert.equal(decodedSegment?.dynamicSourceId, "sports:demo-sports:match-42:op2");
    assert.equal(decodedSegment?.url, "https://cdn.secret.iptv/live/seg_01.ts");
  });
});
