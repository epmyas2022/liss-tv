import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LiveCatalogService } from "@/lib/live-tv/catalog.service";
import type { LiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import { PlaylistSourceRegistry } from "@/lib/live-tv/sources/registry";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";
import { SPORTS_EVENTS_GROUP } from "@/lib/live-tv/sports/service";
import type { LiveSportsEvent, SportsSourceRef } from "@/lib/live-tv/sports/types";

describe("LiveCatalogService", () => {
  it("merges multiple playlists into one unified catalog, deduplicates URLs, assigns sequential numbers, and strips private URLs from public DTOs", async () => {
    const files: Record<string, string> = {
      "mem://list1": [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes" tvg-logo="https://img.example/espn.png",ESPN HD',
        "#EXTVLCOPT:http-user-agent=SecretUA",
        "http://secret.iptv/live/user/pass/1.m3u8",
      ].join("\n"),
      "mem://list2": [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",ESPN Duplicate',
        "http://secret.iptv/live/user/pass/1.m3u8",
        '#EXTINF:-1 group-title="Peliculas",AMC HD',
        "http://secret.iptv/live/user/pass/2.m3u8",
      ].join("\n"),
    };
    const memStrategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async (d) => files[d.source],
    };
    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([memStrategy]),
      getConfig: () => [
        { id: "l1", name: "Lista 1", source: "mem://list1" },
        { id: "l2", name: "Lista 2", source: "mem://list2" },
      ],
    });

    const publicResult = await service.getPublicCatalog();
    assert.equal(publicResult.partialErrors.length, 0);
    assert.equal(publicResult.channels.length, 2);
    assert.equal(publicResult.channels[0].number, 1);
    assert.equal(publicResult.channels[1].number, 2);
    assert.equal(
      publicResult.channels[0].playbackUrl,
      `/api/live/stream?channelId=${publicResult.channels[0].id}`,
    );
    assert.equal(publicResult.channels[0].streamHint, "hls");
    assert.equal("streamUrl" in publicResult.channels[0], false);
    assert.equal("headers" in publicResult.channels[0], false);

    const internal = await service.getChannelById(publicResult.channels[0].id);
    assert.equal(internal?.streamUrl, "http://secret.iptv/live/user/pass/1.m3u8");
    assert.equal(internal?.headers.userAgent, "SecretUA");
  });

  it("survives one failing playlist and returns channels from healthy playlists plus partialErrors", async () => {
    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async (d) => {
        if (d.source === "mem://broken") throw new Error("boom");
        return '#EXTM3U\n#EXTINF:-1 group-title="Noticias",France 24\nhttps://live.example/f24.m3u8\n';
      },
    };
    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [
        { id: "bad", name: "Broken", source: "mem://broken" },
        { id: "ok", name: "Healthy", source: "mem://ok" },
      ],
    });

    const result = await service.getPublicCatalog();
    assert.equal(result.channels.length, 1);
    assert.equal(result.partialErrors.length, 1);
  });

  it("groups multiple backup signals sharing tvg-id or name+group into a single PublicLiveChannel while resolving every source ID", async () => {
    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="m-laliga-tv" group-title="Deportes" tvg-logo="https://img.example/laliga.png",M+ LaLiga TV',
      "https://host-a.example/laliga.m3u8",
      '#EXTINF:-1 tvg-id="m-laliga-tv" group-title="Deportes",M+ LaLiga TV',
      "https://host-b.example/laliga.m3u8",
      '#EXTINF:-1 tvg-id="m-laliga-tv" group-title="Deportes",M+ LaLiga TV',
      "https://host-c.example/laliga.ts",
      '#EXTINF:-1 tvg-id="espn" group-title="Deportes",ESPN',
      "https://host-d.example/espn.m3u8",
    ].join("\n");

    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async () => playlist,
    };
    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [{ id: "main", name: "Principal", source: "mem://main" }],
    });

    const result = await service.getPublicCatalog();
    assert.equal(result.channels.length, 2);

    const laliga = result.channels[0];
    assert.equal(laliga.number, 1);
    assert.equal(laliga.name, "M+ LaLiga TV");
    assert.equal(laliga.sources.length, 3);
    assert.equal(laliga.id, laliga.sources[0].id);
    assert.equal(laliga.playbackUrl, laliga.sources[0].playbackUrl);
    assert.equal(laliga.sources[0].streamHint, "hls");
    assert.equal(laliga.sources[2].streamHint, "mpegts");

    const espn = result.channels[1];
    assert.equal(espn.number, 2);
    assert.equal(espn.sources.length, 1);

    const backup2 = await service.getChannelById(laliga.sources[1].id);
    assert.equal(backup2?.streamUrl, "https://host-b.example/laliga.m3u8");
    const backup3 = await service.getChannelById(laliga.sources[2].id);
    assert.equal(backup3?.streamUrl, "https://host-c.example/laliga.ts");
  });

  it("returns empty catalog when no playlists are configured", async () => {
    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([]),
      getConfig: () => [],
    });
    const result = await service.getPublicCatalog();
    assert.deepEqual(result, { channels: [], partialErrors: [] });
  });

  it('merges active sports events at the top under "Eventos en Vivo" with startsAt and dynamic sources', async () => {
    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="amc" group-title="Cine y Series",AMC',
      "https://host-a.example/amc.m3u8",
    ].join("\n");

    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async () => playlist,
    };

    const sourceA: SportsSourceRef = {
      id: "demo-sports:src-1",
      providerId: "demo-sports",
      label: "Opción 1 (HD)",
      targetUrl: "https://demo-sports.tv/embed/1",
    };
    const sourceB: SportsSourceRef = {
      id: "demo-sports:src-2",
      providerId: "demo-sports",
      label: "Opción 2",
      targetUrl: "https://demo-sports.tv/embed/2",
    };
    const activeEvent: LiveSportsEvent = {
      id: "demo-sports:evt-1",
      providerId: "demo-sports",
      title: "Real Madrid vs Barcelona",
      league: "LaLiga",
      startsAt: "2026-12-12T20:00:00Z",
      isLive: true,
      logo: "https://img.example/laliga-match.png",
      sources: [sourceA, sourceB],
    };

    const emptyCatalogConfig: LiveCatalogConfig = {
      version: 1,
      sources: { curatedUrls: [], githubQueries: [] },
      globalExcludePatterns: [],
      channels: [],
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [{ id: "main", name: "Principal", source: "mem://main" }],
      sportsService: {
        getActiveEvents: async () => ({ events: [activeEvent], errors: [] }),
        getSourceRefById: async () => null,
      },
      loadCatalogConfig: async () => emptyCatalogConfig,
    });

    const result = await service.getPublicCatalog();
    assert.equal(result.partialErrors.length, 0);
    assert.equal(result.channels.length, 2);

    const eventChannel = result.channels[0];
    assert.equal(eventChannel.id, activeEvent.id);
    assert.equal(eventChannel.number, 1);
    assert.equal(eventChannel.name, "Real Madrid vs Barcelona");
    assert.equal(eventChannel.group, SPORTS_EVENTS_GROUP);
    assert.equal(eventChannel.isDynamic, true);
    assert.equal(eventChannel.startsAt, "2026-12-12T20:00:00Z");
    assert.equal(eventChannel.logo, "https://img.example/laliga-match.png");
    assert.equal(eventChannel.sources.length, 2);
    assert.equal(
      eventChannel.sources[0].playbackUrl,
      `/api/live/stream?channelId=${encodeURIComponent(sourceA.id)}`,
    );
    assert.equal(eventChannel.sources[0].isDynamic, true);
    assert.equal(eventChannel.sources[0].label, "Opción 1 (HD)");
    assert.equal(
      eventChannel.sources[1].playbackUrl,
      `/api/live/stream?channelId=${encodeURIComponent(sourceB.id)}`,
    );
    assert.equal(eventChannel.sources[1].isDynamic, true);

    assert.equal(result.channels[1].number, 2);
    assert.equal(result.channels[1].name, "AMC");
  });

  it("appends matching dynamic sports sources as backup signals to existing 24/7 Deportes channels", async () => {
    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="espn" group-title="Deportes" tvg-logo="https://img.example/espn.png",ESPN',
      "https://host-a.example/espn.m3u8",
    ].join("\n");

    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async () => playlist,
    };

    const espnDynamicSource: SportsSourceRef = {
      id: "demo-sports:espn-live-1",
      providerId: "demo-sports",
      label: "ESPN Latino",
      channelHint: "ESPN",
      targetUrl: "https://demo-sports.tv/embed/espn",
    };

    const activeEvent: LiveSportsEvent = {
      id: "demo-sports:evt-espn",
      providerId: "demo-sports",
      title: "Boca vs River",
      startsAt: "2026-12-12T21:00:00Z",
      isLive: true,
      sources: [espnDynamicSource],
    };

    const catalogConfig: LiveCatalogConfig = {
      version: 1,
      sources: { curatedUrls: [], githubQueries: [] },
      globalExcludePatterns: [],
      channels: [
        {
          id: "espn",
          name: "ESPN",
          group: "Deportes",
          aliases: ["espn", "espn latino"],
        },
      ],
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [{ id: "main", name: "Principal", source: "mem://main" }],
      sportsService: {
        getActiveEvents: async () => ({ events: [activeEvent], errors: [] }),
        getSourceRefById: async () => null,
      },
      loadCatalogConfig: async () => catalogConfig,
    });

    const result = await service.getPublicCatalog();
    const espnChannel = result.channels.find(
      (ch) => ch.group === "Deportes" && ch.name === "ESPN",
    );
    assert.ok(espnChannel, "Expected 24/7 ESPN channel in Deportes");
    assert.equal(espnChannel.sources.length, 2);
    assert.equal(espnChannel.sources[0].isDynamic, undefined);
    assert.equal(espnChannel.sources[1].id, espnDynamicSource.id);
    assert.equal(
      espnChannel.sources[1].playbackUrl,
      `/api/live/stream?channelId=${encodeURIComponent(espnDynamicSource.id)}`,
    );
    assert.equal(espnChannel.sources[1].isDynamic, true);
  });

  it("resurrects missing 24/7 Deportes channels from live-catalog.default.json when an active dynamic sports source matches them (e.g. DAZN LaLiga)", async () => {
    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="espn" group-title="Deportes",ESPN',
      "https://host-a.example/espn.m3u8",
    ].join("\n");

    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async () => playlist,
    };

    const daznSource1: SportsSourceRef = {
      id: "demo-sports:dazn-1",
      providerId: "demo-sports",
      label: "DAZN LaLiga HD",
      channelHint: "DAZN LaLiga",
      targetUrl: "https://demo-sports.tv/embed/dazn-1",
    };
    const daznSource2: SportsSourceRef = {
      id: "demo-sports:dazn-2",
      providerId: "demo-sports",
      label: "DAZN LaLiga Alt",
      channelHint: "DAZN LaLiga",
      targetUrl: "https://demo-sports.tv/embed/dazn-2",
    };

    const activeEvent: LiveSportsEvent = {
      id: "demo-sports:evt-laliga",
      providerId: "demo-sports",
      title: "Atletico vs Sevilla",
      startsAt: "2026-12-12T19:00:00Z",
      isLive: true,
      sources: [daznSource1, daznSource2],
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [{ id: "main", name: "Principal", source: "mem://main" }],
      sportsService: {
        getActiveEvents: async () => ({ events: [activeEvent], errors: [] }),
        getSourceRefById: async () => null,
      },
    });

    const result = await service.getPublicCatalog();
    const channelIds = result.channels.map((ch) => ch.id);
    assert.equal(
      new Set(channelIds).size,
      channelIds.length,
      "Expected all PublicLiveChannel.id values to be unique",
    );

    const eventChannel = result.channels.find((ch) => ch.group === SPORTS_EVENTS_GROUP);
    assert.ok(eventChannel, "Expected active sports event channel");
    assert.equal(eventChannel.id, activeEvent.id);

    const daznChannel = result.channels.find(
      (ch) => ch.group === "Deportes" && ch.name === "DAZN LaLiga",
    );
    assert.ok(daznChannel, "Expected resurrected DAZN LaLiga channel in Deportes");
    assert.equal(daznChannel.id, "resurrected:dazn-laliga");
    assert.notEqual(daznChannel.id, eventChannel.id);
    assert.equal(daznChannel.isDynamic, true);
    assert.equal(daznChannel.sources.length, 2);
    assert.equal(daznChannel.sources[0].id, daznSource1.id);
    assert.equal(daznChannel.sources[0].isDynamic, true);
    assert.equal(daznChannel.sources[1].id, daznSource2.id);
    assert.equal(daznChannel.sources[1].isDynamic, true);
  });

  it("fails open and returns 24/7 channels intact when SportsLiveService throws", async () => {
    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="espn" group-title="Deportes",ESPN',
      "https://host-a.example/espn.m3u8",
    ].join("\n");

    const strategy: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (s) => s.startsWith("mem://"),
      load: async () => playlist,
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([strategy]),
      getConfig: () => [{ id: "main", name: "Principal", source: "mem://main" }],
      sportsService: {
        getActiveEvents: async () => {
          throw new Error("demo-sports timeout");
        },
        getSourceRefById: async () => null,
      },
    });

    const result = await service.getPublicCatalog();
    assert.equal(result.channels.length, 1);
    assert.equal(result.channels[0].name, "ESPN");
    assert.equal(result.channels[0].number, 1);
    assert.equal(result.partialErrors.length, 1);
    assert.match(result.partialErrors[0], /demo-sports timeout/i);
  });

  it("getChannelById resolves dynamic sports source IDs and active event IDs when not in M3U catalog", async () => {
    const dynamicSource: SportsSourceRef = {
      id: "demo-sports:dyn-42",
      providerId: "demo-sports",
      label: "DAZN LaLiga",
      channelHint: "DAZN LaLiga",
      targetUrl: "https://demo-sports.tv/embed/42",
    };
    const activeEvent: LiveSportsEvent = {
      id: "demo-sports:evt-42",
      providerId: "demo-sports",
      title: "Real Betis vs Valencia",
      isLive: true,
      sources: [dynamicSource],
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([]),
      getConfig: () => [],
      sportsService: {
        getActiveEvents: async () => ({ events: [activeEvent], errors: [] }),
        getSourceRefById: async (id) => (id === dynamicSource.id ? dynamicSource : null),
      },
    });

    const resolvedBySource = await service.getChannelById(dynamicSource.id);
    assert.ok(resolvedBySource, "Expected dynamic channel to resolve by source ID");
    assert.equal(resolvedBySource.id, dynamicSource.id);
    assert.equal(resolvedBySource.isDynamic, true);
    assert.equal(resolvedBySource.streamUrl, "");
    assert.deepEqual(resolvedBySource.headers, {});

    const resolvedByEvent = await service.getChannelById(activeEvent.id);
    assert.ok(resolvedByEvent, "Expected dynamic channel to resolve by active event ID");
    assert.equal(resolvedByEvent.id, dynamicSource.id);
    assert.equal(resolvedByEvent.isDynamic, true);
    assert.equal(resolvedByEvent.streamUrl, "");
  });

  it('getChannelById resolves "resurrected:<catalogId>" channels and fails open to null when sportsService throws', async () => {
    const daznSource: SportsSourceRef = {
      id: "demo-sports:dazn-live-1",
      providerId: "demo-sports",
      label: "DAZN LaLiga HD",
      channelHint: "DAZN LaLiga",
      targetUrl: "https://demo-sports.tv/embed/dazn-live-1",
    };
    const activeEvent: LiveSportsEvent = {
      id: "demo-sports:evt-dazn",
      providerId: "demo-sports",
      title: "Real Madrid vs Sevilla",
      isLive: true,
      sources: [daznSource],
    };

    const service = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([]),
      getConfig: () => [],
      sportsService: {
        getActiveEvents: async () => ({ events: [activeEvent], errors: [] }),
        getSourceRefById: async () => null,
      },
    });

    const resurrected = await service.getChannelById("resurrected:dazn-laliga");
    assert.ok(resurrected, "Expected resurrected:dazn-laliga to resolve");
    assert.equal(resurrected.id, daznSource.id);
    assert.equal(resurrected.isDynamic, true);
    assert.equal(resurrected.streamUrl, "");
    assert.deepEqual(resurrected.headers, {});

    const missing = await service.getChannelById("resurrected:non-existent-channel");
    assert.equal(missing, null);

    const failingService = new LiveCatalogService({
      registry: new PlaylistSourceRegistry([]),
      getConfig: () => [],
      sportsService: {
        getActiveEvents: async () => {
          throw new Error("sports backend down");
        },
        getSourceRefById: async () => {
          throw new Error("sports backend down");
        },
      },
    });

    const failedLookup = await failingService.getChannelById("resurrected:dazn-laliga");
    assert.equal(failedLookup, null);
  });
});
