import {
  SportsProviderError,
  type LiveSportsEvent,
  type ResolvedSportsStream,
  type SportsEventProvider,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";

const DEFAULT_GET_EVENTS_TIMEOUT_MS = 8_000;

export interface GetAllSportsEventsOptions {
  timeoutMs?: number;
}

export interface GetAllSportsEventsResult {
  events: LiveSportsEvent[];
  errors: string[];
}

function formatProviderError(providerId: string, reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  return `[${providerId}] ${message}`;
}

async function fetchProviderEventsWithTimeout(
  provider: SportsEventProvider,
  timeoutMs: number,
): Promise<LiveSportsEvent[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  if (signal.aborted) {
    throw (
      signal.reason ??
      new SportsProviderError(
        provider.id,
        "TIMEOUT",
        `Provider "${provider.id}" timed out after ${timeoutMs}ms`,
      )
    );
  }

  return new Promise<LiveSportsEvent[]>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new SportsProviderError(
              provider.id,
              "TIMEOUT",
              `Provider "${provider.id}" timed out after ${timeoutMs}ms`,
            ),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });

    Promise.resolve()
      .then(() => provider.getEvents(signal))
      .then(
        (events) => {
          signal.removeEventListener("abort", onAbort);
          resolve(events);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
  });
}

export class SportsProviderRegistry {
  private readonly providers: SportsEventProvider[];
  private readonly providersById: Map<string, SportsEventProvider>;

  constructor(providers: SportsEventProvider[]) {
    this.providers = [...providers];
    this.providersById = new Map(
      this.providers.map((provider) => [provider.id, provider]),
    );
  }

  public async getAllEvents(
    options?: GetAllSportsEventsOptions,
  ): Promise<GetAllSportsEventsResult> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_GET_EVENTS_TIMEOUT_MS;
    const settled = await Promise.allSettled(
      this.providers.map((provider) =>
        fetchProviderEventsWithTimeout(provider, timeoutMs),
      ),
    );

    const events: LiveSportsEvent[] = [];
    const errors: string[] = [];

    for (let i = 0; i < settled.length; i += 1) {
      const outcome = settled[i];
      const provider = this.providers[i];
      if (outcome.status === "rejected") {
        errors.push(formatProviderError(provider.id, outcome.reason));
        continue;
      }
      events.push(...outcome.value);
    }

    return { events, errors };
  }

  public async resolveStream(
    source: SportsSourceRef,
    signal?: AbortSignal,
  ): Promise<ResolvedSportsStream> {
    const provider = this.providersById.get(source.providerId);
    if (!provider) {
      throw new SportsProviderError(
        source.providerId,
        "UNKNOWN_PROVIDER",
        `No sports provider registered for providerId "${source.providerId}"`,
      );
    }
    return provider.resolveStream(source, signal);
  }
}
