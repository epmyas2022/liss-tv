import {
  extractMediaUrlWithPlaywright,
  type MediaUrlExtractor,
} from "@/lib/live-tv/sports/browser-pool";
import type { SportsEventProvider } from "@/lib/live-tv/sports/types";
import { getLacanchaEvents } from "@/lib/live-tv/sports/providers/lacancha/get-events";
import { getLacanchaStream } from "@/lib/live-tv/sports/providers/lacancha/get-stream";
import { LACANCHA_PROVIDER_ID } from "@/lib/live-tv/sports/providers/lacancha/mapper";

const DEFAULT_LACANCHA_BASE_URL = "https://lacancha.tv";

export interface LacanchaProviderDeps {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  browserExtractor?: MediaUrlExtractor;
  nowFn?: () => number;
}

export function createLacanchaProvider(
  deps?: LacanchaProviderDeps,
): SportsEventProvider {
  const baseUrl =
    deps?.baseUrl || process.env.LACANCHA_BASE_URL || DEFAULT_LACANCHA_BASE_URL;
  const fetchFn = deps?.fetchFn ?? fetch;
  const browserExtractor =
    deps?.browserExtractor ?? extractMediaUrlWithPlaywright;
  const nowFn = deps?.nowFn ?? Date.now;

  return {
    id: LACANCHA_PROVIDER_ID,
    name: "LaCancha",
    getEvents(signal) {
      return getLacanchaEvents({ baseUrl, fetchFn, nowFn }, signal);
    },
    resolveStream(source, signal) {
      return getLacanchaStream(
        source,
        { baseUrl, fetchFn, browserExtractor, nowFn },
        signal,
      );
    },
  };
}
