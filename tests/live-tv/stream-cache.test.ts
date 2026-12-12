import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LiveStreamCache,
  buildStreamCacheKey,
  type CachedStreamEntry,
} from "@/lib/live-tv/stream-cache";

function makeEntry(bytes: number[], effectiveUrl = "https://cdn.example/seg.ts"): Omit<CachedStreamEntry, "expiresAt"> {
  return {
    body: new Uint8Array(bytes),
    contentType: "video/mp2t",
    status: 200,
    effectiveUrl,
  };
}

describe("LiveStreamCache", () => {
  it("coalesces concurrent requests for the same key into a single upstream fetch", async () => {
    const cache = new LiveStreamCache();
    let fetchCount = 0;

    const fetcher = async (): Promise<Omit<CachedStreamEntry, "expiresAt">> => {
      fetchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return makeEntry([10, 20, 30, 40]);
    };

    const key = buildStreamCacheKey("https://cdn.example/seg1.ts");
    const results = await Promise.all([
      cache.getOrFetch(key, "segment", fetcher),
      cache.getOrFetch(key, "segment", fetcher),
      cache.getOrFetch(key, "segment", fetcher),
      cache.getOrFetch(key, "segment", fetcher),
      cache.getOrFetch(key, "segment", fetcher),
    ]);

    assert.equal(fetchCount, 1);
    for (const res of results) {
      assert.ok(res !== null);
      assert.deepEqual([...res.body], [10, 20, 30, 40]);
    }
    assert.equal(cache.getStats().inFlight, 0);
    assert.equal(cache.getStats().entries, 1);
    assert.equal(cache.getStats().bytes, 4);
  });

  it("serves cached manifest within 2s TTL and refetches after expiry", async () => {
    let now = 1_000;
    const cache = new LiveStreamCache({
      manifestTtlMs: 2_000,
      nowFn: () => now,
    });

    let fetchCount = 0;
    const fetcher = async (): Promise<Omit<CachedStreamEntry, "expiresAt">> => {
      fetchCount += 1;
      return {
        body: new TextEncoder().encode(`#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:${fetchCount}\n`),
        contentType: "application/vnd.apple.mpegurl",
        status: 200,
        effectiveUrl: "https://cdn.example/live.m3u8",
      };
    };

    const key = buildStreamCacheKey("https://cdn.example/live.m3u8");
    const first = await cache.getOrFetch(key, "manifest", fetcher);
    assert.equal(fetchCount, 1);
    assert.ok(first !== null);

    now += 1_500;
    const second = await cache.getOrFetch(key, "manifest", fetcher);
    assert.equal(fetchCount, 1);
    assert.deepEqual(second?.body, first.body);

    now += 600; // total 2_100ms > 2_000ms TTL
    const third = await cache.getOrFetch(key, "manifest", fetcher);
    assert.equal(fetchCount, 2);
    assert.ok(third !== null);
    assert.ok(new TextDecoder().decode(third.body).includes("MEDIA-SEQUENCE:2"));
  });

  it("evicts least-recently-used entries when maxBytes is exceeded", async () => {
    const cache = new LiveStreamCache({ maxBytes: 100 });

    const payloadA = new Uint8Array(45).fill(1);
    const payloadB = new Uint8Array(45).fill(2);
    const payloadC = new Uint8Array(45).fill(3);

    await cache.getOrFetch("k-a", "segment", async () => ({
      body: payloadA,
      contentType: "video/mp2t",
      status: 200,
      effectiveUrl: "https://cdn.example/a.ts",
    }));
    await cache.getOrFetch("k-b", "segment", async () => ({
      body: payloadB,
      contentType: "video/mp2t",
      status: 200,
      effectiveUrl: "https://cdn.example/b.ts",
    }));

    assert.equal(cache.getStats().entries, 2);
    assert.equal(cache.getStats().bytes, 90);

    // Insert third 45-byte entry -> oldest (k-a) should be evicted
    await cache.getOrFetch("k-c", "segment", async () => ({
      body: payloadC,
      contentType: "video/mp2t",
      status: 200,
      effectiveUrl: "https://cdn.example/c.ts",
    }));

    assert.ok(cache.getStats().bytes <= 100);
    assert.equal(cache.getStats().entries, 2);
    assert.equal(cache.getStats().bytes, 90);

    // Verify k-a was evicted by checking that fetcher is called again for k-a
    let refetchedA = false;
    await cache.getOrFetch("k-a", "segment", async () => {
      refetchedA = true;
      return {
        body: payloadA,
        contentType: "video/mp2t",
        status: 200,
        effectiveUrl: "https://cdn.example/a.ts",
      };
    });
    assert.equal(refetchedA, true);
  });

  it("evicts in-flight entry immediately when fetcher rejects so next caller retries", async () => {
    const cache = new LiveStreamCache();
    let attempts = 0;

    const failingFetcher = async (): Promise<Omit<CachedStreamEntry, "expiresAt">> => {
      attempts += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      throw new Error("upstream reset");
    };

    const settled = await Promise.allSettled([
      cache.getOrFetch("k-fail", "segment", failingFetcher),
      cache.getOrFetch("k-fail", "segment", failingFetcher),
    ]);

    assert.equal(attempts, 1);
    assert.equal(settled[0].status, "rejected");
    assert.equal(settled[1].status, "rejected");
    assert.equal(cache.getStats().inFlight, 0);

    const recovered = await cache.getOrFetch("k-fail", "segment", async () => {
      attempts += 1;
      return makeEntry([9, 8, 7]);
    });

    assert.equal(attempts, 2);
    assert.ok(recovered !== null);
    assert.deepEqual([...recovered.body], [9, 8, 7]);
  });

  it("does not cache null or oversized entries exceeding maxBytes", async () => {
    const cache = new LiveStreamCache({ maxBytes: 50 });

    const nullRes = await cache.getOrFetch("k-null", "segment", async () => null);
    assert.equal(nullRes, null);
    assert.equal(cache.getStats().entries, 0);
    assert.equal(cache.getStats().bytes, 0);

    const oversizedBody = new Uint8Array(64).fill(5);
    const oversizedRes = await cache.getOrFetch("k-big", "segment", async () => ({
      body: oversizedBody,
      contentType: "video/mp2t",
      status: 200,
      effectiveUrl: "https://cdn.example/big.ts",
    }));

    assert.ok(oversizedRes !== null);
    assert.equal(oversizedRes.body.byteLength, 64);
    assert.equal(cache.getStats().entries, 0);
    assert.equal(cache.getStats().bytes, 0);
  });
});
