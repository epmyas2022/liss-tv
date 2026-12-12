import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadLiveCatalogConfig } from "@/lib/live-tv/catalog/schema";
import { matchSportsSourceToCatalogChannel } from "@/lib/live-tv/sports/channel-matcher";
import { SportsProviderRegistry } from "@/lib/live-tv/sports/registry";
import {
  SportsDrmUnsupportedError,
  SportsProviderError,
  SportsStreamNotFoundError,
  type LiveSportsEvent,
  type ResolvedSportsStream,
  type SportsEventProvider,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";

function makeSource(overrides: Partial<SportsSourceRef> = {}): SportsSourceRef {
  return {
    id: "sports:mock:src-1",
    providerId: "mock-a",
    label: "Opción 1",
    targetUrl: "https://example.com/embed/1",
    ...overrides,
  };
}

describe("SportsProviderRegistry", () => {
  it("isolates failing and timed-out providers and returns events from healthy providers", async () => {
    const healthyEvent: LiveSportsEvent = {
      id: "sports:healthy:evt-1",
      providerId: "healthy",
      title: "Real Madrid vs Barcelona",
      league: "LaLiga",
      isLive: true,
      sources: [
        makeSource({
          id: "sports:healthy:src-1",
          providerId: "healthy",
          label: "DAZN LaLiga",
          channelHint: "DAZN LaLiga",
        }),
      ],
    };

    const healthyProvider: SportsEventProvider = {
      id: "healthy",
      name: "Healthy Provider",
      async getEvents() {
        return [healthyEvent];
      },
      async resolveStream() {
        throw new Error("unused");
      },
    };

    const failingProvider: SportsEventProvider = {
      id: "broken",
      name: "Broken Provider",
      async getEvents() {
        throw new SportsProviderError("broken", "UPSTREAM_ERROR", "HTTP 502 Bad Gateway");
      },
      async resolveStream() {
        throw new Error("unused");
      },
    };

    const slowProvider: SportsEventProvider = {
      id: "slow",
      name: "Slow Provider",
      getEvents(signal) {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              reject(signal.reason ?? new Error("Aborted"));
            },
            { once: true },
          );
        });
      },
      async resolveStream() {
        throw new Error("unused");
      },
    };

    const registry = new SportsProviderRegistry([
      healthyProvider,
      failingProvider,
      slowProvider,
    ]);

    const result = await registry.getAllEvents({ timeoutMs: 50 });

    assert.equal(result.events.length, 1);
    assert.deepEqual(result.events[0], healthyEvent);
    assert.equal(result.errors.length, 2);
    assert.ok(result.errors.some((err) => err.includes("broken") && err.includes("502")));
    assert.ok(result.errors.some((err) => err.includes("slow")));
  });

  it("isolates a slow provider even if it ignores AbortSignal", async () => {
    const healthyProvider: SportsEventProvider = {
      id: "fast",
      name: "Fast Provider",
      async getEvents() {
        return [
          {
            id: "sports:fast:1",
            providerId: "fast",
            title: "El Salvador vs México",
            isLive: true,
            sources: [],
          },
        ];
      },
      async resolveStream() {
        throw new Error("unused");
      },
    };

    const hangingProvider: SportsEventProvider = {
      id: "hanging",
      name: "Hanging Provider",
      getEvents() {
        return new Promise(() => {
          // Intentionally never settles and ignores AbortSignal
        });
      },
      async resolveStream() {
        throw new Error("unused");
      },
    };

    const registry = new SportsProviderRegistry([healthyProvider, hangingProvider]);
    const result = await registry.getAllEvents({ timeoutMs: 40 });

    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].id, "sports:fast:1");
    assert.equal(result.errors.length, 1);
    assert.ok(result.errors[0].includes("hanging"));
  });

  it("routes resolveStream to the matching providerId and throws SportsProviderError for unknown providerId", async () => {
    let calledA = 0;
    let calledB = 0;

    const expectedStream: ResolvedSportsStream = {
      streamUrl: "https://cdn.example.com/live/master.m3u8",
      headers: { referer: "https://example.com/" },
      format: "hls",
      expiresAt: Date.now() + 60_000,
    };

    const providerA: SportsEventProvider = {
      id: "provider-a",
      name: "Provider A",
      async getEvents() {
        return [];
      },
      async resolveStream() {
        calledA += 1;
        throw new SportsStreamNotFoundError("provider-a", "not called");
      },
    };

    const providerB: SportsEventProvider = {
      id: "provider-b",
      name: "Provider B",
      async getEvents() {
        return [];
      },
      async resolveStream(source) {
        calledB += 1;
        assert.equal(source.id, "sports:provider-b:src-9");
        return expectedStream;
      },
    };

    const registry = new SportsProviderRegistry([providerA, providerB]);
    const resolved = await registry.resolveStream(
      makeSource({
        id: "sports:provider-b:src-9",
        providerId: "provider-b",
        label: "ESPN",
      }),
    );

    assert.equal(calledA, 0);
    assert.equal(calledB, 1);
    assert.deepEqual(resolved, expectedStream);

    await assert.rejects(
      () =>
        registry.resolveStream(
          makeSource({
            id: "sports:unknown:src-1",
            providerId: "unknown-provider",
          }),
        ),
      (err: unknown) => {
        assert.ok(err instanceof SportsProviderError);
        assert.equal(err.providerId, "unknown-provider");
        return true;
      },
    );

    const notFoundErr = new SportsStreamNotFoundError("provider-a", "Stream missing");
    const drmErr = new SportsDrmUnsupportedError("provider-a", "Widevine not supported");
    assert.ok(notFoundErr instanceof SportsProviderError);
    assert.ok(drmErr instanceof SportsProviderError);
  });
});

describe("matchSportsSourceToCatalogChannel", () => {
  it('matches "ESPN 2 Latino", "DAZN LaLiga", "M+ LaLiga TV", and "TUDN" to their canonical Deportes catalog definitions and ignores non-Deportes channels', async () => {
    const { config: catalog } = await loadLiveCatalogConfig({
      catalogPath: "config/live-catalog.default.json",
    });

    const espn2 = matchSportsSourceToCatalogChannel(
      makeSource({ label: "Opción 1", channelHint: "ESPN 2 Latino" }),
      catalog,
    );
    assert.equal(espn2?.id, "espn-2");
    assert.equal(espn2?.group, "Deportes");

    const daznLaLiga = matchSportsSourceToCatalogChannel(
      makeSource({ label: "DAZN LaLiga" }),
      catalog,
    );
    assert.equal(daznLaLiga?.id, "dazn-laliga");
    assert.equal(daznLaLiga?.group, "Deportes");

    const movistarLaLiga = matchSportsSourceToCatalogChannel(
      makeSource({ label: "Stream 2", channelHint: "M+ LaLiga TV" }),
      catalog,
    );
    assert.equal(movistarLaLiga?.id, "movistar-laliga");
    assert.equal(movistarLaLiga?.group, "Deportes");

    const tudn = matchSportsSourceToCatalogChannel(
      makeSource({ label: "TUDN" }),
      catalog,
    );
    assert.equal(tudn?.id, "tudn");
    assert.equal(tudn?.group, "Deportes");

    const beinEspanol = matchSportsSourceToCatalogChannel(
      makeSource({ label: "┃US┃ beIN Sports en Español HD (1080p)" }),
      catalog,
    );
    assert.equal(beinEspanol?.id, "bein-sports-espanol");

    assert.equal(
      matchSportsSourceToCatalogChannel(makeSource({ label: "HBO", channelHint: "HBO Latino" }), catalog),
      null,
    );
    assert.equal(
      matchSportsSourceToCatalogChannel(makeSource({ label: "Canal 2 El Salvador" }), catalog),
      null,
    );
    assert.equal(
      matchSportsSourceToCatalogChannel(makeSource({ label: "CNN en Español" }), catalog),
      null,
    );
    assert.equal(
      matchSportsSourceToCatalogChannel(makeSource({ label: "Opción 1" }), catalog),
      null,
    );
  });
});
