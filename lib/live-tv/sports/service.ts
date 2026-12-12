import { createLacanchaProvider } from "@/lib/live-tv/sports/providers/lacancha/index";
import { SportsProviderRegistry } from "@/lib/live-tv/sports/registry";
import type {
  LiveSportsEvent,
  ResolvedSportsStream,
  SportsSourceRef,
} from "@/lib/live-tv/sports/types";

export const SPORTS_EVENTS_GROUP = "Eventos en Vivo";
export const DEFAULT_EVENTS_CACHE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_PRE_MATCH_WINDOW_MS = 25 * 60 * 1000;
export const DEFAULT_POST_MATCH_WINDOW_MS = 3 * 60 * 60 * 1000;

export interface SportsLiveServiceOptions {
  registry?: SportsProviderRegistry;
  eventsCacheTtlMs?: number;
  preMatchWindowMs?: number;
  postMatchWindowMs?: number;
  enabled?: boolean;
  nowFn?: () => number;
}

export interface ActiveSportsEventsResult {
  events: LiveSportsEvent[];
  errors: string[];
}

interface CachedEventsEntry extends ActiveSportsEventsResult {
  expiresAt: number;
}

function createDefaultSportsRegistry(): SportsProviderRegistry {
  return new SportsProviderRegistry([createLacanchaProvider()]);
}

function cloneEventsResult(entry: ActiveSportsEventsResult): ActiveSportsEventsResult {
  return {
    events: [...entry.events],
    errors: [...entry.errors],
  };
}

export class SportsLiveService {
  private readonly registry: SportsProviderRegistry;
  private readonly eventsCacheTtlMs: number;
  private readonly preMatchWindowMs: number;
  private readonly postMatchWindowMs: number;
  private readonly enabled: boolean;
  private readonly nowFn: () => number;

  private eventsCache: CachedEventsEntry | null = null;
  private inFlightEvents: Promise<ActiveSportsEventsResult> | null = null;
  private sourcesById = new Map<string, SportsSourceRef>();
  private readonly resolvedCache = new Map<string, ResolvedSportsStream>();
  private readonly inFlightResolutions = new Map<string, Promise<ResolvedSportsStream>>();

  constructor(options: SportsLiveServiceOptions = {}) {
    this.registry = options.registry ?? createDefaultSportsRegistry();
    this.eventsCacheTtlMs = options.eventsCacheTtlMs ?? DEFAULT_EVENTS_CACHE_TTL_MS;
    this.preMatchWindowMs = options.preMatchWindowMs ?? DEFAULT_PRE_MATCH_WINDOW_MS;
    this.postMatchWindowMs = options.postMatchWindowMs ?? DEFAULT_POST_MATCH_WINDOW_MS;
    this.enabled = options.enabled ?? process.env.LIVE_SPORTS_ENABLED !== "false";
    this.nowFn = options.nowFn ?? Date.now;
  }

  public async getActiveEvents(): Promise<ActiveSportsEventsResult> {
    if (!this.enabled) {
      return { events: [], errors: [] };
    }

    if (this.isEventsCacheValid() && this.eventsCache) {
      return cloneEventsResult(this.eventsCache);
    }

    if (this.inFlightEvents) {
      return this.inFlightEvents.then(cloneEventsResult);
    }

    let settled = false;
    let promise: Promise<ActiveSportsEventsResult> | null = null;

    promise = (async (): Promise<ActiveSportsEventsResult> => {
      try {
        const result = await this.registry.getAllEvents();
        const now = this.nowFn();
        const activeEvents = result.events.filter((event) =>
          this.isEventInActiveWindow(event, now),
        );

        this.rebuildSourcesIndex(activeEvents);
        this.eventsCache = {
          events: activeEvents,
          errors: result.errors,
          expiresAt: now + this.eventsCacheTtlMs,
        };

        return cloneEventsResult(this.eventsCache);
      } finally {
        settled = true;
        if (this.inFlightEvents === promise) {
          this.inFlightEvents = null;
        }
      }
    })();

    if (!settled) {
      this.inFlightEvents = promise;
    }

    return promise.then(cloneEventsResult);
  }

  public async getSourceRefById(sourceId: string): Promise<SportsSourceRef | null> {
    if (!this.enabled) {
      return null;
    }

    if (!this.isEventsCacheValid() || this.sourcesById.size === 0) {
      await this.getActiveEvents();
    }

    return this.sourcesById.get(sourceId) ?? null;
  }

  public async resolveSourceById(
    sourceId: string,
    options?: { forceRefresh?: boolean },
  ): Promise<ResolvedSportsStream | null> {
    if (!this.enabled) {
      return null;
    }

    const source = await this.getSourceRefById(sourceId);
    if (!source) {
      return null;
    }

    const forceRefresh = options?.forceRefresh === true;
    if (forceRefresh) {
      this.resolvedCache.delete(sourceId);
      this.inFlightResolutions.delete(sourceId);
    } else {
      const cached = this.resolvedCache.get(sourceId);
      if (cached) {
        if (cached.expiresAt > this.nowFn()) {
          return cached;
        }
        this.resolvedCache.delete(sourceId);
      }

      const pending = this.inFlightResolutions.get(sourceId);
      if (pending) {
        return pending;
      }
    }

    let settled = false;
    let promise: Promise<ResolvedSportsStream> | null = null;

    promise = (async (): Promise<ResolvedSportsStream> => {
      try {
        const resolved = await this.registry.resolveStream(source);
        if (
          this.inFlightResolutions.get(sourceId) === promise &&
          resolved.expiresAt > this.nowFn()
        ) {
          this.resolvedCache.set(sourceId, resolved);
        }
        return resolved;
      } finally {
        settled = true;
        if (this.inFlightResolutions.get(sourceId) === promise) {
          this.inFlightResolutions.delete(sourceId);
        }
      }
    })();

    if (!settled) {
      this.inFlightResolutions.set(sourceId, promise);
    }

    return promise;
  }

  public invalidateResolvedStream(sourceId: string): void {
    this.resolvedCache.delete(sourceId);
    this.inFlightResolutions.delete(sourceId);
  }

  private isEventsCacheValid(): boolean {
    return this.eventsCache !== null && this.eventsCache.expiresAt > this.nowFn();
  }

  private isEventInActiveWindow(event: LiveSportsEvent, nowMs: number): boolean {
    if (event.isLive) {
      return true;
    }
    if (!event.startsAt) {
      return false;
    }

    const startsAtMs = Date.parse(event.startsAt);
    if (Number.isNaN(startsAtMs)) {
      return false;
    }

    return (
      startsAtMs >= nowMs - this.postMatchWindowMs &&
      startsAtMs <= nowMs + this.preMatchWindowMs
    );
  }

  private rebuildSourcesIndex(events: LiveSportsEvent[]): void {
    const nextSources = new Map<string, SportsSourceRef>();
    for (const event of events) {
      for (const source of event.sources) {
        nextSources.set(source.id, source);
      }
    }
    this.sourcesById = nextSources;
  }
}

export function createSportsLiveService(
  options?: SportsLiveServiceOptions,
): SportsLiveService {
  return new SportsLiveService(options);
}

export const sportsLiveService = createSportsLiveService();
