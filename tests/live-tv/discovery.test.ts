import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GitHubCodeDiscovery } from "@/lib/live-tv/discovery/github-code.discovery";
import { GitHubRepoDiscovery } from "@/lib/live-tv/discovery/github-repo.discovery";
import {
  DiscoveryRegistry,
  createDefaultDiscoveryRegistry,
} from "@/lib/live-tv/discovery/registry";
import type {
  DiscoveredPlaylist,
  DiscoveryQueryOptions,
  PlaylistDiscoveryStrategy,
} from "@/lib/live-tv/discovery/types";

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
      discover: async (_options: DiscoveryQueryOptions): Promise<DiscoveredPlaylist[]> => {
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
});
