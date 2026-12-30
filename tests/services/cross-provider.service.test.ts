import test from "node:test";
import assert from "node:assert/strict";
import {
  AlternateEpisodeNotFoundError,
  cleanSearchTitle,
  findAlternateProviders,
  findEpisodeInSeasons,
  resolveAlternateStream,
  scoreTitleMatch,
} from "../../services/cross-provider.service.ts";
import type { MovieDriver, Movies, Season, StoredMovie, Url } from "../../types/movie.ts";

function createMockDriver(
  id: string,
  name: string,
  handlers: {
    getAll?: MovieDriver["getAll"];
    getDetail?: MovieDriver["getDetail"];
    getUrl?: MovieDriver["getUrl"];
  },
): MovieDriver {
  return {
    id,
    name,
    getAll: handlers.getAll ?? (async () => ({ movies: [], lastPageNumber: 1 })),
    getDetail:
      handlers.getDetail ??
      (async () => ({
        title: name,
        episodes: [],
      })),
    getUrl:
      handlers.getUrl ??
      (async () => ({
        url: `https://${id}.example/master.m3u8`,
      })),
  };
}

test("cleanSearchTitle strips year, season, and episode markers and scoreTitleMatch ranks relevance", () => {
  assert.equal(cleanSearchTitle("DC's Legends of Tomorrow (2016)"), "DC's Legends of Tomorrow");
  assert.equal(cleanSearchTitle("Breaking Bad Temporada 5"), "Breaking Bad");
  assert.equal(cleanSearchTitle("The Boys S04E02"), "The Boys");
  assert.equal(cleanSearchTitle("Loki 2x01"), "Loki");
  assert.equal(cleanSearchTitle("Breaking Bad - Piloto"), "Breaking Bad");
  assert.equal(cleanSearchTitle("DC's Legends of Tomorrow - Episodio 2"), "DC's Legends of Tomorrow");

  assert.equal(scoreTitleMatch("DC's Legends of Tomorrow", "DCs Legends of Tomorrow"), 1);
  assert.ok(scoreTitleMatch("Legends of Tomorrow", "DC's Legends of Tomorrow") >= 0.8);
  assert.equal(scoreTitleMatch("DC's Legends of Tomorrow", "El Padrino"), 0);
  assert.equal(scoreTitleMatch("It", "Titanic"), 0);
  assert.equal(scoreTitleMatch("Up", "Supernatural"), 0);
  assert.equal(scoreTitleMatch("Dexter", "Dexter: Resurrección"), 0);
  assert.equal(scoreTitleMatch("Dexter", "El Laboratorio de Dexter"), 0);
  assert.equal(scoreTitleMatch("Dexter", "Dexter: Sangre Nueva"), 0);
  assert.ok(scoreTitleMatch("Toy Story 2", "Toy Story 3") < 1);
});

test("findAlternateProviders queries enabled compatible providers in parallel, tolerates timeouts/errors, and filters noise", async () => {
  const drivers: Record<string, MovieDriver> = {
    megadede: createMockDriver("megadede", "Megadede", {
      getAll: async () => {
        throw new Error("Should not query excluded current provider");
      },
    }),
    "solo-latino": createMockDriver("solo-latino", "Solo Latino", {
      getAll: async () => {
        throw new Error("Should not query disabled provider");
      },
    }),
    serieslan: createMockDriver("serieslan", "SeriesLan", {
      getAll: async () => ({
        movies: [
          {
            link: "/serieslan/legends",
            title: "DC's Legends of Tomorrow",
            image: "https://img/sl.jpg",
            rating: "8.0",
            year: "2016",
            type: "serie",
            provider: "serieslan",
          },
        ],
        lastPageNumber: 1,
      }),
    }),
    pelismart: createMockDriver("pelismart", "Pelismart", {
      getAll: async (): Promise<Movies> => ({
        movies: [
          {
            link: "/serie/dcs-legends-of-tomorrow",
            title: "DC's Legends of Tomorrow",
            image: "https://img/pm.jpg",
            rating: "8.2",
            year: "2016",
            type: "serie",
            provider: "pelismart",
          },
        ],
        lastPageNumber: 1,
      }),
    }),
    pelis182: createMockDriver("pelis182", "Pelis182", {
      getAll: async () => ({
        movies: [
          {
            link: "/pelicula/otra-cosa",
            title: "Totally Unrelated Movie",
            image: "",
            rating: "",
            year: "2022",
            type: "movie",
            provider: "pelis182",
          },
        ],
        lastPageNumber: 1,
      }),
    }),
    seriesmetro: createMockDriver("seriesmetro", "SeriesMetro", {
      getAll: async () =>
        await new Promise((resolve) => setTimeout(() => resolve(undefined), 500)),
    }),
    gnula: createMockDriver("gnula", "Gnula HD", {
      getAll: async () => {
        throw new Error("Upstream 503");
      },
    }),
  };

  const deps = {
    getAvailableProviders: () =>
      Object.values(drivers).map((d) => ({ id: d.id, name: d.name })),
    resolveDriver: (id: string) => drivers[id],
  };

  const seriesResult = await findAlternateProviders(
    {
      title: "DC's Legends of Tomorrow (2016)",
      type: "serie",
      excludeProvider: "megadede",
      season: 5,
      episode: 2,
      perProviderTimeoutMs: 60,
    },
    deps,
  );

  assert.equal(seriesResult.query, "DC's Legends of Tomorrow");
  assert.deepEqual(
    seriesResult.alternatives.map((a) => a.provider).sort(),
    ["pelismart", "serieslan"],
  );

  const movieResult = await findAlternateProviders(
    {
      title: "DC's Legends of Tomorrow",
      type: "movie",
      excludeProvider: "megadede",
      perProviderTimeoutMs: 60,
    },
    deps,
  );
  // serieslan is series-only so it must be excluded for movies; pelismart item has type "serie"
  assert.ok(!movieResult.alternatives.some((a) => a.provider === "serieslan"));
});

test("findEpisodeInSeasons matches heterogeneous season/episode labels", () => {
  const seasons: Season[] = [
    {
      season: "Temporada 5",
      episodes: [
        {
          link: "/ep/5-1",
          title: "Ep 1",
          image: "",
          numberEpisode: "5x01",
          caption: "",
        },
        {
          link: "/ep/5-2",
          title: "Ep 2",
          image: "",
          numberEpisode: "5x02",
          caption: "",
          context: { episodeId: "e52" },
        },
      ],
    },
  ];

  const found = findEpisodeInSeasons(seasons, 5, 2);
  assert.equal(found?.link, "/ep/5-2");
  assert.deepEqual(found?.context, { episodeId: "e52" });
  assert.equal(findEpisodeInSeasons(seasons, 5, 9), null);
});

test("resolveAlternateStream resolves series episode via getDetail and throws AlternateEpisodeNotFoundError if missing", async () => {
  let seenLink: string | undefined;
  let seenContext: Record<string, unknown> | undefined;

  const mockDriver = createMockDriver("pelismart", "Pelismart", {
    getDetail: async (): Promise<Omit<StoredMovie, "link" | "updatedAt">> => ({
      title: "DC's Legends of Tomorrow",
      episodes: [
        {
          season: "5",
          episodes: [
            {
              link: "/serie/dcs-legends/5x02",
              title: "Episode 2",
              image: "",
              numberEpisode: "2",
              caption: "",
              context: { vidurl: "/vidurl/tt4532368-5x02/" },
            },
          ],
        },
      ],
    }),
    getUrl: async (path, options): Promise<Url> => {
      seenLink = path;
      seenContext = options?.detailContext;
      return { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Fmaster.m3u8" };
    },
  });

  const deps = {
    getAvailableProviders: () => [{ id: "pelismart", name: "Pelismart" }],
    resolveDriver: () => mockDriver,
  };

  const stream = await resolveAlternateStream(
    {
      provider: "pelismart",
      link: "/serie/dcs-legends",
      season: 5,
      episode: 2,
      detailContext: { slug: "dcs-legends" },
    },
    deps,
  );

  assert.equal(seenLink, "/serie/dcs-legends/5x02");
  assert.equal(seenContext?.vidurl, "/vidurl/tt4532368-5x02/");
  assert.equal(seenContext?.provider, "pelismart");
  assert.ok(stream.url?.includes("master.m3u8"));

  await assert.rejects(
    () =>
      resolveAlternateStream(
        {
          provider: "pelismart",
          link: "/serie/dcs-legends",
          season: 5,
          episode: 99,
        },
        deps,
      ),
    (err: unknown) => err instanceof AlternateEpisodeNotFoundError,
  );
});

test("scoreTitleMatch rejects sequel mismatches while preserving 4-digit years in titles", () => {
  assert.equal(
    scoreTitleMatch(
      "El diario de un chico en apuros",
      "El diario de un chico en apuros 2: Las reglas de Rodrick",
    ),
    0,
  );
  assert.equal(scoreTitleMatch("Toy Story 2", "Toy Story 3"), 0);
  assert.equal(scoreTitleMatch("Shrek", "Shrek II"), 0);
  assert.equal(scoreTitleMatch("Los 4 fantásticos", "Los 4 fantásticos 2"), 0);
  assert.equal(scoreTitleMatch("Rocky", "Rocky V"), 0);
  assert.ok(scoreTitleMatch("Batman v Superman", "Batman vs Superman") >= 0.6);
  assert.equal(scoreTitleMatch("Blade Runner 2049", "Blade Runner 2049"), 1);
  assert.ok(scoreTitleMatch("Blade Runner 2049", "Blade Runner 2049 Director Cut") >= 0.6);
});

test("resolveAlternateStream delegates custom:<id> providers to resolveCustomSource", async () => {
  let receivedSourceId = "";
  const stream = await resolveAlternateStream(
    {
      provider: "custom:src-1",
      link: "https://ok.ru/videoembed/4736989530741",
    },
    {
      resolveCustomSource: async (sourceId) => {
        receivedSourceId = sourceId;
        return {
          url: "/api/video/m3u8?url=https%3A%2F%2Fvd1.okcdn.ru%2Fvideo.m3u8&referer=https%3A%2F%2Fok.ru%2F",
          directSegments: false,
          referer: "https://ok.ru/",
        };
      },
    },
  );

  assert.equal(receivedSourceId, "src-1");
  assert.ok(stream.url?.includes("okcdn.ru"));
});
