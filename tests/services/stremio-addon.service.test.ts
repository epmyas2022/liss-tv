import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  StremioAddonError,
  fetchAndValidateAddonManifest,
  queryStremioAddonStreams,
  resolvePlayableStremioStream,
  toProxiedStremioUrl,
} from "@/services/stremio-addon.service";
import type { StremioAddonRecord } from "@/services/stremio-addon.store";

function makeAddon(id: string, name: string, baseUrl: string): StremioAddonRecord {
  return {
    id,
    name,
    description: "",
    manifestUrl: `${baseUrl}/manifest.json`,
    baseUrl,
    types: ["movie", "series"],
    enabled: true,
    source: "db",
    createdAt: 1,
  };
}

describe("stremio-addon.service", () => {
  it("validates standard Stremio manifests (string and object resources) and rejects non-stream manifests", async () => {
    const validFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: "org.latino.http",
          name: "Latino HTTP",
          description: "Streams HTTP en español latino",
          resources: [{ name: "stream", types: ["movie", "series"], idPrefixes: ["tt"] }],
          types: ["movie", "series"],
        }),
        { status: 200 },
      );

    const manifest = await fetchAndValidateAddonManifest(
      "https://latino.example.com/manifest.json",
      { fetchFn: validFetch },
    );
    assert.equal(manifest.id, "org.latino.http");
    assert.equal(manifest.name, "Latino HTTP");
    assert.equal(manifest.baseUrl, "https://latino.example.com");
    assert.deepEqual(manifest.types, ["movie", "series"]);

    const catalogOnlyFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          id: "org.catalog.only",
          name: "Catalog Only",
          resources: ["catalog", "meta"],
          types: ["movie"],
        }),
        { status: 200 },
      );

    await assert.rejects(
      () =>
        fetchAndValidateAddonManifest("https://cat.example.com/manifest.json", {
          fetchFn: catalogOnlyFetch,
        }),
      (err) => err instanceof StremioAddonError,
    );
  });

  it("queries /stream/series/tt...:S:E.json, filters P2P/deprecation noise, isolates failures, and prioritizes Latino + HD", async () => {
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith("https://broken.example.com")) {
        throw new Error("connection reset");
      }
      return new Response(
        JSON.stringify({
          streams: [
            {
              name: "[😿] Deprecated",
              title: "Addon is deprecated",
              externalUrl: "https://guide.example.com",
            },
            {
              name: "Torrentio P2P",
              title: "Dexter 1080p Latino",
              infoHash: "abcdef1234567890",
            },
            {
              name: "Nuvio 4K",
              title: "Dexter S08E08 2160p English",
              url: "https://cdn.example.com/en-4k.m3u8",
            },
            {
              name: "Nuvio 720p",
              title: "Dexter S08E08 720p Castellano",
              url: "https://cdn.example.com/es-720p.m3u8",
            },
            {
              name: "Nuvio 1080p",
              title: "Dexter S08E08 1080p Audio Latino",
              url: "https://cdn.example.com/lat-1080p.m3u8",
              behaviorHints: {
                proxyHeaders: {
                  request: { Referer: "https://player.example.com/" },
                },
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const results = await queryStremioAddonStreams(
      { type: "serie", imdbId: "tt0773262", season: 8, episode: 8 },
      {
        fetchFn: mockFetch,
        addons: [
          makeAddon("broken", "Broken", "https://broken.example.com"),
          makeAddon("nuvio", "Nuvio HTTP", "https://nuvio.example.com"),
        ],
      },
    );

    assert.ok(
      seenUrls.some((u) => u.includes("/stream/series/tt0773262%3A8%3A8.json") || u.includes("/stream/series/tt0773262:8:8.json")),
    );
    assert.equal(results.length, 3);
    assert.equal(results[0].url, "https://cdn.example.com/lat-1080p.m3u8");
    assert.equal(results[0].referer, "https://player.example.com/");
    assert.equal(results[1].url, "https://cdn.example.com/es-720p.m3u8");
    assert.equal(results[2].url, "https://cdn.example.com/en-4k.m3u8");
  });

  it("checks health and returns proxied HLS or direct MP4 Url skipping dead streams", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          streams: [
            {
              name: "Dead 1080p Latino",
              url: "https://dead.example.com/master.m3u8",
            },
            {
              name: "Alive 720p Latino MP4",
              url: "https://alive.example.com/video.mp4",
              behaviorHints: {
                proxyHeaders: { request: { Referer: "https://origin.example.com/" } },
              },
            },
          ],
        }),
        { status: 200 },
      );

    const url = await resolvePlayableStremioStream(
      { type: "movie", imdbId: "tt0113497" },
      {
        fetchFn: mockFetch,
        addons: [makeAddon("nuvio", "Nuvio", "https://nuvio.example.com")],
        healthChecker: async (streamUrl, referer) =>
          streamUrl.includes("alive.example.com")
            ? { status: "healthy", effectiveReferer: referer }
            : { status: "dead", reason: "404" },
      },
    );

    assert.ok(url?.url?.startsWith("/api/video?"));
    assert.ok(url?.url?.includes(encodeURIComponent("https://alive.example.com/video.mp4")));
    assert.equal(url?.referer, "https://origin.example.com/");

    const hlsUrl = toProxiedStremioUrl({
      url: "https://cdn.example.com/master.m3u8",
      mediaType: "hls",
      referer: "https://origin.example.com/",
      headers: { Referer: "https://origin.example.com/" },
    });
    assert.ok(hlsUrl.url?.startsWith("/api/video/m3u8?"));
  });

  it("blocks SSRF redirects on manifest and drops private stream.url from DB addons while preserving query params", async () => {
    const redirectFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });

    await assert.rejects(
      () =>
        fetchAndValidateAddonManifest("https://redir.example.com/manifest.json", {
          fetchFn: redirectFetch,
        }),
      (err) => err instanceof StremioAddonError,
    );

    const seenStreamUrls: string[] = [];
    const dbAddonWithQuery: StremioAddonRecord = {
      id: "org.query.addon",
      name: "Query Addon",
      description: "",
      manifestUrl: "https://query.example.com/manifest.json?lang=lat&key=abc",
      baseUrl: "https://query.example.com",
      types: ["movie"],
      enabled: true,
      source: "db",
      createdAt: 1,
    };

    const streamFetch: typeof fetch = async (input) => {
      seenStreamUrls.push(String(input));
      return new Response(
        JSON.stringify({
          streams: [
            { name: "SSRF Loopback", url: "http://127.0.0.1:8090/internal.m3u8" },
            { name: "SSRF Metadata", url: "http://169.254.169.254/latest/meta-data" },
            { name: "Public Latino 1080p", url: "https://cdn.public.example/movie.m3u8" },
          ],
        }),
        { status: 200 },
      );
    };

    const results = await queryStremioAddonStreams(
      { type: "movie", imdbId: "tt0113497" },
      { fetchFn: streamFetch, addons: [dbAddonWithQuery] },
    );

    assert.ok(seenStreamUrls[0].endsWith("/stream/movie/tt0113497.json?lang=lat&key=abc"));
    assert.equal(results.length, 1);
    assert.equal(results[0].url, "https://cdn.public.example/movie.m3u8");
  });
});
