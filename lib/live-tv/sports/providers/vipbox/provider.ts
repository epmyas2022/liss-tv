import {
  SportsProviderError,
  type LiveSportsEvent,
  type ResolvedSportsStream,
  type SportsEventProvider,
  type SportsSourceRef,
} from "@/lib/live-tv/sports/types";
import { parseVipboxEventsHtml } from "@/lib/live-tv/sports/providers/vipbox/parser";
import {
  resolveVipboxStream,
  type VipboxResolverDeps,
} from "@/lib/live-tv/sports/providers/vipbox/resolver";
import {
  VIPBOX_BASE_URL,
  VIPBOX_FOOTBALL_LIST_PATH,
  VIPBOX_PROVIDER_ID,
  VIPBOX_PROVIDER_NAME,
} from "@/lib/live-tv/sports/providers/vipbox/types";
import { BROWSER_UA } from "@/utils/browser";

const EVENTS_LIST_TIMEOUT_MS = 8_000;

export interface VipboxSportsProviderOptions extends VipboxResolverDeps {
  listPath?: string;
}

export class VipboxSportsProvider implements SportsEventProvider {
  public readonly id = VIPBOX_PROVIDER_ID;
  public readonly name = VIPBOX_PROVIDER_NAME;

  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly listPath: string;
  private readonly userAgent: string;
  private readonly nowFn: () => number;

  constructor(options: VipboxSportsProviderOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.baseUrl = options.baseUrl ?? VIPBOX_BASE_URL;
    this.listPath = options.listPath ?? VIPBOX_FOOTBALL_LIST_PATH;
    this.userAgent = options.userAgent ?? BROWSER_UA;
    this.nowFn = options.nowFn ?? Date.now;
  }

  public async getEvents(signal?: AbortSignal): Promise<LiveSportsEvent[]> {
    const listUrl = new URL(this.listPath, this.baseUrl).href;
    const timeoutSignal = AbortSignal.timeout(EVENTS_LIST_TIMEOUT_MS);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchFn(listUrl, {
        headers: {
          "User-Agent": this.userAgent,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
        redirect: "follow",
        signal: combinedSignal,
      });
    } catch (error: unknown) {
      throw new SportsProviderError(
        this.id,
        "FETCH_FAILED",
        `Failed to fetch VIPBox schedule from ${listUrl}`,
        { cause: error },
      );
    }

    if (!response.ok) {
      throw new SportsProviderError(
        this.id,
        "UPSTREAM_HTTP_ERROR",
        `VIPBox schedule returned HTTP ${response.status}`,
      );
    }

    const html = await response.text();
    return parseVipboxEventsHtml(html, this.baseUrl);
  }

  public async resolveStream(
    source: SportsSourceRef,
    signal?: AbortSignal,
  ): Promise<ResolvedSportsStream> {
    return resolveVipboxStream(
      source.targetUrl,
      {
        fetchFn: this.fetchFn,
        baseUrl: this.baseUrl,
        userAgent: this.userAgent,
        nowFn: this.nowFn,
      },
      signal,
    );
  }
}
