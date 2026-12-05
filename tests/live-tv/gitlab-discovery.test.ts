import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GitLabRepoDiscovery } from "@/lib/live-tv/discovery/gitlab-repo.discovery";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("GitLabRepoDiscovery", () => {
  it("discovers .m3u and .m3u8 files from recently active GitLab projects", async () => {
    const nowMs = Date.parse("2026-12-05T12:00:00Z");
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/v4/projects?")) {
        return jsonResponse([
          {
            id: 101,
            path_with_namespace: "user/latino-iptv",
            default_branch: "main",
            last_activity_at: "2026-12-01T10:00:00Z",
          },
          {
            id: 202,
            path_with_namespace: "user/stale-iptv",
            default_branch: "master",
            last_activity_at: "2024-01-01T10:00:00Z",
          },
        ]);
      }
      if (url.includes("/projects/101/repository/tree")) {
        return jsonResponse([
          { type: "blob", path: "README.md" },
          { type: "blob", path: "lists/deportes.m3u" },
          { type: "blob", path: "canales hd.m3u8" },
          { type: "tree", path: "lists" },
        ]);
      }
      return new Response("Not Found", { status: 404 });
    };

    const discovery = new GitLabRepoDiscovery({ fetchFn });
    const warnings: string[] = [];
    const results = await discovery.discover({
      query: "iptv latino",
      days: 30,
      maxRepos: 5,
      maxFiles: 10,
      nowMs,
      onWarning: (w) => warnings.push(w),
    });

    assert.equal(warnings.length, 0);
    assert.equal(results.length, 2);
    assert.equal(
      results[0].rawUrl,
      "https://gitlab.com/user/latino-iptv/-/raw/main/lists/deportes.m3u",
    );
    assert.equal(
      results[1].rawUrl,
      "https://gitlab.com/user/latino-iptv/-/raw/main/canales%20hd.m3u8",
    );
    assert.equal(results[0].repo, "gitlab:user/latino-iptv");
    assert.equal(results[0].sourceKind, "gitlab-repo");
  });

  it("emits a warning and returns empty array when GitLab API responds with an error", async () => {
    const fetchFn: typeof fetch = async () =>
      new Response("Rate Limited", { status: 429 });

    const discovery = new GitLabRepoDiscovery({ fetchFn });
    const warnings: string[] = [];
    const results = await discovery.discover({
      query: "iptv latino",
      onWarning: (w) => warnings.push(w),
    });

    assert.deepEqual(results, []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /HTTP 429/);
  });
});
