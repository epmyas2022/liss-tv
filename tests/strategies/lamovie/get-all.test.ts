import { test } from "node:test";
import assert from "node:assert/strict";
import { GetAll } from "../../../strategies/lamovie/get-all.operation.ts";

test("GetAll routes movies, tvshows, animes, novels, and search endpoints accurately", async () => {
  const seenUrls: string[] = [];
  const mockFetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(input.toString());
    return new Response(
      JSON.stringify({
        error: false,
        data: {
          posts: [
            {
              _id: 104073,
              title: "Whalefall (2026)",
              slug: "whalefall-2026",
              type: "movies",
              images: { poster: "/thumbs/w.webp" },
              rating: "6.7",
              release_date: "2026-10-14",
            },
          ],
          pagination: { current_page: 1, last_page: 10, total: 240 },
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const op = new GetAll(mockFetch);
  await op.operation(undefined, undefined, 2);
  await op.operation(undefined, "series", 1);
  await op.operation(undefined, "animes", 3);
  await op.operation(undefined, "novelas", 1);
  await op.operation("batman", "series", 2);

  assert.deepEqual(seenUrls, [
    "https://lamovie.org/wp-api/v1/listing/movies?postType=movies&page=2&postsPerPage=24",
    "https://lamovie.org/wp-api/v1/listing/tvshows?postType=tvshows&page=1&postsPerPage=24",
    "https://lamovie.org/wp-api/v1/listing/animes?postType=animes&page=3&postsPerPage=24",
    "https://lamovie.org/wp-api/v1/listing/novels?postType=novels&page=1&postsPerPage=24",
    "https://lamovie.org/wp-api/v1/search?q=batman&postType=any&page=2&postsPerPage=24",
  ]);
});

test("GetAll maps empty search envelope to empty Movies (not undefined) and filters non-catalog items", async () => {
  const emptyOp = new GetAll(
    (async () =>
      new Response(JSON.stringify({ error: true, message: "empty" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  );
  const emptyRes = await emptyOp.operation("zzzzz", undefined, 1);
  assert.deepEqual(emptyRes, { movies: [], lastPageNumber: 1, hasMore: false });

  const mixedOp = new GetAll(
    (async () =>
      new Response(
        JSON.stringify({
          error: false,
          data: {
            posts: [
              { _id: 1, title: "Batman (2022)", slug: "batman-2022", type: "movies" },
              { _id: 1, title: "Batman (2022)", slug: "batman-2022", type: "movies" },
              { _id: 2, title: "Batman 1x01", slug: "batman-1x01", type: "episodes" },
              { _id: 3, title: "Batman TAS (1992)", slug: "batman-tas-1992", type: "tvshows" },
            ],
            pagination: { current_page: 1, last_page: 2 },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
  );

  const mixedRes = await mixedOp.operation("batman", undefined, 1);
  assert.equal(mixedRes?.movies.length, 2);
  assert.equal(mixedRes?.movies[0].link, "/pelicula/batman-2022");
  assert.equal(mixedRes?.movies[1].link, "/serie/batman-tas-1992");
  assert.equal(mixedRes?.lastPageNumber, 2);
  assert.equal(mixedRes?.hasMore, true);

  const failOp = new GetAll((async () => new Response("Error", { status: 503 })) as typeof fetch);
  assert.equal(await failOp.operation(undefined, undefined, 1), undefined);
});
