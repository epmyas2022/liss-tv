import {
  SportsProviderError,
  type LiveSportsEvent,
} from "@/lib/live-tv/sports/types";
import {
  LACANCHA_PROVIDER_ID,
  mapLacanchaHtmlToEvents,
} from "@/lib/live-tv/sports/providers/lacancha/mapper";
import { BROWSER_UA } from "@/utils/browser";

const DEFAULT_EVENTS_TIMEOUT_MS = 10_000;

export interface GetLacanchaEventsDeps {
  baseUrl: string;
  fetchFn: typeof fetch;
  nowFn: () => number;
}

function createRequestSignal(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_EVENTS_TIMEOUT_MS,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) {
    return timeoutSignal;
  }
  return AbortSignal.any([externalSignal, timeoutSignal]);
}

export async function getLacanchaEvents(
  deps: GetLacanchaEventsDeps,
  signal?: AbortSignal,
): Promise<LiveSportsEvent[]> {
  try {
    const response = await deps.fetchFn(deps.baseUrl, {
      method: "GET",
      headers: {
        "user-agent": BROWSER_UA,
        accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "es-ES,es;q=0.9,en;q=0.8",
      },
      signal: createRequestSignal(signal),
    });

    if (!response.ok) {
      throw new SportsProviderError(
        LACANCHA_PROVIDER_ID,
        "HTTP_ERROR",
        `LaCancha returned HTTP ${response.status} for ${deps.baseUrl}`,
      );
    }

    const html = await response.text();
    return mapLacanchaHtmlToEvents(html, {
      baseUrl: deps.baseUrl,
      nowMs: deps.nowFn(),
    });
  } catch (error: unknown) {
    if (error instanceof SportsProviderError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new SportsProviderError(
      LACANCHA_PROVIDER_ID,
      "FETCH_ERROR",
      `Failed to fetch LaCancha schedule from ${deps.baseUrl}: ${message}`,
      { cause: error },
    );
  }
}
