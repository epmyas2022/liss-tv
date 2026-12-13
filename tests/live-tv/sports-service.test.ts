import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SportsProviderRegistry } from "@/lib/live-tv/sports/registry";
import {
  createSportsLiveService,
  DEFAULT_EVENTS_CACHE_TTL_MS,
  DEFAULT_POST_MATCH_WINDOW_MS,
  DEFAULT_PRE_MATCH_WINDOW_MS,
  SPORTS_EVENTS_GROUP,
  SportsLiveService,
} from "@/lib/live-tv/sports/service";
import {
  SportsProviderError,
  type LiveSportsEvent,
  type ResolvedSportsStream,
  type SportsEventProvider,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";

const BASE_NOW_MS = Date.UTC(2026, 11, 12, 18, 0, 0);
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

function makeSource(overrides: Partial<SportsSourceRef> = {}): SportsSourceRef {
  return {
    id: "sports:mock:src-1",
    providerId: "mock",
    label: "Opción 1",
    targetUrl: "https://example.com/embed/1",
    ...overrides,
  };
}

function makeEvent(overrides: Partial<LiveSportsEvent> = {}): LiveSportsEvent {
  return {
    id: "sports:mock:evt-1",
    providerId: "mock",
    title: "Real Madrid vs Barcelona",
    isLive: true,
    sources: [makeSource()],
    ...overrides,
  };
}

function createMockRegistry(handlers: {
  getEvents: () => Promise<LiveSportsEvent[]>;
  resolveStream?: (source: SportsSourceRef) => Promise<ResolvedSportsStream>;
}): SportsProviderRegistry {
  const provider: SportsEventProvider = {
    id: "mock",
    name: "Mock Provider",
    getEvents: handlers.getEvents,
    resolveStream:
      handlers.resolveStream ??
      (async () => {
        throw new Error("resolveStream not mocked");
      }),
  };
  return new SportsProviderRegistry([provider]);
}

describe("SportsLiveService", () => {
  it("exports expected constants and factory", () => {
    assert.equal(SPORTS_EVENTS_GROUP, "Eventos en Vivo");
    assert.equal(DEFAULT_EVENTS_CACHE_TTL_MS, 5 * MINUTE_MS);
    assert.equal(DEFAULT_PRE_MATCH_WINDOW_MS, 25 * MINUTE_MS);
    assert.equal(DEFAULT_POST_MATCH_WINDOW_MS, 3 * HOUR_MS);

    const instance = createSportsLiveService({ enabled: false });
    assert.ok(instance instanceof SportsLiveService);
  });

  it("filters events to only live matches and matches starting within 25 minutes", async () => {
    const liveEvent = makeEvent({
      id: "sports:mock:live",
      title: "Live Match",
      isLive: true,
    });
    const startingSoonEvent = makeEvent({
      id: "sports:mock:soon",
      title: "Starting in 15m",
      isLive: false,
      startsAt: new Date(BASE_NOW_MS + 15 * MINUTE_MS).toISOString(),
    });
    const laterEvent = makeEvent({
      id: "sports:mock:later",
      title: "Starting in 2h",
      isLive: false,
      startsAt: new Date(BASE_NOW_MS + 2 * HOUR_MS).toISOString(),
    });
    const finishedEvent = makeEvent({
      id: "sports:mock:finished",
      title: "Started 5h ago",
      isLive: false,
      startsAt: new Date(BASE_NOW_MS - 5 * HOUR_MS).toISOString(),
    });

    const registry = createMockRegistry({
      getEvents: async () => [liveEvent, startingSoonEvent, laterEvent, finishedEvent],
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => BASE_NOW_MS,
      enabled: true,
    });

    const result = await service.getActiveEvents();

    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.events.map((event) => event.id),
      ["sports:mock:live", "sports:mock:soon"],
    );
  });

  it("caches getActiveEvents for 5 minutes and serves cached results without hitting registry again", async () => {
    let currentNow = BASE_NOW_MS;
    let getEventsCalls = 0;

    const registry = createMockRegistry({
      getEvents: async () => {
        getEventsCalls += 1;
        return [
          makeEvent({
            id: `sports:mock:evt-${getEventsCalls}`,
            title: `Match ${getEventsCalls}`,
            isLive: true,
          }),
        ];
      },
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => currentNow,
      enabled: true,
    });

    const [concurrentA, concurrentB] = await Promise.all([
      service.getActiveEvents(),
      service.getActiveEvents(),
    ]);
    assert.equal(getEventsCalls, 1);
    assert.equal(concurrentA.events[0]?.id, "sports:mock:evt-1");
    assert.equal(concurrentB.events[0]?.id, "sports:mock:evt-1");

    currentNow += 4 * MINUTE_MS;
    const cached = await service.getActiveEvents();
    assert.equal(getEventsCalls, 1);
    assert.equal(cached.events[0]?.id, "sports:mock:evt-1");

    currentNow += 2 * MINUTE_MS;
    const refreshed = await service.getActiveEvents();
    assert.equal(getEventsCalls, 2);
    assert.equal(refreshed.events[0]?.id, "sports:mock:evt-2");
  });

  it("coalesces concurrent resolveSourceById calls into 1 provider resolution and caches until expiresAt", async () => {
    let currentNow = BASE_NOW_MS;
    let resolveCalls = 0;

    const source = makeSource({ id: "sports:mock:src-coalesce" });
    const event = makeEvent({
      id: "sports:mock:evt-coalesce",
      isLive: true,
      sources: [source],
    });

    let releaseResolve!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });

    const registry = createMockRegistry({
      getEvents: async () => [event],
      resolveStream: async () => {
        resolveCalls += 1;
        await gate;
        return {
          streamUrl: `https://cdn.example.com/live/stream-${resolveCalls}.m3u8`,
          headers: { referer: "https://demo-sports.tv/" },
          format: "hls",
          expiresAt: currentNow + 10 * MINUTE_MS,
        };
      },
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => currentNow,
      enabled: true,
    });

    const pending = Promise.all([
      service.resolveSourceById(source.id),
      service.resolveSourceById(source.id),
      service.resolveSourceById(source.id),
      service.resolveSourceById(source.id),
    ]);

    releaseResolve();
    const results = await pending;

    assert.equal(resolveCalls, 1);
    for (const resolved of results) {
      assert.equal(resolved?.streamUrl, "https://cdn.example.com/live/stream-1.m3u8");
    }

    currentNow += 5 * MINUTE_MS;
    const cachedResult = await service.resolveSourceById(source.id);
    assert.equal(resolveCalls, 1);
    assert.equal(cachedResult?.streamUrl, "https://cdn.example.com/live/stream-1.m3u8");

    currentNow += 6 * MINUTE_MS;
    const expiredRefresh = await service.resolveSourceById(source.id);
    assert.equal(resolveCalls, 2);
    assert.equal(expiredRefresh?.streamUrl, "https://cdn.example.com/live/stream-2.m3u8");
  });

  it("invalidateResolvedStream + forceRefresh forces a fresh provider resolution", async () => {
    const currentNow = BASE_NOW_MS;
    let resolveCalls = 0;

    const source = makeSource({ id: "sports:mock:src-refresh" });
    const event = makeEvent({
      id: "sports:mock:evt-refresh",
      isLive: true,
      sources: [source],
    });

    const registry = createMockRegistry({
      getEvents: async () => [event],
      resolveStream: async () => {
        resolveCalls += 1;
        return {
          streamUrl: `https://cdn.example.com/live/refresh-${resolveCalls}.m3u8`,
          headers: { userAgent: "Mozilla/5.0" },
          format: "hls",
          expiresAt: currentNow + 30 * MINUTE_MS,
        };
      },
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => currentNow,
      enabled: true,
    });

    const first = await service.resolveSourceById(source.id);
    assert.equal(resolveCalls, 1);
    assert.equal(first?.streamUrl, "https://cdn.example.com/live/refresh-1.m3u8");

    service.invalidateResolvedStream(source.id);
    const second = await service.resolveSourceById(source.id, { forceRefresh: true });
    assert.equal(resolveCalls, 2);
    assert.equal(second?.streamUrl, "https://cdn.example.com/live/refresh-2.m3u8");

    const third = await service.resolveSourceById(source.id);
    assert.equal(resolveCalls, 2);
    assert.equal(third?.streamUrl, "https://cdn.example.com/live/refresh-2.m3u8");
  });

  it("returns empty events when enabled is false", async () => {
    let getEventsCalls = 0;
    let resolveCalls = 0;

    const registry = createMockRegistry({
      getEvents: async () => {
        getEventsCalls += 1;
        return [makeEvent()];
      },
      resolveStream: async () => {
        resolveCalls += 1;
        return {
          streamUrl: "https://cdn.example.com/live/disabled.m3u8",
          headers: {},
          format: "hls",
          expiresAt: BASE_NOW_MS + 10 * MINUTE_MS,
        };
      },
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => BASE_NOW_MS,
      enabled: false,
    });

    const eventsResult = await service.getActiveEvents();
    const sourceRef = await service.getSourceRefById("sports:mock:src-1");
    const resolved = await service.resolveSourceById("sports:mock:src-1");

    assert.deepEqual(eventsResult, { events: [], errors: [] });
    assert.equal(sourceRef, null);
    assert.equal(resolved, null);
    assert.equal(getEventsCalls, 0);
    assert.equal(resolveCalls, 0);
  });

  it("refreshes sourcesById when expired and cleans up in-flight state on resolution failure", async () => {
    let currentNow = BASE_NOW_MS;
    let getEventsCalls = 0;
    let resolveCalls = 0;

    const sourceA = makeSource({ id: "sports:mock:src-a" });
    const sourceB = makeSource({ id: "sports:mock:src-b" });

    const registry = createMockRegistry({
      getEvents: async () => {
        getEventsCalls += 1;
        const source = getEventsCalls === 1 ? sourceA : sourceB;
        return [makeEvent({ id: `sports:mock:evt-${getEventsCalls}`, sources: [source] })];
      },
      resolveStream: async (source) => {
        resolveCalls += 1;
        if (resolveCalls === 1) {
          throw new SportsProviderError("mock", "TRANSIENT", "Temporary failure");
        }
        return {
          streamUrl: `https://cdn.example.com/live/${source.id}.m3u8`,
          headers: {},
          format: "hls",
          expiresAt: currentNow + 10 * MINUTE_MS,
        };
      },
    });

    const service = createSportsLiveService({
      registry,
      nowFn: () => currentNow,
      enabled: true,
    });

    assert.equal((await service.getSourceRefById(sourceA.id))?.id, sourceA.id);
    assert.equal(getEventsCalls, 1);

    await assert.rejects(
      () => service.resolveSourceById(sourceA.id),
      (err: unknown) => err instanceof SportsProviderError && err.code === "TRANSIENT",
    );

    const retried = await service.resolveSourceById(sourceA.id);
    assert.equal(resolveCalls, 2);
    assert.equal(retried?.streamUrl, "https://cdn.example.com/live/sports:mock:src-a.m3u8");

    currentNow += 6 * MINUTE_MS;
    const refreshedSource = await service.getSourceRefById(sourceB.id);
    assert.equal(getEventsCalls, 2);
    assert.equal(refreshedSource?.id, sourceB.id);
    assert.equal(await service.getSourceRefById("sports:mock:nonexistent"), null);
  });
});
