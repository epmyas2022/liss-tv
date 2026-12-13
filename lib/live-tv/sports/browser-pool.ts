import type { LiveStreamFormat, LiveStreamHeaders } from "@/lib/live-tv/types";
import {
  SportsDrmUnsupportedError,
  SportsStreamNotFoundError,
} from "@/lib/live-tv/sports/types";
import { BROWSER_UA } from "@/utils/browser";

export const DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY = 2;
export const DEFAULT_PLAYWRIGHT_TIMEOUT_MS = 15_000;

const SEMAPHORE_GLOBAL_KEY = Symbol.for("liss-tv.playwright-semaphore");

const CHROMIUM_LAUNCH_ARGS = [
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--disable-blink-features=AutomationControlled",
  "--disable-gpu",
  "--disable-extensions",
  "--mute-audio",
  "--autoplay-policy=no-user-gesture-required",
];

const DEFAULT_EMBED_HOST_ORIGIN = "https://embed.local";
const JW_POLL_INTERVAL_MS = 600;

const BLOCKED_RESOURCE_TYPES = new Set(["image", "font", "stylesheet"]);

const AD_DOMAIN_SUBSTRINGS = [
  "doubleclick.net",
  "googlesyndication.com",
  "google-analytics.com",
  "googletagmanager.com",
  "popads.net",
  "popcash.net",
  "adsterra.com",
  "propellerads.com",
  "exoclick.com",
  "juicyads.com",
  "jads.co",
  "onclickads.net",
  "adnxs.com",
  "taboola.com",
  "outbrain.com",
];

export interface BrowserPoolOptions {
  maxConcurrency?: number;
  defaultTimeoutMs?: number;
}

export class PlaywrightSemaphore {
  private readonly maxConcurrency: number;
  private readonly defaultTimeoutMs: number;
  private activeCount = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(options?: BrowserPoolOptions) {
    const requestedMax =
      options?.maxConcurrency ?? DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY;
    const requestedTimeout =
      options?.defaultTimeoutMs ?? DEFAULT_PLAYWRIGHT_TIMEOUT_MS;
    this.maxConcurrency = Math.max(1, Math.floor(requestedMax));
    this.defaultTimeoutMs = Math.max(1, Math.floor(requestedTimeout));
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  private acquire(): Promise<void> {
    if (this.activeCount < this.maxConcurrency) {
      this.activeCount += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waitQueue.push(resolve);
    });
  }

  private release(): void {
    const nextWaiter = this.waitQueue.shift();
    if (nextWaiter) {
      nextWaiter();
      return;
    }
    this.activeCount = Math.max(0, this.activeCount - 1);
  }

  public async run<T>(
    task: (signal: AbortSignal) => Promise<T>,
    timeoutMs?: number,
  ): Promise<T> {
    await this.acquire();

    const effectiveTimeoutMs = Math.max(
      1,
      Math.floor(timeoutMs ?? this.defaultTimeoutMs),
    );
    const controller = new AbortController();
    let released = false;
    let settled = false;

    const releaseOnce = () => {
      if (released) {
        return;
      }
      released = true;
      this.release();
    };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        const timeoutError = new Error(
          `Playwright task timed out after ${effectiveTimeoutMs}ms`,
        );
        controller.abort(timeoutError);
        releaseOnce();
        reject(timeoutError);
      }, effectiveTimeoutMs);

      Promise.resolve()
        .then(() => task(controller.signal))
        .then(
          (value) => {
            clearTimeout(timer);
            releaseOnce();
            if (!settled) {
              settled = true;
              resolve(value);
            }
          },
          (error: unknown) => {
            clearTimeout(timer);
            releaseOnce();
            if (!settled) {
              settled = true;
              reject(error);
            }
          },
        );
    });
  }
}

type GlobalWithSemaphore = typeof globalThis & {
  [SEMAPHORE_GLOBAL_KEY]?: PlaywrightSemaphore;
};

function getOrCreateSharedSemaphore(): PlaywrightSemaphore {
  const globalStore = globalThis as GlobalWithSemaphore;
  if (!globalStore[SEMAPHORE_GLOBAL_KEY]) {
    globalStore[SEMAPHORE_GLOBAL_KEY] = new PlaywrightSemaphore({
      maxConcurrency: DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY,
      defaultTimeoutMs: DEFAULT_PLAYWRIGHT_TIMEOUT_MS,
    });
  }
  return globalStore[SEMAPHORE_GLOBAL_KEY];
}

export const sharedPlaywrightSemaphore: PlaywrightSemaphore =
  getOrCreateSharedSemaphore();

export type MediaUrlExtractor = (
  targetUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<{
  streamUrl: string;
  headers: LiveStreamHeaders;
  format: LiveStreamFormat;
}>;

function isHlsResponse(url: string, contentType: string): boolean {
  const lowerUrl = url.toLowerCase();
  const lowerType = contentType.toLowerCase();
  return (
    lowerUrl.includes(".m3u8") ||
    lowerType.includes("mpegurl") ||
    lowerType.includes("x-mpegurl")
  );
}

function isDashResponse(url: string, contentType: string): boolean {
  const lowerUrl = url.toLowerCase();
  const lowerType = contentType.toLowerCase();
  return lowerUrl.includes(".mpd") || lowerType.includes("dash+xml");
}

function isBlockedRequest(url: string, resourceType: string): boolean {
  if (BLOCKED_RESOURCE_TYPES.has(resourceType)) {
    return true;
  }
  const lowerUrl = url.toLowerCase();
  return AD_DOMAIN_SUBSTRINGS.some((domain) => lowerUrl.includes(domain));
}

function safeOrigin(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function buildCapturedHeaders(
  requestHeaders: Record<string, string>,
  fallbackReferer: string,
): LiveStreamHeaders {
  const referer = requestHeaders["referer"] || fallbackReferer;
  const origin = requestHeaders["origin"] || safeOrigin(referer);
  const userAgent = requestHeaders["user-agent"] || BROWSER_UA;

  return {
    userAgent,
    ...(referer ? { referer } : {}),
    ...(origin ? { origin } : {}),
  };
}

export interface PlaywrightFrameLike {
  url(): string;
  evaluate<T>(fn: () => T): Promise<T>;
}

export interface PlaywrightRouteLike {
  request(): { url(): string; resourceType(): string };
  abort(): Promise<void>;
  continue(): Promise<void>;
  fulfill?(response: {
    status?: number;
    contentType?: string;
    body?: string;
  }): Promise<void>;
}

export interface PlaywrightResponseLike {
  url(): string;
  status(): number;
  headers(): Record<string, string>;
  request(): { headers(): Record<string, string> };
}

export interface PlaywrightPageLike {
  url(): string;
  frames?(): PlaywrightFrameLike[];
  route(
    url: string,
    handler: (route: PlaywrightRouteLike) => unknown,
  ): Promise<unknown>;
  unrouteAll(options?: {
    behavior?: "wait" | "ignoreErrors" | "default";
  }): Promise<void>;
  on(
    event: "response",
    listener: (response: PlaywrightResponseLike) => void,
  ): unknown;
  goto(
    url: string,
    options?: { waitUntil?: "domcontentloaded"; timeout?: number },
  ): Promise<unknown>;
}

export interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  close(): Promise<void>;
}

export interface PlaywrightBrowserLike {
  newContext(options?: {
    userAgent?: string;
    ignoreHTTPSErrors?: boolean;
  }): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
}

export interface PlaywrightExtractorDeps {
  launchBrowser?: (options: {
    headless: boolean;
    channel?: string;
    args: string[];
  }) => Promise<PlaywrightBrowserLike>;
  semaphore?: PlaywrightSemaphore;
}

function toAbortError(signal: AbortSignal, targetUrl: string): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new SportsStreamNotFoundError(
        "playwright",
        `Playwright extraction aborted for ${targetUrl}`,
      );
}

export function extractMediaUrlWithPlaywright(
  targetUrl: string,
  options?: { timeoutMs?: number; signal?: AbortSignal },
  deps?: PlaywrightExtractorDeps,
): Promise<{
  streamUrl: string;
  headers: LiveStreamHeaders;
  format: LiveStreamFormat;
}> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_PLAYWRIGHT_TIMEOUT_MS;
  const semaphore = deps?.semaphore ?? sharedPlaywrightSemaphore;

  return semaphore.run(async (poolSignal) => {
    const combinedSignal = options?.signal
      ? AbortSignal.any([poolSignal, options.signal])
      : poolSignal;

    if (combinedSignal.aborted) {
      throw toAbortError(combinedSignal, targetUrl);
    }

    const launchBrowser =
      deps?.launchBrowser ??
      (async (launchOptions: {
        headless: boolean;
        channel?: string;
        args: string[];
      }) => {
        const { chromium } = await import("playwright");
        return chromium.launch(launchOptions);
      });

    let browser: PlaywrightBrowserLike | null = null;
    let context: PlaywrightContextLike | null = null;
    let page: PlaywrightPageLike | null = null;
    let inFlightClose: Promise<void> | null = null;

    const closeSafely = async (): Promise<void> => {
      if (inFlightClose) {
        await inFlightClose;
        if (!page && !context && !browser) {
          return;
        }
      }

      const currentPage = page;
      const currentContext = context;
      const currentBrowser = browser;
      page = null;
      context = null;
      browser = null;

      if (!currentPage && !currentContext && !currentBrowser) {
        return;
      }

      const runClose = (async () => {
        if (currentPage) {
          await currentPage
            .unrouteAll({ behavior: "ignoreErrors" })
            .catch(() => undefined);
        }
        if (currentContext) {
          await currentContext.close().catch(() => undefined);
        }
        if (currentBrowser) {
          await currentBrowser.close().catch(() => undefined);
        }
      })();

      inFlightClose = runClose;
      try {
        await runClose;
      } finally {
        if (inFlightClose === runClose) {
          inFlightClose = null;
        }
      }
    };

    const onAbort = () => {
      void closeSafely();
    };
    combinedSignal.addEventListener("abort", onAbort, { once: true });

    try {
      browser = await launchBrowser({
        headless: true,
        channel: "chromium",
        args: CHROMIUM_LAUNCH_ARGS,
      });
      if (combinedSignal.aborted) {
        throw toAbortError(combinedSignal, targetUrl);
      }

      context = await browser.newContext({
        userAgent: BROWSER_UA,
        ignoreHTTPSErrors: true,
      });
      if (combinedSignal.aborted) {
        throw toAbortError(combinedSignal, targetUrl);
      }

      page = await context.newPage();
      if (combinedSignal.aborted) {
        throw toAbortError(combinedSignal, targetUrl);
      }

      const shouldUseIframeHost =
        typeof page.frames === "function" && /\/embed\//i.test(targetUrl);
      const virtualHostUrl = `${DEFAULT_EMBED_HOST_ORIGIN}/__liss_host__`;

      await page.route("**/*", (route) => {
        const request = route.request();
        if (
          shouldUseIframeHost &&
          request.url() === virtualHostUrl &&
          typeof route.fulfill === "function"
        ) {
          const escapedSrc = targetUrl.replace(/"/g, "&quot;");
          void route
            .fulfill({
              status: 200,
              contentType: "text/html",
              body: `<!doctype html><html><body style="margin:0;background:#000"><iframe src="${escapedSrc}" allow="autoplay; fullscreen" style="width:1280px;height:720px;border:0"></iframe></body></html>`,
            })
            .catch(() => undefined);
          return;
        }
        if (isBlockedRequest(request.url(), request.resourceType())) {
          void route.abort().catch(() => undefined);
          return;
        }
        void route.continue().catch(() => undefined);
      });
      if (combinedSignal.aborted) {
        throw toAbortError(combinedSignal, targetUrl);
      }

      const activePage = page;
      let jwPollTimer: ReturnType<typeof setInterval> | null = null;
      const clearJwPoll = () => {
        if (jwPollTimer) {
          clearInterval(jwPollTimer);
          jwPollTimer = null;
        }
      };

      const mediaPromise = new Promise<{
        streamUrl: string;
        headers: LiveStreamHeaders;
        format: LiveStreamFormat;
      }>((resolve, reject) => {
        let done = false;

        const onMediaAbort = () => {
          finishReject(toAbortError(combinedSignal, targetUrl));
        };

        const finishResolve = (result: {
          streamUrl: string;
          headers: LiveStreamHeaders;
          format: LiveStreamFormat;
        }) => {
          if (done) {
            return;
          }
          done = true;
          clearJwPoll();
          combinedSignal.removeEventListener("abort", onMediaAbort);
          resolve(result);
        };

        const finishReject = (error: Error) => {
          if (done) {
            return;
          }
          done = true;
          clearJwPoll();
          combinedSignal.removeEventListener("abort", onMediaAbort);
          reject(error);
        };

        if (combinedSignal.aborted) {
          finishReject(toAbortError(combinedSignal, targetUrl));
          return;
        }

        combinedSignal.addEventListener("abort", onMediaAbort, { once: true });

        activePage.on("response", (response) => {
          if (done) {
            return;
          }
          const status = response.status();
          if (status < 200 || status >= 400) {
            return;
          }
          const responseUrl = response.url();
          const contentType = response.headers()["content-type"] ?? "";

          if (isDashResponse(responseUrl, contentType)) {
            finishReject(
              new SportsDrmUnsupportedError(
                "playwright",
                `Unsupported DASH/DRM stream detected at ${responseUrl}`,
              ),
            );
            return;
          }

          if (isHlsResponse(responseUrl, contentType)) {
            const fallbackReferer =
              shouldUseIframeHost ? targetUrl : activePage.url() || targetUrl;
            const headers = buildCapturedHeaders(
              response.request().headers(),
              fallbackReferer,
            );
            finishResolve({
              streamUrl: responseUrl,
              headers,
              format: "hls",
            });
          }
        });

        if (typeof activePage.frames === "function") {
          jwPollTimer = setInterval(() => {
            if (done || combinedSignal.aborted) {
              clearJwPoll();
              return;
            }
            const frames = activePage.frames?.() ?? [];
            for (const frame of frames) {
              const frameUrl = frame.url();
              if (!frameUrl || frameUrl === "about:blank" || frameUrl === virtualHostUrl) {
                continue;
              }
              void frame
                .evaluate(() => {
                  type JwInstance = {
                    setMute?: (m: boolean) => void;
                    play?: (state?: boolean) => void;
                    getPlaylist?: () => Array<{
                      file?: string;
                      sources?: Array<{ file?: string }>;
                    }>;
                  };
                  const w = globalThis as unknown as {
                    jwplayer?: () => JwInstance;
                  };
                  if (typeof w.jwplayer !== "function") {
                    return null;
                  }
                  const jw = w.jwplayer();
                  if (!jw) {
                    return null;
                  }
                  try {
                    jw.setMute?.(true);
                    jw.play?.(true);
                  } catch {
                    // Ignore autoplay gesture errors
                  }
                  const playlist = jw.getPlaylist?.();
                  const first = playlist?.[0];
                  return first?.file || first?.sources?.[0]?.file || null;
                })
                .then((fileUrl) => {
                  if (done || typeof fileUrl !== "string" || !/^https?:\/\//i.test(fileUrl)) {
                    return;
                  }
                  if (isDashResponse(fileUrl, "")) {
                    finishReject(
                      new SportsDrmUnsupportedError(
                        "playwright",
                        `Unsupported DASH/DRM stream detected at ${fileUrl}`,
                      ),
                    );
                    return;
                  }
                  if (isHlsResponse(fileUrl, "")) {
                    const frameOrigin = safeOrigin(frameUrl) ?? safeOrigin(targetUrl);
                    finishResolve({
                      streamUrl: fileUrl,
                      headers: {
                        userAgent: BROWSER_UA,
                        ...(frameOrigin ? { origin: frameOrigin, referer: `${frameOrigin}/` } : {}),
                      },
                      format: "hls",
                    });
                  }
                })
                .catch(() => undefined);
            }
          }, JW_POLL_INTERVAL_MS);
        }
      });

      void activePage
        .goto(shouldUseIframeHost ? virtualHostUrl : targetUrl, {
          waitUntil: "domcontentloaded",
          timeout: timeoutMs,
        })
        .catch(() => undefined);

      try {
        return await mediaPromise;
      } finally {
        clearJwPoll();
      }
    } finally {
      combinedSignal.removeEventListener("abort", onAbort);
      await closeSafely();
    }
  }, timeoutMs);
}
