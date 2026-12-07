import { test } from "node:test";
import assert from "node:assert/strict";
import { Pelis182Error } from "../../../strategies/pelis182/client.ts";
import { GetUrl } from "../../../strategies/pelis182/get-url.operation.ts";

function buildPaulinitoHtml(m3u8: string): string {
  return `<script>var config = { sources: [{"file":"${m3u8}","label":"HD"}] };</script>`;
}

const SERIES_DETAIL_HTML = `
<html>
  <section class="theater">
    <div class="server-row episode-row">
      <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/ep1/&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X1" data-pending="false">T1X1</button>
      <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/ep2/&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X2" data-pending="false">T1X2</button>
      <button type="button" class="server-button" data-iframe="&lt;iframe src=&quot;https://paulinito.com/player/ep3/&quot;&gt;&lt;/iframe&gt;" data-episode-label="T1X3" data-pending="false">T1X3</button>
    </div>
  </section>
</html>
`;

test("GetUrl.operation fast-path uses detailContext.playerUrls, deduplicates identical m3u8, and sets fallbackUrl", async () => {
  const visited: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);
    if (url === "https://paulinito.com/player/s1/") {
      return new Response(buildPaulinitoHtml("https://spark.9bg.net/m1/video.m3u8"), {
        status: 200,
      });
    }
    if (url === "https://paulinito.com/player/s2-dup/") {
      return new Response(buildPaulinitoHtml("https://spark.9bg.net/m1/video.m3u8"), {
        status: 200,
      });
    }
    if (url === "https://paulinito.com/player/s3/") {
      return new Response(buildPaulinitoHtml("https://spark.9bg.net/m2/video.m3u8"), {
        status: 200,
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const getUrl = new GetUrl({
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/pelicula/clayface", {
    detailContext: {
      playerUrl: "https://paulinito.com/player/s1/",
      playerUrls: [
        "https://paulinito.com/player/s1/",
        "https://paulinito.com/player/s2-dup/",
        "https://paulinito.com/player/s3/",
      ],
    },
  });

  assert.equal(visited.some((u) => u.includes("pelis182.net")), false);
  assert.equal(res.directSegments, false);
  assert.deepEqual(res.headers, { Referer: "https://paulinito.com/" });
  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fspark.9bg.net%2Fm1%2Fvideo.m3u8&referer=https%3A%2F%2Fpaulinito.com%2F",
  );
  assert.equal(
    res.fallbackUrl,
    "/api/video/m3u8?url=https%3A%2F%2Fspark.9bg.net%2Fm2%2Fvideo.m3u8&referer=https%3A%2F%2Fpaulinito.com%2F",
  );
});

test("GetUrl.operation ignores stale episode detailContext.playerUrl when requesting a different episode", async () => {
  const visited: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    visited.push(url);
    if (url === "https://pelis182.net/nocturno-temporada-1/") {
      return new Response(SERIES_DETAIL_HTML, { status: 200 });
    }
    if (url === "https://paulinito.com/player/ep3/") {
      return new Response(buildPaulinitoHtml("https://spark.9bg.net/ep3/video.m3u8"), {
        status: 200,
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  const getUrl = new GetUrl({
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/serie/nocturno-temporada-1#s1-e3", {
    detailContext: {
      playerUrl: "https://paulinito.com/player/ep1/",
      season: 1,
      episode: 1,
    },
  });

  assert.ok(visited.includes("https://pelis182.net/nocturno-temporada-1/"));
  assert.equal(visited.includes("https://paulinito.com/player/ep1/"), false);
  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fspark.9bg.net%2Fep3%2Fvideo.m3u8&referer=https%3A%2F%2Fpaulinito.com%2F",
  );
});

test("GetUrl.operation uses detailContext.playerUrl fast-path when episode coordinates match", async () => {
  const visited: string[] = [];
  const mockFetch = (async (input: string | URL | Request) => {
    visited.push(String(input));
    return new Response(buildPaulinitoHtml("https://spark.9bg.net/ep2/video.m3u8"), {
      status: 200,
    });
  }) as typeof fetch;

  const getUrl = new GetUrl({
    healthChecker: async () => true,
    fetchFn: mockFetch,
  });

  const res = await getUrl.operation("/serie/nocturno-temporada-1#s1-e2", {
    detailContext: {
      playerUrl: "https://paulinito.com/player/ep2/",
      season: 1,
      episode: 2,
    },
  });

  assert.deepEqual(visited, ["https://paulinito.com/player/ep2/"]);
  assert.equal(
    res.url,
    "/api/video/m3u8?url=https%3A%2F%2Fspark.9bg.net%2Fep2%2Fvideo.m3u8&referer=https%3A%2F%2Fpaulinito.com%2F",
  );
});

test("GetUrl.operation throws typed Pelis182Error when player URL is missing or zero streams are healthy", async () => {
  const missingPlayer = new GetUrl({
    fetchFn: (async () => new Response("<html>no iframe</html>", { status: 200 })) as typeof fetch,
  });
  await assert.rejects(
    () => missingPlayer.operation("/pelicula/empty"),
    (err: unknown) => {
      assert.ok(err instanceof Pelis182Error);
      assert.match(err.message, /Unable to locate player URL/i);
      return true;
    },
  );

  const unhealthy = new GetUrl({
    healthChecker: async () => false,
    fetchFn: (async () =>
      new Response(buildPaulinitoHtml("https://spark.9bg.net/dead/video.m3u8"), {
        status: 200,
      })) as typeof fetch,
  });
  await assert.rejects(
    () =>
      unhealthy.operation("/pelicula/clayface", {
        detailContext: { playerUrl: "https://paulinito.com/player/dead/" },
      }),
    (err: unknown) => {
      assert.ok(err instanceof Pelis182Error);
      assert.match(err.message, /Could not extract any playable HLS stream/i);
      return true;
    },
  );
});
