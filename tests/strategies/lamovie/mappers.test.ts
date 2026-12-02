import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isCatalogPostType,
  mapEpisodeToDomain,
  mapPostToMediaDetail,
  mapPostToMediaItem,
  resolveLaMovieImage,
} from "../../../strategies/lamovie/mappers.ts";
import type { LaMoviePost } from "../../../strategies/lamovie/types.ts";

test("resolveLaMovieImage resolves uploads paths, protocol-relative URLs, and TMDB paths", () => {
  assert.equal(
    resolveLaMovieImage("/thumbs/abc_hd.webp"),
    "https://lamovie.org/wp-content/uploads/thumbs/abc_hd.webp",
  );
  assert.equal(
    resolveLaMovieImage("/backdrops/abc.webp"),
    "https://lamovie.org/wp-content/uploads/backdrops/abc.webp",
  );
  assert.equal(
    resolveLaMovieImage("/Slm6IczgHJWpR4dIv33IRtNrq5.jpg"),
    "https://image.tmdb.org/t/p/w500/Slm6IczgHJWpR4dIv33IRtNrq5.jpg",
  );
  assert.equal(resolveLaMovieImage("//cdn.example/a.jpg"), "https://cdn.example/a.jpg");
  assert.equal(resolveLaMovieImage("https://cdn.example/a.jpg"), "https://cdn.example/a.jpg");
  assert.equal(resolveLaMovieImage(""), "");
});

test("mapPostToMediaItem separates movie postId from serialized showPostId and filters non-catalog post types", () => {
  assert.equal(isCatalogPostType("movies"), true);
  assert.equal(isCatalogPostType("novels"), true);
  assert.equal(isCatalogPostType("episodes"), false);

  const moviePost: LaMoviePost = {
    _id: 104073,
    title: "La caída de la ballena (2026)",
    slug: "la-caida-de-la-ballena-2026",
    type: "movies",
    images: { poster: "/thumbs/whalefall_hd.webp", backdrop: "/backdrops/whalefall.webp" },
    rating: "6.7",
    release_date: "2026-10-14",
  };
  const movieItem = mapPostToMediaItem(moviePost);
  assert.deepEqual(movieItem, {
    id: "la-caida-de-la-ballena-2026",
    link: "/pelicula/la-caida-de-la-ballena-2026",
    title: "La caída de la ballena",
    image: "https://lamovie.org/wp-content/uploads/thumbs/whalefall_hd.webp",
    year: "2026",
    rating: "6.7",
    type: "movie",
    provider: "lamovie",
    context: {
      provider: "lamovie",
      postId: 104073,
      slug: "la-caida-de-la-ballena-2026",
      postType: "movies",
    },
  });

  const showPost: LaMoviePost = {
    _id: 104438,
    title: "Friends (1994)",
    slug: "friends-1994",
    type: "tvshows",
    images: { poster: "/thumbs/friends_hd.webp" },
    rating: "8.4",
  };
  const showItem = mapPostToMediaItem(showPost);
  assert.equal(showItem?.link, "/serie/friends-1994");
  assert.equal(showItem?.type, "serie");
  assert.equal(showItem?.year, "1994");
  assert.deepEqual(showItem?.context, {
    provider: "lamovie",
    showPostId: 104438,
    slug: "friends-1994",
    postType: "tvshows",
  });
  assert.equal("postId" in (showItem?.context ?? {}), false);

  const episodePost: LaMoviePost = {
    _id: 999,
    title: "Friends 1x01",
    slug: "friends-1x01",
    type: "episodes",
  };
  assert.equal(mapPostToMediaItem(episodePost), undefined);
});

test("mapPostToMediaDetail maps tags capped at 4, runtime, overview, rejects brand title, and omits postId on shows", () => {
  const genres = new Map<number, string>([
    [1, "Acción"],
    [2, "Aventura"],
    [3, "Drama"],
    [4, "Suspenso"],
    [5, "Comedia"],
  ]);

  const detail = mapPostToMediaDetail(
    {
      _id: 104073,
      title: "La caída de la ballena (2026)",
      overview: "Sinopsis completa.",
      slug: "la-caida-de-la-ballena-2026",
      type: "movies",
      images: { poster: "/thumbs/p.webp", backdrop: "/backdrops/b.webp" },
      rating: "6.7",
      runtime: "106.0",
      release_date: "2026-10-14",
      genres: [1, 2, 3, 4, 5],
    },
    genres,
  );
  assert.ok(detail);
  assert.equal(detail.title, "La caída de la ballena");
  assert.equal(detail.duration, "106 min");
  assert.equal(detail.caption, "Sinopsis completa.");
  assert.deepEqual(detail.tags, ["Acción", "Aventura", "Drama", "Suspenso"]);
  assert.equal(detail.movieUrl, undefined);
  assert.deepEqual(detail.context, {
    provider: "lamovie",
    postId: 104073,
    slug: "la-caida-de-la-ballena-2026",
    postType: "movies",
  });

  assert.equal(
    mapPostToMediaDetail({ _id: 1, title: "LaMovie", slug: "bad", type: "movies" }, genres),
    undefined,
  );
});

test("mapEpisodeToDomain stamps episodePostId and showPostId with TMDB still image and fallback", () => {
  const ep = mapEpisodeToDomain(
    {
      _id: 104440,
      title: "Friends: Temporada 1 Episodio 1",
      slug: "friends-temporada-1-episodio-1",
      overview: "Rachel huye de su boda.",
      still_path: "/Slm6IczgHJWpR4dIv33IRtNrq5.jpg",
      season_number: 1,
      episode_number: 1,
    },
    {
      id: 104438,
      slug: "friends-1994",
      postType: "tvshows",
      poster: "https://lamovie.org/wp-content/uploads/thumbs/friends.webp",
    },
  );

  assert.deepEqual(ep, {
    numberEpisode: "1",
    title: "Friends: Temporada 1 Episodio 1",
    caption: "Rachel huye de su boda.",
    image: "https://image.tmdb.org/t/p/w500/Slm6IczgHJWpR4dIv33IRtNrq5.jpg",
    link: "/serie/friends-1994#s1-e1",
    context: {
      provider: "lamovie",
      episodePostId: 104440,
      showPostId: 104438,
      slug: "friends-1994",
      postType: "tvshows",
      season: 1,
      episode: 1,
    },
  });
});
