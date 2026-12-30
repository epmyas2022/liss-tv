import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { DriverRegistry } from "../../drivers/registry.ts";
import { remove, upsert } from "../../services/movie.store.ts";
import { clearPbAuthCache } from "../../services/v1-auth.service.ts";
import {
  getCatalogPayload,
  getDetailPayload,
  getProvidersPayload,
  getStreamPayload,
} from "../../services/v1-catalog.service.ts";
import { V1ApiError } from "../../utils/api-v1.ts";
import { GET as getProvidersRoute } from "../../app/api/v1/providers/route.ts";
import { GET as getCatalogRoute } from "../../app/api/v1/catalog/route.ts";
import { GET as getDetailRoute } from "../../app/api/v1/detail/route.ts";
import { POST as postStreamRoute } from "../../app/api/v1/stream/route.ts";
import { GET as getAlternativesRoute } from "../../app/api/v1/alternatives/route.ts";
import type { DriverQuery, GetUrlOptions, MovieDriver, Movies, StoredMovie, Url } from "../../types/movie.ts";

function buildAuthHeaders(token = "valid_pb_token", extra: Record<string, string> = {}): Record<string, string> {
  const cookieVal = encodeURIComponent(JSON.stringify({ token, model: { id: "user_1" } }));
  return {
    authorization: `Bearer ${token}`,
    cookie: `pb_auth=${cookieVal}`,
    ...extra,
  };
}

function withMockedPocketBase<T>(
  status: number,
  fn: () => Promise<T>,
): Promise<T> {
  clearPbAuthCache();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/collections/users/auth-refresh")) {
      return new Response(JSON.stringify({ token: "refreshed" }), { status });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  return fn().finally(() => {
    globalThis.fetch = originalFetch;
    clearPbAuthCache();
  });
}

function withMockedDrivers(
  overrides: Record<string, MovieDriver>,
  fn: () => Promise<void>,
): Promise<void> {
  const available = DriverRegistry.getAvailableProviders();
  const originals = new Map<string, MovieDriver>();
  for (const p of available) {
    originals.set(p.id, DriverRegistry.getDriver(p.id));
  }
  for (const mockDriver of Object.values(overrides)) {
    DriverRegistry.register(mockDriver);
  }
  return fn().finally(() => {
    for (const orig of originals.values()) {
      DriverRegistry.register(orig);
    }
  });
}

test("GET /api/v1/providers rejects unauthenticated requests with 401 JSON", async () => {
  await withMockedPocketBase(401, async () => {
    const reqMissing = new NextRequest("http://localhost:3000/api/v1/providers");
    const resMissing = await getProvidersRoute(reqMissing);
    assert.equal(resMissing.status, 401);
    const bodyMissing = await resMissing.json();
    assert.equal(bodyMissing.error.code, "UNAUTHORIZED");

    const reqInvalid = new NextRequest("http://localhost:3000/api/v1/providers", {
      headers: buildAuthHeaders("bad_token"),
    });
    const resInvalid = await getProvidersRoute(reqInvalid);
    assert.equal(resInvalid.status, 401);
    const bodyInvalid = await resInvalid.json();
    assert.equal(bodyInvalid.error.code, "UNAUTHORIZED");
  });
});

test("GET /api/v1/providers returns capability flags and resolves activeProvider from cookie", async () => {
  await withMockedPocketBase(200, async () => {
    const reqDefault = new NextRequest("http://localhost:3000/api/v1/providers", {
      headers: buildAuthHeaders("tok_1"),
    });
    const resDefault = await getProvidersRoute(reqDefault);
    assert.equal(resDefault.status, 200);
    const jsonDefault = await resDefault.json();
    assert.equal(jsonDefault.activeProvider, "poseidonhd");

    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "solo-latino"), false);
    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "cinecalidad"), false);
    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "seriesmetro"), false);

    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "pelisforte"), false);
    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "cuevana3"), false);
    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "serieslan"), false);
    assert.equal(jsonDefault.providers.some((p: { id: string }) => p.id === "cinehdplus"), false);
    const peliplayhd = jsonDefault.providers.find((p: { id: string }) => p.id === "peliplayhd");
    assert.deepEqual(peliplayhd, {
      id: "peliplayhd",
      name: "PeliPlayHD",
      enabled: true,
      disabledReason: null,
      supportsMovies: true,
      supportsSeries: true,
    });

    const reqCookiePeliplayhd = new NextRequest("http://localhost:3000/api/v1/providers", {
      headers: {
        authorization: "Bearer tok_1",
        cookie: "liss_provider=peliplayhd",
      },
    });
    const resCookiePeliplayhd = await getProvidersRoute(reqCookiePeliplayhd);
    const jsonCookiePeliplayhd = await resCookiePeliplayhd.json();
    assert.equal(jsonCookiePeliplayhd.activeProvider, "peliplayhd");

    // Removed/unregistered cookies fall back to poseidonhd
    const disabledPayload = getProvidersPayload("solo-latino");
    assert.equal(disabledPayload.activeProvider, "poseidonhd");
    const disabledCinecalidadPayload = getProvidersPayload("cinecalidad");
    assert.equal(disabledCinecalidadPayload.activeProvider, "poseidonhd");
    const removedSeriesmetroPayload = getProvidersPayload("seriesmetro");
    assert.equal(removedSeriesmetroPayload.activeProvider, "poseidonhd");
    const activeGnulaPayload = getProvidersPayload("gnula");
    assert.equal(activeGnulaPayload.activeProvider, "gnula");
    const removedPelisfortePayload = getProvidersPayload("pelisforte");
    assert.equal(removedPelisfortePayload.activeProvider, "poseidonhd");
    const removedCuevana3Payload = getProvidersPayload("cuevana3");
    assert.equal(removedCuevana3Payload.activeProvider, "poseidonhd");
    const removedSerieslanPayload = getProvidersPayload("serieslan");
    assert.equal(removedSerieslanPayload.activeProvider, "poseidonhd");
  });
});

test("GET /api/v1/catalog validates page, normalizes filters, prioritizes search, and returns items", async () => {
  let lastQuery: DriverQuery | undefined;
  let lastProviderUsed = "";

  const makeMockDriver = (id: string, name: string): MovieDriver => ({
    id,
    name,
    async getAll(query?: DriverQuery): Promise<Movies> {
      lastProviderUsed = id;
      lastQuery = query;
      return {
        movies: [
          {
            id: "origen-2010",
            link: "/pelicula/origen-2010",
            image: "https://img.example.com/poster.jpg",
            rating: "8.8",
            title: "Origen",
            year: "2010",
            type: "movie",
          },
        ],
        lastPageNumber: 4,
      };
    },
    async getDetail() {
      return undefined;
    },
    async getUrl() {
      return {};
    },
  });

  await withMockedPocketBase(200, async () => {
    await withMockedDrivers(
      {
        megadede: makeMockDriver("megadede", "Megadede"),
        serieslan: makeMockDriver("serieslan", "SeriesLan"),
        gnula: makeMockDriver("gnula", "Gnula HD"),
      },
      async () => {
        // Unauthorized check
        const unauthRes = await getCatalogRoute(
          new NextRequest("http://localhost:3000/api/v1/catalog"),
        );
        assert.equal(unauthRes.status, 401);

        // Invalid page checks
        for (const badPage of ["0", "-2", "abc", "1.5"]) {
          const badRes = await getCatalogRoute(
            new NextRequest(`http://localhost:3000/api/v1/catalog?page=${badPage}`, {
              headers: buildAuthHeaders("tok_cat"),
            }),
          );
          assert.equal(badRes.status, 400);
          const badBody = await badRes.json();
          assert.equal(badBody.error.code, "INVALID_REQUEST");
        }

        // Unknown provider check
        const unknownRes = await getCatalogRoute(
          new NextRequest("http://localhost:3000/api/v1/catalog?provider=no-existe", {
            headers: buildAuthHeaders("tok_cat"),
          }),
        );
        assert.equal(unknownRes.status, 404);
        const unknownBody = await unknownRes.json();
        assert.equal(unknownBody.error.code, "NOT_FOUND");

        // Normal catalog request -> computes hasMore and stamps provider
        const okRes = await getCatalogRoute(
          new NextRequest("http://localhost:3000/api/v1/catalog?provider=megadede&filter=peliculas&page=2", {
            headers: buildAuthHeaders("tok_cat"),
          }),
        );
        assert.equal(okRes.status, 200);
        const okBody = await okRes.json();
        assert.equal(okBody.provider, "megadede");
        assert.equal(okBody.lastPageNumber, 4);
        assert.equal(okBody.hasMore, true);
        assert.equal("movies" in okBody, false);
        assert.equal(okBody.items.length, 1);
        assert.equal(okBody.items[0].provider, "megadede");
        assert.equal(okBody.items[0].context, null);
        assert.deepEqual(lastQuery, { search: undefined, slug: "peliculas", pageNumber: 2 });

        // Normalizes filter=peliculas -> slug="movies" for serieslan
        await getCatalogRoute(
          new NextRequest("http://localhost:3000/api/v1/catalog?provider=serieslan&filter=peliculas", {
            headers: buildAuthHeaders("tok_cat"),
          }),
        );
        assert.equal(lastProviderUsed, "serieslan");
        assert.deepEqual(lastQuery, { search: undefined, slug: "movies", pageNumber: 1 });

        // Search overrides filter
        await getCatalogRoute(
          new NextRequest(
            "http://localhost:3000/api/v1/catalog?provider=serieslan&filter=peliculas&search=naruto&page=1",
            { headers: buildAuthHeaders("tok_cat") },
          ),
        );
        assert.deepEqual(lastQuery, { search: "naruto", slug: undefined, pageNumber: 1 });

        // filter=home normalizes to undefined
        await getCatalogRoute(
          new NextRequest("http://localhost:3000/api/v1/catalog?provider=gnula&filter=home", {
            headers: buildAuthHeaders("tok_cat"),
          }),
        );
        assert.deepEqual(lastQuery, { search: undefined, slug: undefined, pageNumber: 1 });
      },
    );
  });
});

test("getCatalogPayload returns 502 UPSTREAM_ERROR when driver returns undefined or throws", async () => {
  await assert.rejects(
    () =>
      getCatalogPayload(
        { provider: "megadede", page: 1 },
        {
          getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
          resolveDriver: () => ({
            id: "megadede",
            name: "Megadede",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              return {};
            },
          }),
        },
      ),
    (err: unknown) => err instanceof V1ApiError && err.status === 502 && err.code === "UPSTREAM_ERROR",
  );
});

test("GET /api/v1/detail validates link, infers provider, and returns full MediaDetail", async () => {
  let detailProviderCalled = "";
  const makeDetailDriver = (id: string, name: string, detail?: Omit<StoredMovie, "link" | "updatedAt">): MovieDriver => ({
    id,
    name,
    async getAll() {
      return undefined;
    },
    async getDetail() {
      detailProviderCalled = id;
      return detail;
    },
    async getUrl() {
      return {};
    },
  });

  await withMockedPocketBase(200, async () => {
    // Missing link -> 400
    const missingLinkRes = await getDetailRoute(
      new NextRequest("http://localhost:3000/api/v1/detail", {
        headers: buildAuthHeaders("tok_det"),
      }),
    );
    assert.equal(missingLinkRes.status, 400);
    const missingBody = await missingLinkRes.json();
    assert.equal(missingBody.error.code, "INVALID_REQUEST");

    await withMockedDrivers(
      {
        gnula: makeDetailDriver("gnula", "Gnula HD", {
          title: "Breaking Bad",
          image: "https://img/p.jpg",
          backgroundImage: "https://img/b.jpg",
          rating: "9.5",
          year: "2008",
          duration: "47 min",
          tags: ["Drama"],
          caption: "Sinopsis",
          context: { id: "4512", t: "9a8b" },
          episodes: [
            {
              season: "1",
              episodes: [
                {
                  link: "/serie/breaking-bad#s1-e1",
                  title: "Piloto",
                  image: "https://img/e1.jpg",
                  numberEpisode: "1",
                  caption: "2008-01-20",
                  context: { season: "1", episode: "1" },
                },
              ],
            },
          ],
        }),
        megadede: makeDetailDriver("megadede", "Megadede", undefined),
      },
      async () => {
        // Explicit provider not found -> 404
        const notFoundRes = await getDetailRoute(
          new NextRequest("http://localhost:3000/api/v1/detail?link=/pelicula/inexistente&provider=megadede", {
            headers: buildAuthHeaders("tok_det"),
          }),
        );
        assert.equal(notFoundRes.status, 404);
        const nfBody = await notFoundRes.json();
        assert.equal(nfBody.error.code, "NOT_FOUND");

        // Infers gnula from /ver/... link when provider is omitted
        const gnulaRes = await getDetailRoute(
          new NextRequest("http://localhost:3000/api/v1/detail?link=/ver/breaking-bad", {
            headers: buildAuthHeaders("tok_det"),
          }),
        );
        assert.equal(gnulaRes.status, 200);
        assert.equal(detailProviderCalled, "gnula");
        const detailJson = await gnulaRes.json();
        assert.equal(detailJson.link, "/ver/breaking-bad");
        assert.equal(detailJson.provider, "gnula");
        assert.equal(detailJson.type, "serie");
        assert.equal(detailJson.episodes.length, 1);
        assert.equal(detailJson.episodes[0].episodes[0].title, "Piloto");
        assert.equal(typeof detailJson.updatedAt, "string");
      },
    );
  });
});

test("getDetailPayload infers provider from SQLite movie.store when link lacks URL hints", async () => {
  const testLink = "/pelicula/test-v1-sqlite-hint";
  remove("gnula", testLink);
  upsert("gnula", testLink, {
    title: "Test SQLite Title",
    provider: "gnula",
  });

  try {
    let calledId = "";
    const detail = await getDetailPayload(
      { link: testLink },
      {
        getAvailableProviders: () => [
          { id: "megadede", name: "Megadede" },
          { id: "gnula", name: "Gnula HD" },
        ],
        resolveDriver: (id = "megadede") => ({
          id,
          name: id,
          async getAll() {
            return undefined;
          },
          async getDetail() {
            calledId = id;
            return {
              title: "Test SQLite Title",
              provider: id,
            };
          },
          async getUrl() {
            return {};
          },
        }),
      },
    );
    assert.equal(calledId, "gnula");
    assert.equal(detail.link, testLink);
    assert.equal(detail.provider, "gnula");
    assert.equal(detail.type, "movie");
    assert.deepEqual(detail.tags, []);
    assert.deepEqual(detail.episodes, []);
  } finally {
    remove("gnula", testLink);
  }
});

test("POST /api/v1/stream validates body and resolves stream with headers and referer", async () => {
  let receivedPath = "";
  let receivedOptions: GetUrlOptions | undefined;

  const mockGnulaDriver: MovieDriver = {
    id: "gnula",
    name: "Gnula HD",
    async getAll() {
      return undefined;
    },
    async getDetail() {
      return undefined;
    },
    async getUrl(path: string, options?: GetUrlOptions): Promise<Url> {
      receivedPath = path;
      receivedOptions = options;
      return {
        url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example.com%2Fmaster.m3u8&referer=https%3A%2F%2Fgnula.life%2F",
        fallbackUrl: "https://backup.example.com/master.m3u8",
        headers: { Referer: "https://gnula.life/" },
        directSegments: true,
      };
    },
  };

  await withMockedPocketBase(200, async () => {
    await withMockedDrivers({ gnula: mockGnulaDriver }, async () => {
      // Unauthenticated -> 401
      const unauth = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          body: JSON.stringify({ link: "/pelicula/origen" }),
        }),
      );
      assert.equal(unauth.status, 401);

      // Malformed JSON -> 400
      const badJson = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_s", { "content-type": "application/json" }),
          body: "{not-json",
        }),
      );
      assert.equal(badJson.status, 400);

      // Missing link -> 400
      const noLink = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_s", { "content-type": "application/json" }),
          body: JSON.stringify({ provider: "gnula" }),
        }),
      );
      assert.equal(noLink.status, 400);
      assert.equal((await noLink.json()).error.code, "INVALID_REQUEST");

      // Non-object detailContext -> 400
      const badContext = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_s", { "content-type": "application/json" }),
          body: JSON.stringify({ link: "/pelicula/origen", detailContext: ["bad"] }),
        }),
      );
      assert.equal(badContext.status, 400);

      // Unknown provider -> 404
      const unknownProv = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_s", { "content-type": "application/json" }),
          body: JSON.stringify({ link: "/pelicula/origen", provider: "desconocido" }),
        }),
      );
      assert.equal(unknownProv.status, 404);
      assert.equal((await unknownProv.json()).error.code, "NOT_FOUND");

      // Valid request forwarding detailContext, params, language, season, episode
      const okRes = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_s", { "content-type": "application/json" }),
          body: JSON.stringify({
            link: "/serie/breaking-bad#s1-e1",
            provider: "gnula",
            season: "1",
            episode: "1",
            language: "latino",
            serverId: "vidara",
            detailContext: { id: "4512", t: "tok123" },
            params: { season: "1", episode: "1" },
          }),
        }),
      );
      assert.equal(okRes.status, 200);
      const streamJson = await okRes.json();
      assert.equal(
        streamJson.url,
        "/api/video/m3u8?url=https%3A%2F%2Fcdn.example.com%2Fmaster.m3u8&referer=https%3A%2F%2Fgnula.life%2F",
      );
      assert.equal(streamJson.fallbackUrl, "https://backup.example.com/master.m3u8");
      assert.equal(streamJson.directSegments, true);
      assert.equal(streamJson.referer, "https://gnula.life/");
      assert.deepEqual(streamJson.headers, { Referer: "https://gnula.life/" });
      assert.equal(receivedPath, "/serie/breaking-bad#s1-e1");
      assert.equal(receivedOptions?.season, "1");
      assert.equal(receivedOptions?.episode, "1");
      assert.equal(receivedOptions?.language, "latino");
      assert.equal(receivedOptions?.serverId, "vidara");
      assert.equal(receivedOptions?.params?.lang, "latino");
      assert.equal(receivedOptions?.detailContext?.id, "4512");
      assert.equal(receivedOptions?.detailContext?.provider, "gnula");
    });
  });
});

test("getStreamPayload maps empty source, unavailability errors, and timeouts cleanly", async () => {
  // Empty URL + fallbackUrl -> 422 STREAM_UNAVAILABLE
  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/pelicula/empty", provider: "megadede" },
        {
          getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
          resolveDriver: () => ({
            id: "megadede",
            name: "Megadede",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              return { url: null, fallbackUrl: null };
            },
          }),
          streamAttempts: 1,
          streamRetryDelayMs: 0,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 422 && err.code === "STREAM_UNAVAILABLE",
  );

  // Driver reports no playable streams -> 422 STREAM_UNAVAILABLE
  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/pelicula/no-stream", provider: "megadede" },
        {
          getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
          resolveDriver: () => ({
            id: "megadede",
            name: "Megadede",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              throw new Error("[Megadede] Could not extract any playable HLS stream");
            },
          }),
          streamAttempts: 1,
          streamRetryDelayMs: 0,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 422 && err.code === "STREAM_UNAVAILABLE",
  );

  // Timeout -> 502 UPSTREAM_ERROR
  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/pelicula/slow", provider: "megadede" },
        {
          getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
          resolveDriver: () => ({
            id: "megadede",
            name: "Megadede",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              return await new Promise<Url>((resolve) => {
                setTimeout(() => resolve({ url: "https://late.m3u8" }), 100);
              });
            },
          }),
          streamTimeoutMs: 10,
          streamAttempts: 1,
          streamRetryDelayMs: 0,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 502 && err.code === "UPSTREAM_ERROR",
  );
});

test("getStreamPayload enforces total timeout budget across retries and short-circuits 404/timeout", async () => {
  let slowCalls = 0;
  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/pelicula/hang", provider: "megadede" },
        {
          getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
          resolveDriver: () => ({
            id: "megadede",
            name: "Megadede",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              slowCalls++;
              return await new Promise<Url>((resolve) => {
                setTimeout(() => resolve({ url: "https://late.m3u8" }), 120);
              });
            },
          }),
          streamTimeoutMs: 15,
          streamAttempts: 3,
          streamRetryDelayMs: 5,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 502 && err.code === "UPSTREAM_ERROR",
  );
  assert.equal(slowCalls, 1);

  let notFoundCalls = 0;
  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/serie/missing#s1-e1", provider: "serieslan" },
        {
          getAvailableProviders: () => [{ id: "serieslan", name: "SeriesLan" }],
          resolveDriver: () => ({
            id: "serieslan",
            name: "SeriesLan",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              notFoundCalls++;
              throw new Error('[SeriesLan] Failed to fetch player at "https://player" with status 404');
            },
          }),
          streamTimeoutMs: 1000,
          streamAttempts: 3,
          streamRetryDelayMs: 5,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 404 && err.code === "NOT_FOUND",
  );
  assert.equal(notFoundCalls, 1);
});

test("getStreamPayload handles whitespace primary url, driver-specific 422/502 errors, and findProviderByLink", async () => {
  // Whitespace-only primary url with valid fallbackUrl -> url becomes null
  const fallbackOnly = await getStreamPayload(
    { link: "/pelicula/fallback", provider: "megadede" },
    {
      getAvailableProviders: () => [{ id: "megadede", name: "Megadede" }],
      resolveDriver: () => ({
        id: "megadede",
        name: "Megadede",
        async getAll() {
          return undefined;
        },
        async getDetail() {
          return undefined;
        },
        async getUrl() {
          return {
            url: "   ",
            fallbackUrl: "https://cdn2.example.com/master.m3u8",
            headers: { referer: "https://host.example/" },
          };
        },
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(fallbackOnly.url, null);
  assert.equal(fallbackOnly.fallbackUrl, "https://cdn2.example.com/master.m3u8");
  assert.equal(fallbackOnly.referer, "https://host.example/");

  // Driver-specific missing tokens / keys -> 422 STREAM_UNAVAILABLE; HTTP 403 -> 502 UPSTREAM_ERROR
  for (const msg of [
    "[Gnula] Failed to extract player tokens for /ver/test",
    "[Megadede] Missing cryptographic keys in player endpoint: /vidurl/123",
    "[Megadede] Failed to parse dataLink array in /vidurl/123",
  ]) {
    await assert.rejects(
      () =>
        getStreamPayload(
          { link: "/pelicula/x", provider: "gnula" },
          {
            getAvailableProviders: () => [{ id: "gnula", name: "Gnula HD" }],
            resolveDriver: () => ({
              id: "gnula",
              name: "Gnula HD",
              async getAll() {
                return undefined;
              },
              async getDetail() {
                return undefined;
              },
              async getUrl() {
                throw new Error(msg);
              },
            }),
            streamAttempts: 1,
            streamRetryDelayMs: 0,
          },
        ),
      (err: unknown) =>
        err instanceof V1ApiError && err.status === 422 && err.code === "STREAM_UNAVAILABLE",
    );
  }

  await assert.rejects(
    () =>
      getStreamPayload(
        { link: "/pelicula/cf-blocked", provider: "gnula" },
        {
          getAvailableProviders: () => [{ id: "gnula", name: "Gnula HD" }],
          resolveDriver: () => ({
            id: "gnula",
            name: "Gnula HD",
            async getAll() {
              return undefined;
            },
            async getDetail() {
              return undefined;
            },
            async getUrl() {
              const err = new Error("[Gnula] Player endpoint returned HTTP 403") as Error & { statusCode?: number };
              err.statusCode = 403;
              throw err;
            },
          }),
          streamAttempts: 1,
          streamRetryDelayMs: 0,
        },
      ),
    (err: unknown) =>
      err instanceof V1ApiError && err.status === 502 && err.code === "UPSTREAM_ERROR",
  );

  // findProviderByLink fallback + legacy sololatino normalization
  let calledProvider = "";
  const streamFromHint = await getStreamPayload(
    { link: "/pelicula/inferred-by-store" },
    {
      getAvailableProviders: () => [
        { id: "megadede", name: "Megadede" },
        { id: "seriesmetro", name: "SeriesMetro" },
      ],
      getAnyStored: () => undefined,
      inferProvider: () => undefined,
      findProviderByLink: () => "seriesmetro",
      resolveDriver: (id = "megadede") => ({
        id,
        name: id,
        async getAll() {
          return undefined;
        },
        async getDetail() {
          return undefined;
        },
        async getUrl() {
          calledProvider = id;
          return { url: "https://cdn.example.com/sm.m3u8" };
        },
      }),
      streamAttempts: 1,
      streamRetryDelayMs: 0,
    },
  );
  assert.equal(calledProvider, "seriesmetro");
  assert.equal(streamFromHint.url, "https://cdn.example.com/sm.m3u8");
});

test("catalog and detail coerce non-string fields, normalize gnula movies filter, and accept legacy sololatino id", async () => {
  let receivedSlug: string | undefined;
  let resolvedProvider = "";

  const catalog = await getCatalogPayload(
    { provider: "gnula", filter: "movies", page: 1 },
    {
      getAvailableProviders: () => [{ id: "gnula", name: "Gnula HD" }],
      resolveDriver: () => ({
        id: "gnula",
        name: "Gnula HD",
        async getAll(q) {
          receivedSlug = q?.slug;
          return {
            movies: [
              {
                id: 123 as unknown as string,
                link: "/pelicula/num-fields",
                image: "https://img/a.jpg",
                rating: 8.7 as unknown as string,
                title: "Test",
                year: 2025 as unknown as string,
                context: ["invalid-array"] as unknown as Record<string, unknown>,
              },
            ],
            lastPageNumber: 1,
          };
        },
        async getDetail() {
          return undefined;
        },
        async getUrl() {
          return {};
        },
      }),
    },
  );
  assert.equal(receivedSlug, "peliculas");
  assert.equal(catalog.items[0].id, "123");
  assert.equal(catalog.items[0].rating, "8.7");
  assert.equal(catalog.items[0].year, "2025");
  assert.equal(catalog.items[0].context, null);

  const detail = await getDetailPayload(
    { link: "/pelicula/legacy-sololatino", provider: "sololatino" },
    {
      getAvailableProviders: () => [{ id: "solo-latino", name: "Solo Latino" }],
      resolveDriver: (id = "") => ({
        id,
        name: id,
        async getAll() {
          return undefined;
        },
        async getDetail() {
          resolvedProvider = id;
          return {
            title: "Legacy",
            year: 2024 as unknown as string,
            rating: 7.5 as unknown as string,
            tags: ["Acción", null as unknown as string, 99 as unknown as string],
            context: "not-object" as unknown as Record<string, unknown>,
          };
        },
        async getUrl() {
          return {};
        },
      }),
    },
  );
  assert.equal(resolvedProvider, "solo-latino");
  assert.equal(detail.provider, "solo-latino");
  assert.equal(detail.year, "2024");
  assert.equal(detail.rating, "7.5");
  assert.deepEqual(detail.tags, ["Acción", "99"]);
  assert.equal(detail.context, null);
});

test("GET /api/v1/alternatives validates auth, title, and type, and returns matches from enabled providers", async () => {
  const unauthReq = new NextRequest("http://localhost:3000/api/v1/alternatives?title=Loki");
  const unauthRes = await getAlternativesRoute(unauthReq);
  assert.equal(unauthRes.status, 401);

  await withMockedPocketBase(200, async () => {
    const missingTitleReq = new NextRequest("http://localhost:3000/api/v1/alternatives", {
      headers: buildAuthHeaders(),
    });
    const missingTitleRes = await getAlternativesRoute(missingTitleReq);
    assert.equal(missingTitleRes.status, 400);

    const invalidTypeReq = new NextRequest(
      "http://localhost:3000/api/v1/alternatives?title=Loki&type=podcast",
      { headers: buildAuthHeaders() },
    );
    const invalidTypeRes = await getAlternativesRoute(invalidTypeReq);
    assert.equal(invalidTypeRes.status, 400);

    const emptyDriver = (id: string, name: string): MovieDriver => ({
      id,
      name,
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

    const pelismartMock: MovieDriver = {
      id: "pelismart",
      name: "Pelismart",
      async getAll() {
        return {
          movies: [
            {
              link: "/serie/loki",
              title: "Loki",
              image: "https://img/loki.jpg",
              rating: "8.3",
              year: "2021",
              type: "serie",
              provider: "pelismart",
            },
          ],
          lastPageNumber: 1,
        };
      },
      async getDetail() {
        return undefined;
      },
      async getUrl() {
        return {};
      },
    };

    await withMockedDrivers(
      {
        megadede: emptyDriver("megadede", "Megadede"),
        pelismart: pelismartMock,
        pelis182: emptyDriver("pelis182", "Pelis182"),
        peliplayhd: emptyDriver("peliplayhd", "PeliPlayHD"),
        danimados: emptyDriver("danimados", "Danimados"),
        poseidonhd: emptyDriver("poseidonhd", "PoseidonHD"),
        seriesflix: emptyDriver("seriesflix", "SeriesFlix"),
        lacartoons: emptyDriver("lacartoons", "LACartoons"),
        latanime: emptyDriver("latanime", "Latanime"),
        seriesmetro: emptyDriver("seriesmetro", "SeriesMetro"),
        gnula: emptyDriver("gnula", "Gnula HD"),
        serieslan: emptyDriver("serieslan", "SeriesLan"),
      },
      async () => {
        const okReq = new NextRequest(
          "http://localhost:3000/api/v1/alternatives?title=Loki&type=serie&excludeProvider=megadede",
          { headers: buildAuthHeaders() },
        );
        const okRes = await getAlternativesRoute(okReq);
        assert.equal(okRes.status, 200);
        const body = (await okRes.json()) as {
          query: string;
          alternatives: { provider: string; link: string }[];
        };
        assert.equal(body.query, "Loki");
        assert.equal(body.alternatives.length, 1);
        assert.equal(body.alternatives[0].provider, "pelismart");
        assert.equal(body.alternatives[0].link, "/serie/loki");
      },
    );
  });
});

test("POST /api/v1/stream resolves episode from detail when resolveEpisodeFromDetail is true and returns 404 when missing", async () => {
  await withMockedPocketBase(200, async () => {
    let getDetailCalls = 0;
    let resolvedUrlLink: string | undefined;

    const pelismartMock: MovieDriver = {
      id: "pelismart",
      name: "Pelismart",
      async getAll() {
        return { movies: [], lastPageNumber: 1 };
      },
      async getDetail() {
        getDetailCalls++;
        return {
          title: "Loki",
          episodes: [
            {
              season: "2",
              episodes: [
                {
                  link: "/serie/loki/2x01",
                  title: "Ep 1",
                  image: "",
                  numberEpisode: "1",
                  caption: "",
                },
              ],
            },
          ],
        };
      },
      async getUrl(path, options) {
        resolvedUrlLink = path;
        if (options?.serverId) {
          return {
            url: `/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Floki.m3u8&srv=${options.serverId}&lang=${String(options.language ?? options.params?.lang ?? "")}`,
          };
        }
        return { url: "/api/video/m3u8?url=https%3A%2F%2Fcdn.example%2Floki.m3u8" };
      },
    };

    await withMockedDrivers({ pelismart: pelismartMock }, async () => {
      // Without resolveEpisodeFromDetail: must NOT call getDetail
      const directReq = new NextRequest("http://localhost:3000/api/v1/stream", {
        method: "POST",
        headers: buildAuthHeaders("valid_pb_token", { "content-type": "application/json" }),
        body: JSON.stringify({
          link: "/serie/loki#s2-e1",
          provider: "pelismart",
          season: 2,
          episode: 1,
        }),
      });
      const directRes = await postStreamRoute(directReq);
      assert.equal(directRes.status, 200);
      assert.equal(getDetailCalls, 0);

      // With resolveEpisodeFromDetail: true -> calls getDetail, resolves /serie/loki/2x01, and forwards serverId + params.lang
      const resolveReq = new NextRequest("http://localhost:3000/api/v1/stream", {
        method: "POST",
        headers: buildAuthHeaders("valid_pb_token", { "content-type": "application/json" }),
        body: JSON.stringify({
          link: "/serie/loki",
          provider: "pelismart",
          season: 2,
          episode: 1,
          serverId: "voe",
          params: { lang: "LAT" },
          resolveEpisodeFromDetail: true,
        }),
      });
      const resolveRes = await postStreamRoute(resolveReq);
      assert.equal(resolveRes.status, 200);
      assert.equal(getDetailCalls, 1);
      assert.equal(resolvedUrlLink, "/serie/loki/2x01");
      const resolveBody = (await resolveRes.json()) as { url: string };
      assert.ok(resolveBody.url.includes("srv=voe"));
      assert.ok(resolveBody.url.includes("lang=LAT"));

      // Missing episode -> 404 NOT_FOUND
      const missingReq = new NextRequest("http://localhost:3000/api/v1/stream", {
        method: "POST",
        headers: buildAuthHeaders("valid_pb_token", { "content-type": "application/json" }),
        body: JSON.stringify({
          link: "/serie/loki",
          provider: "pelismart",
          season: 2,
          episode: 99,
          resolveEpisodeFromDetail: true,
        }),
      });
      const missingRes = await postStreamRoute(missingReq);
      assert.equal(missingRes.status, 404);
      const errBody = (await missingRes.json()) as { error: { code: string } };
      assert.equal(errBody.error.code, "NOT_FOUND");
    });
  });
});

test("POST /api/v1/stream resolves stremio:* alternate sources and rejects private SSRF URLs", async () => {
  await withMockedPocketBase(200, async () => {
    const okReq = new NextRequest("http://localhost:3000/api/v1/stream", {
      method: "POST",
      headers: buildAuthHeaders("valid_pb_token", { "content-type": "application/json" }),
      body: JSON.stringify({
        link: "https://addon.example.com/redirect?p=abc",
        provider: "stremio:env-addon-example:1",
        season: 8,
        episode: 8,
        resolveEpisodeFromDetail: true,
        detailContext: {
          provider: "stremio:env-addon-example:1",
          stremioUrl: "https://addon.example.com/redirect?p=abc",
          stremioHeaders: { Referer: "https://addon.example.com/" },
          stremioReferer: "https://addon.example.com/",
          mediaType: "hls",
        },
      }),
    });

    const okRes = await postStreamRoute(okReq);
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as { url: string; referer: string | null };
    assert.ok(body.url.startsWith("/api/video/m3u8?"));
    assert.ok(body.url.includes(encodeURIComponent("https://addon.example.com/redirect?p=abc")));
    assert.equal(body.referer, "https://addon.example.com/");

    const ssrfReq = new NextRequest("http://localhost:3000/api/v1/stream", {
      method: "POST",
      headers: buildAuthHeaders("valid_pb_token", { "content-type": "application/json" }),
      body: JSON.stringify({
        link: "http://127.0.0.1:8090/internal.m3u8",
        provider: "stremio:evil:1",
        detailContext: {
          stremioUrl: "http://127.0.0.1:8090/internal.m3u8",
          mediaType: "hls",
        },
      }),
    });

    const ssrfRes = await postStreamRoute(ssrfReq);
    assert.ok(ssrfRes.status === 400 || ssrfRes.status === 422, `Expected 400/422 for SSRF URL, got ${ssrfRes.status}`);
  });
});

test("GET /api/v1/alternatives includes healthy Stremio HTTP addon streams when imdbId is available", async () => {
  const prevEnv = process.env.STREMIO_ADDON_URLS;
  process.env.STREMIO_ADDON_URLS = "https://stremio-test.example.com/manifest.json";

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/collections/users/auth-refresh")) {
      return new Response(
        JSON.stringify({ token: "tok_alt", record: { id: "u1", email: "u@test.com" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("stremio-test.example.com/stream/movie/tt0113497.json")) {
      return new Response(
        JSON.stringify({
          streams: [
            {
              name: "🇲🇽 720p",
              title: "Audio Latino",
              url: "https://cdn.stremio-test.example.com/jumanji.m3u8",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "https://cdn.stremio-test.example.com/jumanji.m3u8") {
      return new Response("#EXTM3U\n#EXTINF:10.0,\nseg1.ts\n", {
        status: 200,
        headers: { "content-type": "application/x-mpegURL" },
      });
    }
    if (url === "https://cdn.stremio-test.example.com/seg1.ts") {
      const ts = new Uint8Array(376);
      ts[0] = 0x47;
      ts[188] = 0x47;
      return new Response(ts, { status: 200, headers: { "content-type": "video/MP2T" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const makeEmpty = (id: string, name: string): MovieDriver => ({
    id,
    name,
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
    await withMockedDrivers(
      {
        poseidonhd: makeEmpty("poseidonhd", "PoseidonHD"),
        pelis182: makeEmpty("pelis182", "Pelis182"),
        peliplayhd: makeEmpty("peliplayhd", "PeliPlayHD"),
        gnula: makeEmpty("gnula", "Gnula HD"),
        seriesflix: makeEmpty("seriesflix", "SeriesFlix"),
        lacartoons: makeEmpty("lacartoons", "LACartoons"),
        latanime: makeEmpty("latanime", "Latanime"),
        danimados: makeEmpty("danimados", "Danimados"),
      },
      async () => {
      const req = new NextRequest(
        "http://localhost:3000/api/v1/alternatives?title=Jumanji&type=movie&imdbId=tt0113497",
        { headers: buildAuthHeaders("tok_alt_stremio") },
      );
      const res = await getAlternativesRoute(req);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        alternatives: { provider: string; title: string; context: Record<string, unknown> | null }[];
      };
      const stremioItem = body.alternatives.find((a) => a.provider.startsWith("stremio:"));
      assert.ok(stremioItem, `Expected Stremio alternative in v1 response, got: ${JSON.stringify(body.alternatives)}`);
      assert.equal(stremioItem.title, "720p · Latino");
      assert.equal(stremioItem.context?.stremioUrl, "https://cdn.stremio-test.example.com/jumanji.m3u8");
    });
  } finally {
    globalThis.fetch = originalFetch;
    if (prevEnv === undefined) {
      delete process.env.STREMIO_ADDON_URLS;
    } else {
      process.env.STREMIO_ADDON_URLS = prevEnv;
    }
  }
});

test("POST /api/v1/stream resolves custom:<id> from isolated SQLite and maps missing custom IDs (including preferredProvider) to 404 NOT_FOUND", async () => {
  const Database = (await import("better-sqlite3")).default;
  const { upsertCustomSource } = await import("../../services/custom-source.store.ts");
  const { resolveCustomSourceStream } = await import(
    "../../services/custom-source.service.ts"
  );

  const memDb = new Database(":memory:");
  const created = upsertCustomSource(
    {
      mediaType: "movie",
      tmdbId: 9999991,
      sourceUrl: "https://ok.ru/videoembed/4736989530741",
      hostName: "OK.ru",
      language: "Latino",
      label: "OK.ru · Latino",
      videoTitle: "Test Movie",
      durationSeconds: 5400,
      createdBy: "admin@liss.tv",
    },
    { db: memDb },
  );

  const freshHls = "https://vd77.okcdn.ru/video.m3u8?expires=1800000000";
  const okEmbedHtml = `<div data-options="${JSON.stringify({
    flashvars: {
      metadata: JSON.stringify({
        movie: { title: "Test Movie", duration: 5400 },
        hlsManifestUrl: freshHls,
        videos: [],
      }),
    },
  }).replace(/"/g, "&quot;")}"></div>`;

  const mockFetch = (async (input: URL | RequestInfo) => {
    const url = String(input);
    if (url === "https://ok.ru/videoembed/4736989530741") {
      return new Response(okEmbedHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url === freshHls) {
      return new Response("#EXTM3U\n#EXTINF:10.0,\nseg1.ts\n", {
        status: 200,
        headers: { "content-type": "application/x-mpegURL" },
      });
    }
    if (url === "https://vd77.okcdn.ru/seg1.ts") {
      const ts = new Uint8Array(376);
      ts[0] = 0x47;
      ts[188] = 0x47;
      return new Response(ts, { status: 200, headers: { "content-type": "video/MP2T" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const publicDns = async () => [{ address: "5.61.23.11", family: 4 }] as const;
  const resolveIsolatedCustom = (id: string) =>
    resolveCustomSourceStream(id, {
      db: memDb,
      fetchFn: mockFetch,
      dnsLookup: publicDns,
    });

  try {
    // 1. Existing saved custom source via isolated SQLite -> 200 with freshly extracted proxied URL
    const resolved = await getStreamPayload(
      {
        link: "https://ignored-client-link.example/",
        provider: `custom:${created.id}`,
      },
      { resolveCustomSource: resolveIsolatedCustom },
    );
    assert.ok(resolved.url);
    assert.ok(resolved.url.startsWith("/api/video/m3u8?"));
    assert.ok(resolved.url.includes(encodeURIComponent(freshHls)));
    assert.equal(resolved.referer, "https://ok.ru/");

    // 2. Missing custom source via getStreamPayload -> V1ApiError 404 NOT_FOUND
    await assert.rejects(
      () =>
        getStreamPayload(
          {
            link: "https://evil.example/payload.m3u8",
            provider: "custom:missing-id-xyz",
          },
          { resolveCustomSource: resolveIsolatedCustom },
        ),
      (err: unknown) => {
        assert.ok(err instanceof V1ApiError);
        assert.equal(err.status, 404);
        assert.equal(err.code, "NOT_FOUND");
        return true;
      },
    );

    // 3. Read-only HTTP route check for missing custom:<id> -> 404 NOT_FOUND (never writes to disk DB)
    await withMockedPocketBase(200, async () => {
      const missingRes = await postStreamRoute(
        new NextRequest("http://localhost:3000/api/v1/stream", {
          method: "POST",
          headers: buildAuthHeaders("tok_custom_missing", {
            "content-type": "application/json",
          }),
          body: JSON.stringify({
            link: "https://evil.example/payload.m3u8",
            provider: "custom:missing-id-xyz",
          }),
        }),
      );
      assert.equal(missingRes.status, 404);
      assert.equal((await missingRes.json()).error.code, "NOT_FOUND");

      // 4. TMDB link with params.preferredProvider = "custom:missing-id-xyz" -> 404 NOT_FOUND (not 502)
      const prevTmdbToken = process.env.TMDB_READ_ACCESS_TOKEN;
      process.env.TMDB_READ_ACCESS_TOKEN = "fake-tmdb-token";
      try {
        const preferredMissingRes = await postStreamRoute(
          new NextRequest("http://localhost:3000/api/v1/stream", {
            method: "POST",
            headers: buildAuthHeaders("tok_custom_pref_missing", {
              "content-type": "application/json",
            }),
            body: JSON.stringify({
              link: "pelicula/tmdb--33217",
              params: { preferredProvider: "custom:missing-id-xyz" },
            }),
          }),
        );
        assert.equal(preferredMissingRes.status, 404);
        assert.equal((await preferredMissingRes.json()).error.code, "NOT_FOUND");
      } finally {
        if (prevTmdbToken === undefined) {
          delete process.env.TMDB_READ_ACCESS_TOKEN;
        } else {
          process.env.TMDB_READ_ACCESS_TOKEN = prevTmdbToken;
        }
      }
    });
  } finally {
    memDb.close();
  }
});
