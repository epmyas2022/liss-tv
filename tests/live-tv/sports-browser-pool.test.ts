import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY,
  DEFAULT_PLAYWRIGHT_TIMEOUT_MS,
  extractMediaUrlWithPlaywright,
  PlaywrightSemaphore,
  sharedPlaywrightSemaphore,
  type PlaywrightBrowserLike,
  type PlaywrightContextLike,
  type PlaywrightPageLike,
  type PlaywrightResponseLike,
  type PlaywrightRouteLike,
} from "@/lib/live-tv/sports/browser-pool";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("PlaywrightSemaphore", () => {
  it("exports expected defaults and a process-wide singleton", () => {
    assert.equal(DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY, 2);
    assert.equal(DEFAULT_PLAYWRIGHT_TIMEOUT_MS, 15_000);
    assert.ok(sharedPlaywrightSemaphore instanceof PlaywrightSemaphore);
    assert.equal(sharedPlaywrightSemaphore.getActiveCount(), 0);
  });

  it("enforces maxConcurrency = 2 and releases slot on completion or error", async () => {
    const semaphore = new PlaywrightSemaphore({
      maxConcurrency: 2,
      defaultTimeoutMs: 2_000,
    });

    let peakActive = 0;

    const runTracked = (index: number, shouldFail: boolean) =>
      semaphore.run(async () => {
        peakActive = Math.max(peakActive, semaphore.getActiveCount());
        await delay(30);
        if (shouldFail) {
          throw new Error(`task-${index}-failed`);
        }
        return `ok-${index}`;
      });

    const results = await Promise.allSettled([
      runTracked(1, false),
      runTracked(2, true),
      runTracked(3, false),
      runTracked(4, false),
    ]);

    assert.equal(peakActive, 2);
    assert.equal(semaphore.getActiveCount(), 0);

    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[0].value, "ok-1");
    assert.equal(results[1].status, "rejected");
    assert.match(String(results[1].reason), /task-2-failed/);
    assert.equal(results[2].status, "fulfilled");
    assert.equal(results[2].value, "ok-3");
    assert.equal(results[3].status, "fulfilled");
    assert.equal(results[3].value, "ok-4");
  });

  it("aborts task that exceeds timeoutMs and frees the slot", async () => {
    const semaphore = new PlaywrightSemaphore({
      maxConcurrency: 1,
      defaultTimeoutMs: 500,
    });

    let signalAborted = false;

    await assert.rejects(
      () =>
        semaphore.run(
          (signal) =>
            new Promise<string>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  signalAborted = true;
                  reject(signal.reason ?? new Error("aborted"));
                },
                { once: true },
              );
            }),
          40,
        ),
      /timed out|abort/i,
    );

    assert.equal(signalAborted, true);
    assert.equal(semaphore.getActiveCount(), 0);

    const followUp = await semaphore.run(async () => "recovered", 200);
    assert.equal(followUp, "recovered");
    assert.equal(semaphore.getActiveCount(), 0);
  });
});

describe("extractMediaUrlWithPlaywright", () => {
  it("closes launched browser without hanging when signal aborts during chromium.launch()", async () => {
    const semaphore = new PlaywrightSemaphore({
      maxConcurrency: 1,
      defaultTimeoutMs: 2_000,
    });
    const controller = new AbortController();
    let browserClosed = false;

    const fakeBrowser: PlaywrightBrowserLike = {
      newContext: async () => {
        throw new Error("newContext should not be called after pre-launch abort");
      },
      close: async () => {
        browserClosed = true;
      },
    };

    await assert.rejects(
      () =>
        extractMediaUrlWithPlaywright(
          "https://embed.example.test/match",
          { timeoutMs: 1_000, signal: controller.signal },
          {
            semaphore,
            launchBrowser: async () => {
              await delay(15);
              controller.abort(new Error("aborted during launch"));
              return fakeBrowser;
            },
          },
        ),
      /aborted during launch/i,
    );

    assert.equal(browserClosed, true);
    assert.equal(semaphore.getActiveCount(), 0);
  });

  it("closes context and browser when signal aborts during browser.newContext()", async () => {
    const semaphore = new PlaywrightSemaphore({
      maxConcurrency: 1,
      defaultTimeoutMs: 2_000,
    });
    const controller = new AbortController();
    let browserClosed = false;
    let contextClosed = false;

    const fakeContext: PlaywrightContextLike = {
      newPage: async () => {
        throw new Error("newPage should not be called after abort");
      },
      close: async () => {
        contextClosed = true;
      },
    };

    const fakeBrowser: PlaywrightBrowserLike = {
      newContext: async () => {
        await delay(15);
        controller.abort(new Error("aborted during newContext"));
        return fakeContext;
      },
      close: async () => {
        browserClosed = true;
      },
    };

    await assert.rejects(
      () =>
        extractMediaUrlWithPlaywright(
          "https://embed.example.test/match-ctx",
          { timeoutMs: 1_000, signal: controller.signal },
          {
            semaphore,
            launchBrowser: async () => fakeBrowser,
          },
        ),
      /aborted during newContext/i,
    );

    assert.equal(contextClosed, true);
    assert.equal(browserClosed, true);
    assert.equal(semaphore.getActiveCount(), 0);
  });

  it("swallows TargetClosedError from route.abort()/continue(), unroutes before closing, and ignores non-2xx .m3u8 responses", async () => {
    const semaphore = new PlaywrightSemaphore({
      maxConcurrency: 1,
      defaultTimeoutMs: 2_000,
    });
    const lifecycleOrder: string[] = [];
    let routeHandler: ((route: PlaywrightRouteLike) => unknown) | null = null;
    let responseHandler: ((res: PlaywrightResponseLike) => void) | null = null;

    const fakePage: PlaywrightPageLike = {
      url: () => "https://embed.example.test/player",
      route: async (_pattern, handler) => {
        routeHandler = handler;
      },
      unrouteAll: async (opts) => {
        lifecycleOrder.push(`unrouteAll:${opts?.behavior ?? "default"}`);
      },
      on: (_event, listener) => {
        responseHandler = listener;
      },
      goto: async () => {
        // Trigger both blocked and allowed routes that reject with TargetClosedError
        routeHandler?.({
          request: () => ({
            url: () => "https://doubleclick.net/ad.js",
            resourceType: () => "script",
          }),
          abort: () => Promise.reject(new Error("TargetClosedError: page closed")),
          continue: () => Promise.resolve(),
        });
        routeHandler?.({
          request: () => ({
            url: () => "https://embed.example.test/app.js",
            resourceType: () => "script",
          }),
          abort: () => Promise.resolve(),
          continue: () => Promise.reject(new Error("TargetClosedError: page closed")),
        });

        // Emit a 403 .m3u8 (must be ignored), then a 404 .m3u8 (must be ignored), then a 200 .m3u8
        responseHandler?.({
          url: () => "https://cdn.example.test/forbidden.m3u8",
          status: () => 403,
          headers: () => ({ "content-type": "application/vnd.apple.mpegurl" }),
          request: () => ({ headers: () => ({}) }),
        });
        responseHandler?.({
          url: () => "https://cdn.example.test/missing.m3u8",
          status: () => 404,
          headers: () => ({ "content-type": "application/vnd.apple.mpegurl" }),
          request: () => ({ headers: () => ({}) }),
        });
        responseHandler?.({
          url: () => "https://cdn.example.test/valid.m3u8",
          status: () => 200,
          headers: () => ({ "content-type": "application/vnd.apple.mpegurl" }),
          request: () => ({
            headers: () => ({
              referer: "https://embed.example.test/player",
              "user-agent": "MockBrowser/1.0",
            }),
          }),
        });
      },
    };

    const fakeContext: PlaywrightContextLike = {
      newPage: async () => fakePage,
      close: async () => {
        lifecycleOrder.push("context.close");
      },
    };

    const fakeBrowser: PlaywrightBrowserLike = {
      newContext: async () => fakeContext,
      close: async () => {
        lifecycleOrder.push("browser.close");
      },
    };

    const result = await extractMediaUrlWithPlaywright(
      "https://embed.example.test/player",
      { timeoutMs: 1_000 },
      {
        semaphore,
        launchBrowser: async () => fakeBrowser,
      },
    );

    assert.equal(result.streamUrl, "https://cdn.example.test/valid.m3u8");
    assert.equal(result.format, "hls");
    assert.equal(result.headers.referer, "https://embed.example.test/player");
    assert.deepEqual(lifecycleOrder, [
      "unrouteAll:ignoreErrors",
      "context.close",
      "browser.close",
    ]);
    assert.equal(semaphore.getActiveCount(), 0);
  });
});
