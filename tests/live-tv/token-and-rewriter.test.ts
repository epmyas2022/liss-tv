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
});

describe("rewriteLiveManifest", () => {
  it("rewrites variant playlists, #EXT-X-KEY, #EXT-X-MAP, #EXT-X-MEDIA, and segments without leaking upstream URLs", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="keys/enc.key"',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="ES",URI="audio/es.m3u8"',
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
    assert.equal(rewritten.includes("720p.m3u8"), false);
    assert.equal(rewritten.includes("seg_01.ts"), false);
    assert.ok(rewritten.includes("/api/live/stream?t="));
    assert.ok(rewritten.includes("&kind=manifest"));
    assert.ok(rewritten.includes("&kind=segment"));
  });
});
