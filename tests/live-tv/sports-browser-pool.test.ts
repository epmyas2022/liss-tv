import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PLAYWRIGHT_MAX_CONCURRENCY,
  DEFAULT_PLAYWRIGHT_TIMEOUT_MS,
  PlaywrightSemaphore,
  sharedPlaywrightSemaphore,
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
