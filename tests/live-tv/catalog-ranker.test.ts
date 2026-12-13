import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyQualityTier,
  inferNameResolutionHeight,
  resolveEffectiveHeight,
} from "@/lib/live-tv/catalog/quality";
import {
  buildCanonicalOutputEntry,
  computeFluidityScore,
  computeHostStabilityPoints,
  DEFAULT_MAX_SOURCES_PER_CHANNEL,
  rankCandidates,
  resolveMaxSourcesForChannel,
  selectBestCandidate,
  selectTopCandidates,
  SPORTS_MAX_SOURCES_PER_CHANNEL,
  type ProbedCatalogCandidate,
} from "@/lib/live-tv/catalog/ranker";
import type { CatalogChannelDef } from "@/lib/live-tv/catalog/schema";
import type { ChannelProbeResult, RawM3uEntry } from "@/lib/live-tv/types";

const makeCandidate = (
  name: string,
  url: string,
  overrides: Partial<ChannelProbeResult> & { affinityScore?: number; fromSeed?: boolean } = {},
): ProbedCatalogCandidate => {
  const entry: RawM3uEntry = {
    name,
    url,
    group: "Cine",
    logo: "https://logo.example/hbo.png",
    headers: {},
    rawExtinfAttributes: {},
    rawVlcOpts: [],
  };
  return {
    affinityScore: overrides.affinityScore ?? 2,
    fromSeed: overrides.fromSeed ?? false,
    probe: {
      entry,
      alive: overrides.alive ?? true,
      status: overrides.status ?? "alive",
      format: overrides.format ?? "hls",
      durationMs: overrides.durationMs ?? 400,
      resolutionHeight: overrides.resolutionHeight,
      bandwidth: overrides.bandwidth,
      throughputKbps: overrides.throughputKbps,
      segmentDownloadMs: overrides.segmentDownloadMs,
    },
  };
};

describe("quality & HD-first candidate ranker", () => {
  it("classifies resolution heights and trusts probed resolutionHeight over misleading name labels", () => {
    assert.equal(classifyQualityTier(2160), "4k");
    assert.equal(classifyQualityTier(1080), "fhd");
    assert.equal(classifyQualityTier(720), "hd");
    assert.equal(classifyQualityTier(480), "sd");
    assert.equal(classifyQualityTier(undefined), "unknown");

    const lyingHd = makeCandidate("HBO FHD 1080p", "https://a.example/fake.m3u8", {
      resolutionHeight: 480,
      durationMs: 120,
    });
    assert.equal(inferNameResolutionHeight(lyingHd.probe.entry), 1080);
    assert.equal(resolveEffectiveHeight(lyingHd.probe.entry, 480), 480);

    const realHd = makeCandidate("HBO", "https://b.example/real.m3u8", {
      resolutionHeight: 1080,
      durationMs: 600,
    });
    const winner = selectBestCandidate([lyingHd, realHd]);
    assert.equal(winner?.candidate.probe.entry.url, "https://b.example/real.m3u8");
    assert.equal(winner?.tier, "fhd");
  });

  it("ranks Latino affinity > quality tier > HLS over MPEG-TS > lowest latency, ignoring dead streams", () => {
    const dead4k = makeCandidate("HBO 4K", "https://dead.example/4k.m3u8", {
      alive: false,
      status: "timeout",
      resolutionHeight: 2160,
    });
    const mpegts1080 = makeCandidate("HBO HD", "https://ts.example/live.ts", {
      format: "mpegts",
      resolutionHeight: 1080,
      durationMs: 100,
    });
    const hls1080Slow = makeCandidate("HBO HD", "https://hls-slow.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 900,
    });
    const hls1080Fast = makeCandidate("HBO HD", "https://hls-fast.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 250,
    });

    const winner = selectBestCandidate([dead4k, mpegts1080, hls1080Slow, hls1080Fast]);
    assert.equal(winner?.candidate.probe.entry.url, "https://hls-fast.example/live.m3u8");
  });

  it("prioritizes HD resolution over higher affinityScore so an SD feed never downgrades a working 1080p stream", () => {
    const prev1080 = makeCandidate("HBO", "https://prev.example/1080.m3u8", {
      affinityScore: 1,
      resolutionHeight: 1080,
      fromSeed: true,
    });
    const new480Latam = makeCandidate("HBO Latino 480p", "https://new.example/480.m3u8", {
      affinityScore: 2,
      resolutionHeight: 480,
    });
    const winner = selectBestCandidate([prev1080, new480Latam]);
    assert.equal(winner?.candidate.probe.entry.url, "https://prev.example/1080.m3u8");
  });

  it("builds a clean canonical M3U entry preserving catalog name, group, and preferred logo", () => {
    const channel: CatalogChannelDef = {
      id: "hbo",
      name: "HBO",
      group: "Cine y Series",
      aliases: ["hbo"],
      logo: "https://preferred.example/hbo.png",
    };
    const winner = selectBestCandidate([
      makeCandidate("HBO Latino (1080p)", "https://hls.example/hbo.m3u8", {
        resolutionHeight: 1080,
      }),
    ]);
    assert.ok(winner);
    const entry = buildCanonicalOutputEntry(channel, winner);
    assert.equal(entry.name, "HBO");
    assert.equal(entry.group, "Cine y Series");
    assert.equal(entry.logo, "https://preferred.example/hbo.png");
    assert.equal(entry.url, "https://hls.example/hbo.m3u8");
    assert.equal(entry.tvgId, "hbo");
  });

  it("selects up to N top candidates prioritizing distinct upstream hostnames before same-host backups", () => {
    const hostA1 = makeCandidate("M+ LaLiga", "https://server-a.example/laliga1.m3u8", {
      resolutionHeight: 1080,
      durationMs: 120,
    });
    const hostA2 = makeCandidate("M+ LaLiga", "https://server-a.example/laliga2.m3u8", {
      resolutionHeight: 1080,
      durationMs: 140,
    });
    const hostB = makeCandidate("M+ LaLiga", "https://server-b.example/laliga.m3u8", {
      resolutionHeight: 1080,
      durationMs: 250,
    });
    const hostC = makeCandidate("M+ LaLiga", "https://server-c.example/laliga.m3u8", {
      resolutionHeight: 720,
      durationMs: 300,
    });

    const top3 = selectTopCandidates([hostA1, hostA2, hostB, hostC], 3);
    assert.equal(top3.length, 3);
    assert.deepEqual(
      top3.map((w) => w.candidate.probe.entry.url),
      [
        "https://server-a.example/laliga1.m3u8",
        "https://server-b.example/laliga.m3u8",
        "https://server-c.example/laliga.m3u8",
      ],
    );

    // When fewer distinct hosts exist than maxSources, fills remaining slots with same-host backups
    const topFrom2Hosts = selectTopCandidates([hostA1, hostA2, hostB], 3);
    assert.deepEqual(
      topFrom2Hosts.map((w) => w.candidate.probe.entry.url),
      [
        "https://server-a.example/laliga1.m3u8",
        "https://server-b.example/laliga.m3u8",
        "https://server-a.example/laliga2.m3u8",
      ],
    );
  });

  it("ranks a fast stable 720p HLS stream above a slow saturated 1080p stream", () => {
    const fast720p = makeCandidate("ESPN 720p", "https://fast.example/720.m3u8", {
      format: "hls",
      resolutionHeight: 720,
      durationMs: 350,
      throughputKbps: 6500,
    });
    const slow1080p = makeCandidate("ESPN 1080p", "https://slow.example/1080.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 4800,
      throughputKbps: 900,
    });

    assert.ok(computeFluidityScore(fast720p) > computeFluidityScore(slow1080p));
    const ranked = rankCandidates([slow1080p, fast720p]);
    assert.equal(ranked[0]?.candidate.probe.entry.url, "https://fast.example/720.m3u8");
  });

  it("prefers 1080p over 720p when both streams are equally fast and stable", () => {
    const fast720p = makeCandidate("ESPN 720p", "https://cdn-a.example/720.m3u8", {
      format: "hls",
      resolutionHeight: 720,
      durationMs: 400,
      throughputKbps: 6000,
    });
    const fast1080p = makeCandidate("ESPN 1080p", "https://cdn-b.example/1080.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 450,
      throughputKbps: 6500,
    });

    const ranked = rankCandidates([fast720p, fast1080p]);
    assert.equal(ranked[0]?.candidate.probe.entry.url, "https://cdn-b.example/1080.m3u8");
  });

  it("preserves host diversity in selectTopCandidates when picking backups", () => {
    const hostA1 = makeCandidate("ESPN", "https://alpha.example/1.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 300,
      throughputKbps: 6200,
    });
    const hostA2 = makeCandidate("ESPN", "https://alpha.example/2.m3u8", {
      format: "hls",
      resolutionHeight: 1080,
      durationMs: 320,
      throughputKbps: 6100,
    });
    const hostB = makeCandidate("ESPN", "https://beta.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 720,
      durationMs: 360,
      throughputKbps: 5800,
    });
    const hostC = makeCandidate("ESPN", "https://gamma.example/live.m3u8", {
      format: "hls",
      resolutionHeight: 720,
      durationMs: 410,
      throughputKbps: 5400,
    });

    const selected = selectTopCandidates([hostA1, hostA2, hostB, hostC], 3);
    assert.equal(selected.length, 3);
    const hosts = selected.map((winner) => new URL(winner.candidate.probe.entry.url).hostname);
    assert.deepEqual(hosts, ["alpha.example", "beta.example", "gamma.example"]);
  });

  it("rewards HTTPS domain CDNs and penalizes raw IPv4 and Xtream credential URLs to avoid match-time saturation", () => {
    const cdnScore = computeHostStabilityPoints("https://cdn.example/espn/index.m3u8");
    const httpDomainScore = computeHostStabilityPoints("http://stream.example/espn/index.m3u8");
    const rawIpScore = computeHostStabilityPoints("http://181.78.79.131:8000/play/a0pm");
    const xtreamIpScore = computeHostStabilityPoints(
      "http://181.78.79.131:8080/live/user123/pass456/9988.m3u8",
    );

    assert.ok(cdnScore > httpDomainScore);
    assert.ok(httpDomainScore > rawIpScore);
    assert.ok(rawIpScore > xtreamIpScore);

    const cdn720p = makeCandidate("ESPN", "https://cdn.example/espn.m3u8", {
      format: "hls",
      resolutionHeight: 720,
      durationMs: 450,
      throughputKbps: 4500,
    });
    const xtream1080p = makeCandidate(
      "ESPN",
      "http://181.78.79.131:8080/live/freeuser/freepass/1234.m3u8",
      {
        format: "hls",
        resolutionHeight: 1080,
        durationMs: 400,
        throughputKbps: 4500,
      },
    );

    const ranked = rankCandidates([xtream1080p, cdn720p]);
    assert.equal(ranked[0]?.candidate.probe.entry.url, "https://cdn.example/espn.m3u8");
  });

  it("allocates up to 5 backup sources for Deportes channels by default while honoring explicit overrides", () => {
    assert.equal(SPORTS_MAX_SOURCES_PER_CHANNEL, 5);
    assert.equal(resolveMaxSourcesForChannel("Deportes"), 5);
    assert.equal(resolveMaxSourcesForChannel(" deportes "), 5);
    assert.equal(resolveMaxSourcesForChannel("Cine y Series"), DEFAULT_MAX_SOURCES_PER_CHANNEL);
    assert.equal(resolveMaxSourcesForChannel("Deportes", 2), 2);
  });
});
