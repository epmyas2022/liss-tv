import { test } from "node:test";
import assert from "node:assert/strict";
import { resetGenreCache } from "../../../strategies/lamovie/client.ts";
import { GetDetail } from "../../../strategies/lamovie/get-detail.operation.ts";

test("GetDetail fetches movie metadata, strips query/hash, resolves genre names, and stamps context.postId", async () => {
  resetGenreCache();
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    seenUrls.push(url);
    if (url.includes("/wp-json/wp/v2/genres")) {
      return new Response(JSON.stringify([{ id: 33, name: "Suspenso" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/single/movies?slug=la-caida-de-la-ballena-2026&postType=movies")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            _id: 104073,
            title: "La caída de la ballena (2026)",
            overview: "Sinopsis de prueba.",
            slug: "la-caida-de-la-ballena-2026",
            type: "movies",
            images: { poster: "/thumbs/w_hd.webp", backdrop: "/backdrops/w.webp" },
            rating: "6.7",
            runtime: "106.0",
            release_date: "2026-10-14",
            genres: [33],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: true, message: "404" }), { status: 200 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  const detail = await op.operation("/pelicula/la-caida-de-la-ballena-2026?provider=lamovie#top");

  assert.ok(detail);
  assert.equal(detail.title, "La caída de la ballena");
  assert.equal(detail.year, "2026");
  assert.equal(detail.duration, "106 min");
  assert.deepEqual(detail.tags, ["Suspenso"]);
  assert.equal(detail.movieUrl, undefined);
  assert.deepEqual(detail.context, {
    provider: "lamovie",
    postId: 104073,
    slug: "la-caida-de-la-ballena-2026",
    postType: "movies",
  });
  resetGenreCache();
});

test("GetDetail falls back tvshows -> animes, handles shows without season 1, paginates multi-page seasons, and separates showPostId vs episodePostId", async () => {
  resetGenreCache();
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.includes("/wp-json/wp/v2/genres")) {
      return new Response(JSON.stringify([{ id: 520, name: "Animación" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("/single/tvshows?")) {
      return new Response(JSON.stringify({ error: true, message: "404" }), { status: 200 });
    }
    if (url.includes("/single/animes?slug=dragon-ball-super-2026&postType=animes")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            _id: 101426,
            title: "Dragon Ball Super (2026)",
            overview: "Saga anime.",
            slug: "dragon-ball-super-2026",
            type: "animes",
            images: { poster: "/thumbs/dbs.webp", backdrop: "/backdrops/dbs.webp" },
            rating: "8.2",
            genres: [520],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/single/episodes/list?_id=101426&season=1&page=1")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            seasons: ["3", "2"],
            posts: [],
            pagination: { current_page: 1, last_page: 1 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/single/episodes/list?_id=101426&season=2&page=1")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            seasons: ["3", "2"],
            posts: [
              {
                _id: 201,
                title: "Ep 1",
                slug: "ep-1",
                season_number: 2,
                episode_number: 1,
                still_path: "/s2e1.jpg",
              },
            ],
            pagination: { current_page: 1, last_page: 2 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/single/episodes/list?_id=101426&season=2&page=2")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            seasons: ["3", "2"],
            posts: [
              {
                _id: 202,
                title: "Ep 2",
                slug: "ep-2",
                season_number: 2,
                episode_number: 2,
              },
            ],
            pagination: { current_page: 2, last_page: 2 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/single/episodes/list?_id=101426&season=3&page=1")) {
      return new Response(
        JSON.stringify({
          error: false,
          data: {
            seasons: ["3", "2"],
            posts: [
              {
                _id: 301,
                title: "Ep 1 S3",
                slug: "ep-1-s3",
                season_number: 3,
                episode_number: 1,
              },
            ],
            pagination: { current_page: 1, last_page: 1 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: true, message: "404" }), { status: 200 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  const detail = await op.operation("/serie/dragon-ball-super-2026");

  assert.ok(detail);
  assert.equal(detail.type, "serie");
  assert.deepEqual(detail.context, {
    provider: "lamovie",
    showPostId: 101426,
    slug: "dragon-ball-super-2026",
    postType: "animes",
  });
  assert.equal("postId" in (detail.context ?? {}), false);
  assert.equal(detail.episodes?.length, 2);
  assert.equal(detail.episodes?.[0].season, "2");
  assert.equal(detail.episodes?.[0].episodes.length, 2);
  assert.equal(detail.episodes?.[0].episodes[0].context?.episodePostId, 201);
  assert.equal(detail.episodes?.[0].episodes[1].context?.episodePostId, 202);
  assert.equal(detail.episodes?.[1].season, "3");
  assert.equal(detail.episodes?.[1].episodes[0].context?.episodePostId, 301);
  resetGenreCache();
});

test("GetDetail returns undefined when all candidate postTypes return 404", async () => {
  resetGenreCache();
  const mockFetch = (async () =>
    new Response(JSON.stringify({ error: true, message: "404" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  const op = new GetDetail(mockFetch);
  assert.equal(await op.operation("/serie/non-existent"), undefined);
  resetGenreCache();
});

test("GetDetail propagates transient 503 upstream errors instead of swallowing them as 404/undefined", async () => {
  resetGenreCache();
  const mockFetch = (async (input: RequestInfo | URL) => {
    if (input.toString().includes("/wp-json/wp/v2/genres")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response("Service Unavailable", { status: 503 });
  }) as typeof fetch;

  const op = new GetDetail(mockFetch);
  await assert.rejects(
    () => op.operation("/pelicula/outage-movie"),
    (err: unknown) => err instanceof Error && err.message.includes("503"),
  );
  resetGenreCache();
});
