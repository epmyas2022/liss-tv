import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { GitHubCodeDiscovery } from "@/lib/live-tv/discovery/github-code.discovery";
import { resolveGitHubToken } from "@/lib/live-tv/discovery/github-helpers";
import { GitHubRepoDiscovery } from "@/lib/live-tv/discovery/github-repo.discovery";
import {
  DiscoveryRegistry,
  createDefaultDiscoveryRegistry,
} from "@/lib/live-tv/discovery/registry";
import type {
  DiscoveredPlaylist,
  PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";
import {
  discoverAndCleanM3u,
  parseDiscoverArgs,
} from "@/scripts/discover-m3u";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

describe("GitHubRepoDiscovery", () => {
  it("queries recently pushed IPTV repos, encodes path segments cleanly, and respects caps", async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes("/search/repositories")) {
        return jsonResponse({
          items: [
            {
              full_name: "alice/iptv-latino",
              default_branch: "main",
              pushed_at: "2026-12-03T12:00:00Z",
            },
            {
              full_name: "bob/tv-backup",
              default_branch: "master",
              pushed_at: "2026-12-02T08:00:00Z",
            },
          ],
        });
      }

      if (url.includes("/repos/alice/iptv-latino/git/trees/main")) {
        return jsonResponse({
          tree: [
            { path: "README.md", type: "blob", size: 500 },
            { path: "lists/España TV/canales 2026.m3u", type: "blob", size: 12_000 },
            { path: "lists/huge-dump.m3u", type: "blob", size: 9_000_000 },
            { path: "backup/live.m3u8", type: "blob", size: 4_000 },
          ],
        });
      }

      if (url.includes("/repos/bob/tv-backup/git/trees/master")) {
        return jsonResponse({
          tree: [{ path: "latino.m3u", type: "blob", size: 2_000 }],
        });
      }

      return jsonResponse({ message: "Not Found" }, 404);
    };

    const strategy = new GitHubRepoDiscovery({ fetchFn: mockFetch });
    assert.equal(strategy.isEnabled({}), true);

    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0); // 2026-12-04
    const results = await strategy.discover({
      query: "latino",
      days: 7,
      maxRepos: 2,
      maxFiles: 2,
      nowMs,
    });

    assert.equal(results.length, 2);
    assert.ok(requestedUrls[0].includes("/search/repositories?"));
    assert.ok(requestedUrls[0].includes("sort=updated"));
    assert.ok(decodeURIComponent(requestedUrls[0]).includes("pushed:>2026-11-27"));
    assert.equal(
      results[0].rawUrl,
      "https://raw.githubusercontent.com/alice/iptv-latino/main/lists/Espa%C3%B1a%20TV/canales%202026.m3u",
    );
    assert.equal(results[0].repo, "alice/iptv-latino");
    assert.equal(results[0].sourceKind, "github-repo");
    assert.equal(results[0].pushedAt, "2026-12-03T12:00:00Z");
    assert.equal(
      results[1].rawUrl,
      "https://raw.githubusercontent.com/alice/iptv-latino/main/backup/live.m3u8",
    );
    // Stopped before querying bob's tree because maxFiles=2 was already reached
    assert.equal(
      requestedUrls.some((u) => u.includes("bob/tv-backup")),
      false,
    );
  });

  it("keeps partial results and reports a warning when rate-limited mid-tree scan", async () => {
    const warnings: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/search/repositories")) {
        return jsonResponse({
          items: [
            { full_name: "alice/iptv", default_branch: "main", pushed_at: "2026-12-03T00:00:00Z" },
            { full_name: "bob/iptv", default_branch: "main", pushed_at: "2026-12-02T00:00:00Z" },
          ],
        });
      }
      if (url.includes("/repos/alice/iptv/git/trees/main")) {
        return jsonResponse({
          tree: [{ path: "live.m3u", type: "blob", size: 1000 }],
        });
      }
      return jsonResponse(
        { message: "API rate limit exceeded" },
        403,
        { "x-ratelimit-remaining": "0" },
      );
    };

    const strategy = new GitHubRepoDiscovery({ fetchFn: mockFetch });
    const results = await strategy.discover({
      maxRepos: 2,
      maxFiles: 5,
      onWarning: (warning) => warnings.push(warning),
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].repo, "alice/iptv");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /rate limit/i);
  });

  it("handles body-only secondary 403 rate limits and malformed tree JSON without losing partial results", async () => {
    const warnings: string[] = [];
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      requestedUrls.push(url);
      if (url.includes("/search/repositories")) {
        return jsonResponse({
          items: [
            { full_name: "alice/ok", default_branch: "main" },
            { full_name: "bob/corrupt", default_branch: "main" },
            { full_name: "carol/secondary-rl", default_branch: "main" },
            { full_name: "dave/never-called", default_branch: "main" },
          ],
        });
      }
      if (url.includes("/repos/alice/ok/git/trees/main")) {
        return jsonResponse({ tree: [{ path: "live.m3u", type: "blob", size: 500 }] });
      }
      if (url.includes("/repos/bob/corrupt/git/trees/main")) {
        return new Response("{invalid json", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/repos/carol/secondary-rl/git/trees/main")) {
        return jsonResponse(
          { message: "You have exceeded a secondary rate limit. Please wait." },
          403,
          { "x-ratelimit-remaining": "50" },
        );
      }
      return jsonResponse({ tree: [] });
    };

    const strategy = new GitHubRepoDiscovery({ fetchFn: mockFetch });
    const results = await strategy.discover({
      maxRepos: 4,
      maxFiles: 5,
      onWarning: (warning) => warnings.push(warning),
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].repo, "alice/ok");
    assert.ok(warnings.some((w) => /bob\/corrupt/i.test(w)));
    assert.ok(warnings.some((w) => /rate limit/i.test(w)));
    assert.equal(
      requestedUrls.some((u) => u.includes("dave/never-called")),
      false,
    );
  });

  it("avoids over-restrictive 'iptv m3u' AND-conjunction and prioritizes query-matching paths in repo trees", async () => {
    const searchQueries: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/search/repositories")) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get("q") ?? "";
        searchQueries.push(q);
        if (q.includes("m3u")) {
          return jsonResponse({
            items: [{ full_name: "bob/latino-m3u", default_branch: "main" }],
          });
        }
        return jsonResponse({
          items: [{ full_name: "alice/iptv-world", default_branch: "main" }],
        });
      }
      if (url.includes("/repos/alice/iptv-world/git/trees/main")) {
        return jsonResponse({
          tree: [
            { path: "countries/afghanistan.m3u", type: "blob", size: 1000 },
            { path: "countries/albania.m3u", type: "blob", size: 1000 },
            { path: "lists/latino-hd.m3u", type: "blob", size: 1000 },
          ],
        });
      }
      if (url.includes("/repos/bob/latino-m3u/git/trees/main")) {
        return jsonResponse({
          tree: [{ path: "canales.m3u", type: "blob", size: 1000 }],
        });
      }
      return jsonResponse({ tree: [] });
    };

    const strategy = new GitHubRepoDiscovery({ fetchFn: mockFetch });
    const results = await strategy.discover({
      query: "latino",
      maxRepos: 5,
      maxFiles: 2,
    });

    assert.equal(
      searchQueries.some((q) => /\biptv\b/i.test(q) && /\bm3u\b/i.test(q)),
      false,
      `Expected separate iptv/m3u queries, got: ${JSON.stringify(searchQueries)}`,
    );
    assert.equal(results.length, 2);
    assert.equal(results[0].path, "lists/latino-hd.m3u");
    assert.equal(results[1].repo, "bob/latino-m3u");
  });
});

describe("GitHubCodeDiscovery", () => {
  it("stays disabled when no GitHub token is configured", async () => {
    const originalToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    try {
      const strategy = new GitHubCodeDiscovery();
      assert.equal(strategy.isEnabled({}), false);
      const results = await strategy.discover({});
      assert.deepEqual(results, []);
    } finally {
      if (originalToken !== undefined) process.env.GITHUB_TOKEN = originalToken;
    }
  });

  it("queries /search/code with Bearer token and derives raw URLs when token is provided", async () => {
    let receivedAuth = "";
    let receivedUrl = "";
    const mockFetch: typeof fetch = async (input, init) => {
      receivedUrl = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      receivedAuth = headers.get("authorization") ?? "";

      return jsonResponse({
        items: [
          {
            path: "channels/espn deportes.m3u",
            html_url:
              "https://github.com/carol/streams/blob/abc123def/channels/espn%20deportes.m3u",
            repository: {
              full_name: "carol/streams",
              default_branch: "main",
            },
          },
        ],
      });
    };

    const strategy = new GitHubCodeDiscovery({ fetchFn: mockFetch });
    assert.equal(strategy.isEnabled({ token: "ghp_test_token" }), true);

    const results = await strategy.discover({
      query: "espn",
      token: "ghp_test_token",
      maxFiles: 10,
    });

    assert.equal(receivedAuth, "Bearer ghp_test_token");
    assert.ok(receivedUrl.includes("/search/code?"));
    assert.ok(decodeURIComponent(receivedUrl).includes("#EXTM3U"));
    assert.equal(results.length, 1);
    assert.equal(
      results[0].rawUrl,
      "https://raw.githubusercontent.com/carol/streams/abc123def/channels/espn%20deportes.m3u",
    );
    assert.equal(results[0].sourceKind, "github-code");
  });

  it("loads GITHUB_TOKEN from .env.local / .env when not set in process.env and allows per_page up to 100", async () => {
    const dir = await mkdtemp(join(tmpdir(), "liss-env-"));
    const originalToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;

    try {
      await writeFile(join(dir, ".env"), 'GITHUB_TOKEN="ghp_from_dotenv"\n', "utf8");
      assert.equal(resolveGitHubToken(undefined, dir), "ghp_from_dotenv");

      await writeFile(join(dir, ".env.local"), "GITHUB_TOKEN=ghp_from_local\n", "utf8");
      assert.equal(resolveGitHubToken(undefined, dir), "ghp_from_local");
      assert.equal(resolveGitHubToken("ghp_explicit", dir), "ghp_explicit");

      let codeUrl = "";
      const codeStrategy = new GitHubCodeDiscovery({
        fetchFn: async (input) => {
          codeUrl = typeof input === "string" ? input : input.toString();
          return jsonResponse({ items: [] });
        },
      });
      await codeStrategy.discover({ query: "latino", token: "ghp_test", maxFiles: 50 });
      assert.ok(codeUrl.includes("per_page=50"));
      assert.equal(decodeURIComponent(codeUrl).includes("extension:m3u"), false);
    } finally {
      if (originalToken !== undefined) process.env.GITHUB_TOKEN = originalToken;
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("DiscoveryRegistry", () => {
  it("deduplicates rawUrl across strategies and captures strategy errors in warnings", async () => {
    const sharedUrl = "https://raw.githubusercontent.com/alice/iptv/main/all.m3u";
    const s1: PlaylistDiscoveryStrategy = {
      kind: "github-repo",
      isEnabled: () => true,
      discover: async (): Promise<DiscoveredPlaylist[]> => [
        { rawUrl: sharedUrl, repo: "alice/iptv", path: "all.m3u", sourceKind: "github-repo" },
      ],
    };
    const s2: PlaylistDiscoveryStrategy = {
      kind: "github-code",
      isEnabled: () => true,
      discover: async (): Promise<DiscoveredPlaylist[]> => [
        { rawUrl: sharedUrl, repo: "alice/iptv", path: "all.m3u", sourceKind: "github-code" },
        {
          rawUrl: "https://raw.githubusercontent.com/bob/iptv/main/tv.m3u",
          repo: "bob/iptv",
          path: "tv.m3u",
          sourceKind: "github-code",
        },
      ],
    };
    const failing: PlaylistDiscoveryStrategy = {
      kind: "rate-limited",
      isEnabled: () => true,
      discover: async (): Promise<DiscoveredPlaylist[]> => {
        throw new Error("GitHub API rate limit exceeded (HTTP 403)");
      },
    };

    const registry = new DiscoveryRegistry([s1, s2, failing]);
    const result = await registry.discover({ maxFiles: 10 });

    assert.equal(result.playlists.length, 2);
    assert.equal(result.playlists[0].rawUrl, sharedUrl);
    assert.equal(result.playlists[1].repo, "bob/iptv");
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0], /rate-limited.*403/i);
  });

  it("createDefaultDiscoveryRegistry wires repo and code strategies", () => {
    const registry = createDefaultDiscoveryRegistry();
    assert.ok(registry instanceof DiscoveryRegistry);
  });

  it("interleaves playlists across strategies so repo search does not starve code search and forwards onWarning", async () => {
    const forwardedWarnings: string[] = [];
    const repoStrategy: PlaylistDiscoveryStrategy = {
      kind: "github-repo",
      isEnabled: () => true,
      discover: async (opts): Promise<DiscoveredPlaylist[]> => {
        opts.onWarning?.("repo note");
        return [
          { rawUrl: "https://raw.githubusercontent.com/a/r/main/1.m3u", repo: "a/r", path: "1.m3u", sourceKind: "github-repo" },
          { rawUrl: "https://raw.githubusercontent.com/a/r/main/2.m3u", repo: "a/r", path: "2.m3u", sourceKind: "github-repo" },
        ];
      },
    };
    const codeStrategy: PlaylistDiscoveryStrategy = {
      kind: "github-code",
      isEnabled: () => true,
      discover: async (): Promise<DiscoveredPlaylist[]> => [
        { rawUrl: "https://raw.githubusercontent.com/b/c/main/3.m3u", repo: "b/c", path: "3.m3u", sourceKind: "github-code" },
      ],
    };

    const registry = new DiscoveryRegistry([repoStrategy, codeStrategy]);
    const result = await registry.discover({
      maxFiles: 2,
      onWarning: (warning) => forwardedWarnings.push(warning),
    });

    assert.equal(result.playlists.length, 2);
    assert.equal(result.playlists[0].sourceKind, "github-repo");
    assert.equal(result.playlists[1].sourceKind, "github-code");
    assert.equal(forwardedWarnings.length, 1);
    assert.match(forwardedWarnings[0], /\[github-repo\] repo note/);
  });
});

describe("parseDiscoverArgs", () => {
  it("parses all CLI flags and short aliases", () => {
    const opts = parseDiscoverArgs([
      "-q",
      "deportes",
      "-d",
      "7",
      "-f",
      "espn|fox",
      "-o",
      "data/out.m3u",
      "--max-repos",
      "5",
      "--max-files",
      "12",
      "--max-channels",
      "150",
      "-c",
      "8",
      "-t",
      "4500",
      "--hls-only",
      "--no-verify-segment",
      "--skip-clean",
      "--token",
      "ghp_abc",
    ]);

    assert.equal(opts.query, "deportes");
    assert.equal(opts.days, 7);
    assert.equal(opts.filter, "espn|fox");
    assert.equal(opts.output, "data/out.m3u");
    assert.equal(opts.maxRepos, 5);
    assert.equal(opts.maxFiles, 12);
    assert.equal(opts.maxChannels, 150);
    assert.equal(opts.concurrency, 8);
    assert.equal(opts.timeoutMs, 4500);
    assert.equal(opts.hlsOnly, true);
    assert.equal(opts.verifySegment, false);
    assert.equal(opts.skipClean, true);
    assert.equal(opts.token, "ghp_abc");
    assert.equal(opts.help, false);
  });

  it("supports --help and rejects invalid --filter regex", () => {
    const helpOpts = parseDiscoverArgs(["--help"]);
    assert.equal(helpOpts.help, true);

    assert.throws(
      () => parseDiscoverArgs(["--filter", "[unclosed"]),
      /Invalid --filter regex/i,
    );
  });

  it("supports --flag=value and rejects missing values, non-positive integers, and unknown flags", () => {
    const inlineOpts = parseDiscoverArgs(["--query=latino", "--max-channels=25", "--days=5"]);
    assert.equal(inlineOpts.query, "latino");
    assert.equal(inlineOpts.maxChannels, 25);
    assert.equal(inlineOpts.days, 5);

    assert.throws(() => parseDiscoverArgs(["--output", "--skip-clean"]), /Missing value for --output/i);
    assert.throws(() => parseDiscoverArgs(["--token"]), /Missing value for --token/i);
    assert.throws(() => parseDiscoverArgs(["--max-channels", "0"]), /Invalid value for --max-channels/i);
    assert.throws(() => parseDiscoverArgs(["--days", "10abc"]), /Invalid value for --days/i);
    assert.throws(() => parseDiscoverArgs(["--max-channel", "10"]), /Unknown option: --max-channel/i);
  });
});

describe("discoverAndCleanM3u", () => {
  it("downloads discovered playlists, skips oversized/broken files, deduplicates, filters, probes, and writes nested output", async () => {
    const server = createServer((req, res) => {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      if (req.url === "/list-a.m3u") {
        res.writeHead(200, { "content-type": "audio/x-mpegurl" });
        res.end(
          [
            "#EXTM3U",
            '#EXTINF:-1 group-title="Deportes",ESPN Live',
            `${base}/alive.m3u8`,
            '#EXTINF:-1 group-title="Deportes",ESPN Dead',
            `${base}/dead.m3u8`,
            '#EXTINF:-1 group-title="Noticias",Noticias 24',
            `${base}/alive.m3u8?other=1`,
          ].join("\n"),
        );
        return;
      }

      if (req.url === "/list-b.m3u") {
        res.writeHead(200, { "content-type": "audio/x-mpegurl" });
        res.end(
          [
            "#EXTM3U",
            '#EXTINF:-1 group-title="Deportes",ESPN Duplicate',
            `${base}/alive.m3u8`,
            '#EXTINF:-1 group-title="Deportes",Deportes Extra',
            `${base}/alive2.m3u8`,
          ].join("\n"),
        );
        return;
      }

      if (req.url === "/huge.m3u") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`#EXTM3U\n${"a".repeat(2048)}`);
        return;
      }

      if (req.url === "/broken.m3u") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("Internal Error");
        return;
      }

      if (req.url === "/alive.m3u8" || req.url === "/alive2.m3u8") {
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\n/seg.ts\n");
        return;
      }

      if (req.url === "/seg.ts") {
        const tsPacket = Buffer.alloc(188, 0);
        tsPacket[0] = 0x47;
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(tsPacket);
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    await new Promise<void>((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
    const tempDir = await mkdtemp(join(tmpdir(), "liss-discover-"));

    try {
      const { port } = server.address() as AddressInfo;
      const base = `http://127.0.0.1:${port}`;
      const outputPath = join(tempDir, "nested", "dir", "discovered.clean.m3u");

      const mockRegistry = new DiscoveryRegistry([
        {
          kind: "mock",
          isEnabled: () => true,
          discover: async (): Promise<DiscoveredPlaylist[]> => [
            { rawUrl: `${base}/list-a.m3u`, repo: "test/a", path: "list-a.m3u", sourceKind: "mock" },
            { rawUrl: `${base}/list-b.m3u`, repo: "test/b", path: "list-b.m3u", sourceKind: "mock" },
            { rawUrl: `${base}/huge.m3u`, repo: "test/c", path: "huge.m3u", sourceKind: "mock" },
            { rawUrl: `${base}/broken.m3u`, repo: "test/d", path: "broken.m3u", sourceKind: "mock" },
          ],
        },
      ]);

      const summary = await discoverAndCleanM3u(
        {
          ...parseDiscoverArgs(["--filter", "espn|deportes", "--max-channels", "10", "--output", outputPath]),
          timeoutMs: 3000,
          concurrency: 4,
        },
        { registry: mockRegistry, maxPlaylistBytes: 512 },
      );

      assert.equal(summary.playlistsDiscovered, 4);
      assert.equal(summary.playlistsLoaded, 2);
      assert.equal(summary.rawChannels, 4); // 5 entries across list-a+list-b minus 1 duplicate URL
      assert.equal(summary.filteredChannels, 3); // Noticias 24 excluded
      assert.equal(summary.probedChannels, 3);
      assert.equal(summary.alive, 2);
      assert.equal(summary.dead, 1);
      assert.ok(summary.warnings.length >= 2);

      const content = await readFile(outputPath, "utf8");
      assert.ok(content.startsWith("#EXTM3U"));
      assert.ok(content.includes("ESPN Live"));
      assert.ok(content.includes("Deportes Extra"));
      assert.ok(!content.includes("ESPN Dead"));
      assert.ok(!content.includes("Noticias 24"));

      // Verify --skip-clean writes deduplicated + filtered entries without probing
      const rawOutPath = join(tempDir, "raw", "out.m3u");
      const rawSummary = await discoverAndCleanM3u(
        parseDiscoverArgs(["--filter", "espn|deportes", "--skip-clean", "--output", rawOutPath]),
        { registry: mockRegistry, maxPlaylistBytes: 512 },
      );
      assert.equal(rawSummary.probedChannels, 0);
      assert.equal(rawSummary.alive, 3);
      const rawContent = await readFile(rawOutPath, "utf8");
      assert.ok(rawContent.includes("ESPN Dead"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
      await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    }
  });

  it("forwards deps.fetchFn to probeChannels so custom fetch isolates probing", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "liss-discover-fetch-"));
    const probedUrls: string[] = [];

    const stubFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      probedUrls.push(url);
      if (url === "https://stub.invalid/list.m3u") {
        return new Response(
          "#EXTM3U\n#EXTINF:-1 group-title=\"TV\",Stub Channel\nhttps://stub.invalid/live.m3u8\n",
          { status: 200, headers: { "content-type": "audio/x-mpegurl" } },
        );
      }
      if (url === "https://stub.invalid/live.m3u8") {
        return new Response("#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nhttps://stub.invalid/seg.ts\n", {
          status: 200,
          headers: { "content-type": "application/vnd.apple.mpegurl" },
        });
      }
      if (url === "https://stub.invalid/seg.ts") {
        const pkt = Buffer.alloc(188, 0);
        pkt[0] = 0x47;
        return new Response(pkt, { status: 200, headers: { "content-type": "video/mp2t" } });
      }
      return new Response("Not Found", { status: 404 });
    };

    try {
      const mockRegistry = new DiscoveryRegistry([
        {
          kind: "stub",
          isEnabled: () => true,
          discover: async () => [
            { rawUrl: "https://stub.invalid/list.m3u", repo: "stub/r", path: "list.m3u", sourceKind: "stub" },
          ],
        },
      ]);
      const outputPath = join(tempDir, "stub.m3u");
      const summary = await discoverAndCleanM3u(
        parseDiscoverArgs(["--output", outputPath]),
        { registry: mockRegistry, fetchFn: stubFetch },
      );

      assert.equal(summary.alive, 1);
      assert.ok(probedUrls.includes("https://stub.invalid/live.m3u8"));
      assert.ok(probedUrls.includes("https://stub.invalid/seg.ts"));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
