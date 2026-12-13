import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  getV1LiveChannelsPayload,
  resolveV1LiveStreamPayload,
} from "@/services/v1-live.service";
import { createLiveStreamGetHandler } from "@/lib/live-tv/stream-handler";
import { openLiveToken, sealLiveToken } from "@/lib/live-tv/token";
import { V1ApiError } from "@/utils/api-v1";
import type { LiveChannel, PublicLiveChannel } from "@/lib/live-tv/types";

const SAMPLE_PUBLIC_CHANNELS: PublicLiveChannel[] = [
  {
    id: "ch1",
    number: 1,
    name: "ESPN Deportes HD",
    group: "Deportes",
    logo: "https://img.example/espn.png",
    playbackUrl: "/api/live/stream?channelId=ch1",
    streamHint: "hls",
    sources: [
      { id: "ch1", playbackUrl: "/api/live/stream?channelId=ch1", streamHint: "hls" },
    ],
  },
  {
    id: "ch2",
    number: 2,
    name: "13 C",
    group: "General",
    logo: null,
    playbackUrl: "/api/live/stream?channelId=ch2",
    streamHint: "auto",
    sources: [
      { id: "ch2", playbackUrl: "/api/live/stream?channelId=ch2", streamHint: "auto" },
    ],
  },
  {
    id: "ch3",
    number: 3,
    name: "AMC HD",
    group: "Películas",
    logo: null,
    playbackUrl: "/api/live/stream?channelId=ch3",
    streamHint: "mpegts",
    sources: [
      { id: "ch3", playbackUrl: "/api/live/stream?channelId=ch3", streamHint: "mpegts" },
    ],
  },
];

const SAMPLE_INTERNAL_CHANNELS: Record<string, LiveChannel> = {
  ch1: {
    id: "ch1",
    number: 1,
    name: "ESPN Deportes HD",
    group: "Deportes",
    logo: "https://img.example/espn.png",
    playlistId: "p1",
    playlistName: "P1",
    streamUrl: "https://secret.iptv/espn.m3u8",
    headers: { userAgent: "TVApp/1.0" },
  },
  ch2: {
    id: "ch2",
    number: 2,
    name: "13 C",
    group: "General",
    logo: null,
    playlistId: "p1",
    playlistName: "P1",
    streamUrl: "http://181.78.79.131:8000/play/a0pm",
    headers: {},
  },
};

describe("v1-live.service", () => {
  it("lists channels with categories, fallback logo, group/search filtering, and pagination", async () => {
    const all = await getV1LiveChannelsPayload(
      {},
      {
        getPublicCatalog: async () => ({
          channels: SAMPLE_PUBLIC_CHANNELS,
          partialErrors: [],
        }),
      },
    );
    assert.equal(all.total, 3);
    assert.deepEqual(all.categories, ["Deportes", "General", "Películas"]);
    assert.equal(all.channels[1].logo, "/logo-with-background.png");
    assert.equal(all.hasMore, false);

    const filtered = await getV1LiveChannelsPayload(
      { group: "deportes" },
      {
        getPublicCatalog: async () => ({
          channels: SAMPLE_PUBLIC_CHANNELS,
          partialErrors: [],
        }),
      },
    );
    assert.equal(filtered.total, 1);
    assert.equal(filtered.channels[0].id, "ch1");

    const searched = await getV1LiveChannelsPayload(
      { search: "13 c" },
      {
        getPublicCatalog: async () => ({
          channels: SAMPLE_PUBLIC_CHANNELS,
          partialErrors: [],
        }),
      },
    );
    assert.equal(searched.total, 1);
    assert.equal(searched.channels[0].id, "ch2");

    const paged = await getV1LiveChannelsPayload(
      { page: 1, limit: 2 },
      {
        getPublicCatalog: async () => ({
          channels: SAMPLE_PUBLIC_CHANNELS,
          partialErrors: [],
        }),
      },
    );
    assert.equal(paged.channels.length, 2);
    assert.equal(paged.total, 3);
    assert.equal(paged.hasMore, true);
  });

  it("resolves a signed playable URL for native and browser modes without exposing upstream URLs", async () => {
    const hlsPayload = await resolveV1LiveStreamPayload(
      { channelId: "ch1", mode: "browser", origin: "https://tv.example" },
      {
        getChannelById: async (id) => SAMPLE_INTERNAL_CHANNELS[id] ?? null,
        tokenSecret: "unit-secret",
      },
    );
    assert.equal(hlsPayload.format, "hls");
    assert.equal(hlsPayload.mimeType, "application/vnd.apple.mpegurl");
    assert.equal(hlsPayload.url.startsWith("https://tv.example/api/live/stream?t="), true);
    assert.equal(hlsPayload.url.includes("kind=entry"), true);
    assert.equal(hlsPayload.url.includes("raw=1"), false);
    assert.equal(hlsPayload.url.includes("secret.iptv"), false);

    const tsPacket = new Uint8Array(188 * 2);
    tsPacket[0] = 0x47;
    tsPacket[188] = 0x47;

    const nativePayload = await resolveV1LiveStreamPayload(
      { channelId: "ch2", mode: "native", origin: "https://tv.example" },
      {
        getChannelById: async (id) => SAMPLE_INTERNAL_CHANNELS[id] ?? null,
        fetchFn: async () =>
          new Response(tsPacket, {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          }),
        tokenSecret: "unit-secret",
      },
    );
    assert.equal(nativePayload.format, "mpegts");
    assert.equal(nativePayload.mimeType, "video/mp2t");
    assert.equal(nativePayload.url.includes("kind=entry"), true);
    assert.equal(nativePayload.url.includes("raw=1"), true);
    assert.equal(nativePayload.url.includes("181.78.79.131"), false);

    await assert.rejects(
      () =>
        resolveV1LiveStreamPayload(
          { channelId: "unknown", origin: "https://tv.example" },
          { getChannelById: async () => null },
        ),
      (err: unknown) => err instanceof V1ApiError && err.status === 404 && err.code === "NOT_FOUND",
    );
  });

  it("POST /api/v1/live/stream returns deferred dynamicSourceId entry token without blocking on upstream probe for dynamic channels", async () => {
    let fetchCalls = 0;
    const dynamicChannel: LiveChannel = {
      id: "sports:demo-sports:match-99:op1",
      number: 99,
      name: "Real Madrid vs Barcelona",
      group: "Eventos en Vivo",
      logo: null,
      playlistId: "sports",
      playlistName: "Eventos en Vivo",
      streamUrl: "",
      headers: {},
      isDynamic: true,
    };

    const payload = await resolveV1LiveStreamPayload(
      { channelId: dynamicChannel.id, mode: "browser", origin: "https://tv.example" },
      {
        getChannelById: async (id) => (id === dynamicChannel.id ? dynamicChannel : null),
        fetchFn: async () => {
          fetchCalls += 1;
          throw new Error("Should not probe dynamic channel");
        },
        tokenSecret: "unit-secret",
      },
    );

    assert.equal(fetchCalls, 0);
    assert.equal(payload.format, "hls");
    assert.equal(payload.mimeType, "application/vnd.apple.mpegurl");
    assert.ok(payload.url.includes("kind=entry"));

    const token = new URL(payload.url).searchParams.get("t");
    assert.ok(token);
    const decoded = openLiveToken(token, { secret: "unit-secret" });
    assert.equal(decoded?.dynamicSourceId, dynamicChannel.id);
    assert.equal(decoded?.url, undefined);
  });

  it("POST /api/v1/live/stream pre-resolves dynamic sports source for mode=native so ExoPlayer avoids 8s timeout", async () => {
    const dynamicChannel: LiveChannel = {
      id: "sports:demo-sports:match-100:op1",
      number: 100,
      name: "Napoli vs AC Milan",
      group: "Eventos en Vivo",
      logo: null,
      playlistId: "sports",
      playlistName: "Eventos en Vivo",
      streamUrl: "",
      headers: {},
      isDynamic: true,
    };

    const payload = await resolveV1LiveStreamPayload(
      { channelId: dynamicChannel.id, mode: "native", origin: "https://tv.example" },
      {
        getChannelById: async (id) => (id === dynamicChannel.id ? dynamicChannel : null),
        resolveDynamicSource: async () => ({
          streamUrl: "https://upstream.example/live/index.m3u8",
          headers: { referer: "https://embed.example/", origin: "https://embed.example" },
          format: "hls",
          expiresAt: Date.now() + 60_000,
        }),
        tokenSecret: "unit-secret",
      },
    );

    assert.equal(payload.format, "hls");
    const token = new URL(payload.url).searchParams.get("t");
    assert.ok(token);
    const decoded = openLiveToken(token, { secret: "unit-secret" });
    assert.equal(decoded?.dynamicSourceId, dynamicChannel.id);
    assert.equal(decoded?.url, "https://upstream.example/live/index.m3u8");
    assert.equal(decoded?.headers?.referer, "https://embed.example/");
  });

  it('GET /api/v1/live/channels pins "Eventos en Vivo" first in categories', async () => {
    const withSports: PublicLiveChannel[] = [
      ...SAMPLE_PUBLIC_CHANNELS,
      {
        id: "sports:demo-sports:m1:op1",
        number: 4,
        name: "Boca vs River",
        group: "Eventos en Vivo",
        logo: null,
        playbackUrl: "/api/live/stream?channelId=sports%3Ademo-sports%3Am1%3Aop1",
        streamHint: "hls",
        sources: [
          {
            id: "sports:demo-sports:m1:op1",
            playbackUrl: "/api/live/stream?channelId=sports%3Ademo-sports%3Am1%3Aop1",
            streamHint: "hls",
          },
        ],
      },
      {
        id: "ch-cine",
        number: 5,
        name: "Cinecanal",
        group: "Cine",
        logo: null,
        playbackUrl: "/api/live/stream?channelId=ch-cine",
        streamHint: "hls",
        sources: [
          {
            id: "ch-cine",
            playbackUrl: "/api/live/stream?channelId=ch-cine",
            streamHint: "hls",
          },
        ],
      },
    ];

    const res = await getV1LiveChannelsPayload(
      {},
      {
        getPublicCatalog: async () => ({
          channels: withSports,
          partialErrors: [],
        }),
      },
    );

    assert.deepEqual(res.categories, [
      "Eventos en Vivo",
      "Cine",
      "Deportes",
      "General",
      "Películas",
    ]);
  });
});

describe("/api/live/stream kind=entry token playback", () => {
  it("streams HLS or raw MPEG-TS from a signed kind=entry token without requiring cookies", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response("#EXTM3U\n#EXTINF:4,\nseg.ts\n", { status: 200 });

    const handler = createLiveStreamGetHandler({
      verifySession: async () => false, // prove signed entry token works for native players without cookies
      getChannelById: async () => null,
      fetchFn: fakeFetch,
      tokenSecret: "unit-secret",
    });

    const token = sealLiveToken(
      { url: "https://secret.iptv/live.m3u8" },
      { secret: "unit-secret" },
    );

    const res = await handler(
      new NextRequest(
        `http://localhost/api/live/stream?t=${encodeURIComponent(token)}&kind=entry`,
      ),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-live-stream-format"), "hls");
    const body = await res.text();
    assert.equal(body.includes("secret.iptv"), false);
  });
});
