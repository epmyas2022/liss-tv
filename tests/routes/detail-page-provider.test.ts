import test from "node:test";
import assert from "node:assert";
import { getDetails } from "../../app/actions/movie.ts";
import { DriverRegistry } from "../../drivers/registry.ts";
import { upsert, remove } from "../../services/movie.store.ts";
import type { MovieDriver } from "../../types/movie.ts";

test("getDetails forwards explicit providerId to driver resolution", async () => {
  const originalPeliplayhd = DriverRegistry.getDriver("peliplayhd");
  const originalDefault = DriverRegistry.getDriver("poseidonhd");
  let requestedLink: string | undefined;

  const mockPeliplayhd: MovieDriver = {
    id: "peliplayhd",
    name: "PeliPlayHD",
    async getAll() {
      return { movies: [], lastPageNumber: 1 };
    },
    async getDetail(link: string) {
      requestedLink = link;
      return {
        link,
        title: "The Batman",
        image: "https://image.tmdb.org/t/p/w500/batman.jpg",
        provider: "peliplayhd",
        type: "movie",
        updatedAt: new Date().toISOString(),
      };
    },
    async getUrl() {
      return {};
    },
  };

  const mockDefault: MovieDriver = {
    id: "poseidonhd",
    name: "PoseidonHD",
    async getAll() {
      return { movies: [], lastPageNumber: 1 };
    },
    async getDetail() {
      return undefined;
    },
    async getUrl() {
      return {};
    },
  };

  DriverRegistry.register(mockPeliplayhd);
  DriverRegistry.register(mockDefault);
  try {
    const detail = await getDetails("/pelicula/pph--the-batman", "peliplayhd");
    assert(detail !== undefined);
    assert.strictEqual(detail.provider, "peliplayhd");
    assert.strictEqual(requestedLink, "/pelicula/pph--the-batman");
  } finally {
    DriverRegistry.register(originalPeliplayhd);
    DriverRegistry.register(originalDefault);
  }
});

test("getDetails does not let another provider cache hijack active provider resolution", async () => {
  const testSlug = "serie/test-dexter-collision";
  const originalDefault = DriverRegistry.getDriver("poseidonhd");
  remove("sololatino", testSlug);
  remove("seriesmetro", testSlug);

  upsert("seriesmetro", testSlug, {
    title: "Dexter: Resurrección",
    image: "https://example.com/poster.jpg",
    backgroundImage: "https://example.com/backdrop.jpg",
    provider: "seriesmetro",
    type: "serie",
    episodes: [
      {
        season: "1",
        episodes: [
          {
            link: "test",
            title: "Ep 1",
            image: "https://example.com/ep1.jpg",
            numberEpisode: "1",
            caption: "Ep 1",
          },
        ],
      },
    ],
  });

  DriverRegistry.register({
    id: "poseidonhd",
    name: "PoseidonHD",
    async getAll() {
      return { movies: [], lastPageNumber: 1 };
    },
    async getDetail() {
      return undefined;
    },
    async getUrl() {
      return {};
    },
  });

  try {
    const detail = await getDetails(testSlug);
    assert(
      detail === undefined || detail.provider !== "seriesmetro",
      "Expected detail to not be hijacked by seriesmetro cache",
    );
  } finally {
    DriverRegistry.register(originalDefault);
    remove("seriesmetro", testSlug);
    remove("sololatino", testSlug);
  }
});
