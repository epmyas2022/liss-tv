import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteM3uSource } from "@/lib/live-tv/sources/remote-m3u.source";
import { LocalM3uSource } from "@/lib/live-tv/sources/local-m3u.source";
import { PlaylistSourceRegistry } from "@/lib/live-tv/sources/registry";
import type { PlaylistSourceStrategy } from "@/lib/live-tv/sources/types";
import { LivePlaylistError } from "@/lib/live-tv/types";

describe("PlaylistSourceRegistry & Strategies", () => {
  it("caches remote M3U fetches within TTL and re-fetches after expiry", async () => {
    let calls = 0;
    let now = 1000;
    const fakeFetch: typeof fetch = async () => {
      calls += 1;
      return new Response("#EXTM3U\n", { status: 200 });
    };
    const remote = new RemoteM3uSource({
      fetchFn: fakeFetch,
      ttlMs: 5000,
      nowFn: () => now,
    });
    const entry = { id: "a", name: "A", source: "https://example.com/a.m3u" };

    await remote.load(entry);
    await remote.load(entry);
    assert.equal(calls, 1);

    now += 6000;
    await remote.load(entry);
    assert.equal(calls, 2);
  });

  it("loads local .m3u file from disk and throws LivePlaylistError when missing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "liss-live-"));
    try {
      const filePath = join(dir, "list.m3u");
      await writeFile(filePath, "#EXTM3U\n", "utf8");
      const local = new LocalM3uSource();
      const text = await local.load({ id: "l", name: "Local", source: filePath });
      assert.equal(text, "#EXTM3U\n");

      await assert.rejects(
        () => local.load({ id: "missing", name: "Missing", source: join(dir, "nope.m3u") }),
        (err: unknown) => err instanceof LivePlaylistError && err.code === "LOAD_ERROR",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("supports registering custom strategies without modifying existing ones (OCP)", async () => {
    const registry = new PlaylistSourceRegistry([new LocalM3uSource()]);
    const custom: PlaylistSourceStrategy = {
      kind: "memory",
      supports: (src) => src.startsWith("mem://"),
      load: async () => "#EXTM3U\n",
    };
    registry.register(custom);
    const out = await registry.load({ id: "m", name: "Mem", source: "mem://test" });
    assert.equal(out, "#EXTM3U\n");
  });
});
