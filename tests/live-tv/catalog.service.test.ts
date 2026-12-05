import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LiveCatalogService } from "@/lib/live-tv/catalog.service";
import { PlaylistSourceRegistry } from "@/lib/live-tv/sources/registry";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";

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
});
