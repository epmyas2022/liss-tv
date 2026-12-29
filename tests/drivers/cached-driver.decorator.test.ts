import test from "node:test";
import assert from "node:assert/strict";
import { CachedDriverDecorator } from "@/drivers/cached-driver.decorator";
import type { MovieDriver } from "@/types/movie";
import { get, upsert, clearProvider } from "@/services/movie.store";
import { normalizeMoviePath } from "@/services/minio.service";
import {
  buildScopedStreamPath,
  parseScopedStreamPath,
  persistManifestStoreEntry,
  persistStreamUrl,
} from "@/services/stream-cache.service";

test("CachedDriverDecorator stores and retrieves details scoped to its own provider ID", async () => {
  clearProvider("test-provider-a");
  clearProvider("test-provider-b");

  let innerCallsA = 0;
  const mockDriverA: MovieDriver = {
    id: "test-provider-a",
    name: "Test Provider A",
    async getAll() { return undefined; },
    async getDetail(_link: string) {
      innerCallsA++;
      return {
        title: "Test Movie from Provider A",
        image: "https://img.test/poster-a.jpg",
        backgroundImage: "https://img.test/bg-a.jpg",
        provider: "test-provider-a",
      };
    },
    async getUrl() { return { url: "" }; },
  };

  let innerCallsB = 0;
  const mockDriverB: MovieDriver = {
    id: "test-provider-b",
    name: "Test Provider B",
    async getAll() { return undefined; },
    async getDetail(_link: string) {
      innerCallsB++;
      return {
        title: "Test Movie from Provider B",
        image: "https://img.test/poster-b.jpg",
        backgroundImage: "https://img.test/bg-b.jpg",
        provider: "test-provider-b",
      };
    },
    async getUrl() { return { url: "" }; },
  };

  const decoratorA = new CachedDriverDecorator(mockDriverA);
  const decoratorB = new CachedDriverDecorator(mockDriverB);

  // First fetch on Provider A caches it
  const firstA = await decoratorA.getDetail("/pelicula/test-cross-provider");
  assert.equal(firstA?.title, "Test Movie from Provider A");
  assert.equal(innerCallsA, 1);

  // Subsequent fetch on Provider A comes from cache
  const cachedA = await decoratorA.getDetail("/pelicula/test-cross-provider");
  assert.equal(cachedA?.title, "Test Movie from Provider A");
  assert.equal(innerCallsA, 1);

  // Fetch on Provider B for same link MUST call Provider B, not read Provider A's cache!
  const firstB = await decoratorB.getDetail("/pelicula/test-cross-provider");
  assert.equal(firstB?.title, "Test Movie from Provider B");
  assert.equal(innerCallsB, 1);
});

test("CachedDriverDecorator does not cache empty details from innerDriver", async () => {
  clearProvider("empty-provider");
  let innerCalls = 0;
  const emptyDriver: MovieDriver = {
    id: "empty-provider",
    name: "Empty Provider",
    async getAll() { return undefined; },
    async getDetail() {
      innerCalls++;
      return { title: "", image: "", backgroundImage: "" };
    },
    async getUrl() { return { url: "" }; },
  };

  const decorator = new CachedDriverDecorator(emptyDriver);
  await decorator.getDetail("/pelicula/empty-item");
  assert.equal(innerCalls, 1);

  // Since it was empty, it should NOT be in cache
  const inStore = get("empty-provider", "/pelicula/empty-item");
  assert.equal(inStore, undefined);

  // Second call must call innerDriver again instead of reading empty cache
  await decorator.getDetail("/pelicula/empty-item");
  assert.equal(innerCalls, 2);
});

test("CachedDriverDecorator invalidates corrupt cached title 'Sinopsis' and refreshes from innerDriver", async () => {
  clearProvider("sinopsis-cache-provider");

  upsert("sinopsis-cache-provider", "/serie/la--onyx-equinox", {
    title: "Sinopsis",
    image: "https://img.test/poster.jpg",
    backgroundImage: "https://img.test/bg.jpg",
    provider: "sinopsis-cache-provider",
    episodes: [
      {
        season: "1",
        episodes: [
          {
            numberEpisode: "1",
            title: "Episodio 1",
            image: "https://img.test/ep1.jpg",
            caption: "",
            link: "/serie/la--onyx-equinox#s1-e1",
          },
        ],
      },
    ],
  });

  let innerCalls = 0;
  const fixedDriver: MovieDriver = {
    id: "sinopsis-cache-provider",
    name: "Latanime",
    async getAll() { return undefined; },
    async getDetail() {
      innerCalls++;
      return {
        title: "Onyx Equinox",
        image: "https://img.test/poster.jpg",
        backgroundImage: "https://img.test/bg.jpg",
        provider: "sinopsis-cache-provider",
        episodes: [
          {
            season: "1",
            episodes: [
              {
                numberEpisode: "1",
                title: "Episodio 1",
                image: "https://img.test/ep1.jpg",
                caption: "",
                link: "/serie/la--onyx-equinox#s1-e1",
              },
            ],
          },
        ],
      };
    },
    async getUrl() { return { url: "" }; },
  };

  try {
    const decorator = new CachedDriverDecorator(fixedDriver);
    const refreshed = await decorator.getDetail("/serie/la--onyx-equinox");
    assert.equal(innerCalls, 1);
    assert.equal(refreshed?.title, "Onyx Equinox");
    assert.equal(get("sinopsis-cache-provider", "/serie/la--onyx-equinox")?.title, "Onyx Equinox");
  } finally {
    clearProvider("sinopsis-cache-provider");
  }
});

test("normalizeMoviePath preserves episode #sN-eM suffix and buildScopedStreamPath isolates providers", () => {
  assert.equal(normalizeMoviePath("/serie/ph-1--show#s1-e2"), "serie/ph-1--show/s1-e2");
  assert.equal(normalizeMoviePath("/serie/ph-1--show#s1-e1"), "serie/ph-1--show/s1-e1");
  assert.equal(normalizeMoviePath("/pelicula/revenge-2026#player"), "pelicula/revenge-2026");

  assert.equal(
    buildScopedStreamPath("/pelicula/revenge-2026", "gnula"),
    "gnula/pelicula/revenge-2026",
  );
  assert.equal(
    buildScopedStreamPath("/pelicula/revenge-2026", "pelis182"),
    "pelis182/pelicula/revenge-2026",
  );
});

test("CachedDriverDecorator.getUrl isolates cached streams across providers and episodes", async () => {
  const providerA = "stream-iso-gnula";
  const providerB = "stream-iso-pelis182";
  clearProvider(providerA);
  clearProvider(providerB);

  try {
    persistStreamUrl("/pelicula/revenge-2026", "/api/video/m3u8?path=stream-iso-gnula%2Fpelicula%2Frevenge-2026", providerA);
    persistStreamUrl("/serie/shared-show#s1-e1", "/api/video/m3u8?path=stream-iso-gnula%2Fserie%2Fshared-show%2Fs1-e1", providerA);

    let pelisCalls = 0;
    const pelisDriver: MovieDriver = {
      id: providerB,
      name: "Pelis182 Test",
      async getAll() { return undefined; },
      async getDetail() { return undefined; },
      async getUrl() {
        pelisCalls++;
        return { url: "/api/video/m3u8?url=https%3A%2F%2Fpelis182.test%2Ffresh.m3u8" };
      },
    };

    const pelisDecorator = new CachedDriverDecorator(pelisDriver);
    const crossProviderRes = await pelisDecorator.getUrl("/pelicula/revenge-2026");
    assert.equal(pelisCalls, 1, "Must not read cached stream from another provider");
    assert.ok(crossProviderRes.url?.includes("pelis182.test"));

    let gnulaEpCalls = 0;
    const gnulaDriver: MovieDriver = {
      id: providerA,
      name: "Gnula Test",
      async getAll() { return undefined; },
      async getDetail() { return undefined; },
      async getUrl() {
        gnulaEpCalls++;
        return { url: "/api/video/m3u8?url=https%3A%2F%2Fgnula.test%2Fep2.m3u8" };
      },
    };

    const gnulaDecorator = new CachedDriverDecorator(gnulaDriver);
    const ep1Res = await gnulaDecorator.getUrl("/serie/shared-show#s1-e1");
    assert.equal(gnulaEpCalls, 0, "Episode 1 should hit its own cached stream");
    assert.ok(ep1Res.url?.includes("s1-e1"));

    const ep2Res = await gnulaDecorator.getUrl("/serie/shared-show", { season: 1, episode: 2 });
    assert.equal(gnulaEpCalls, 1, "Episode 2 must not collide with Episode 1 cached stream");
    assert.ok(ep2Res.url?.includes("ep2.m3u8"));
  } finally {
    clearProvider(providerA);
    clearProvider(providerB);
  }
});

test("parseScopedStreamPath and persistManifestStoreEntry attribute scoped MinIO paths to the real provider instead of sololatino", () => {
  const scopedProvider = "stream-scoped-gnula";
  clearProvider(scopedProvider);
  clearProvider("sololatino");

  try {
    assert.deepEqual(
      parseScopedStreamPath(`${scopedProvider}/pelicula/revenge-2026`),
      { provider: scopedProvider, cleanPath: "pelicula/revenge-2026" },
    );
    assert.deepEqual(
      parseScopedStreamPath(`${scopedProvider}/serie/shared-show/s1-e2`),
      { provider: scopedProvider, cleanPath: "serie/shared-show/s1-e2" },
    );
    assert.deepEqual(
      parseScopedStreamPath("pelicula/unscoped-only"),
      { provider: null, cleanPath: "pelicula/unscoped-only" },
    );

    const appUrl = `/api/video/m3u8?path=${encodeURIComponent(`${scopedProvider}/pelicula/revenge-2026`)}`;
    persistManifestStoreEntry(`${scopedProvider}/pelicula/revenge-2026`, appUrl);

    assert.equal(get(scopedProvider, "/pelicula/revenge-2026")?.movieUrl, appUrl);
    assert.equal(
      get("sololatino", `/${scopedProvider}/pelicula/revenge-2026`),
      undefined,
      "Must not write misattributed sololatino row for scoped MinIO path",
    );
  } finally {
    clearProvider(scopedProvider);
  }
});

test("resolveCachedStream rejects and purges legacy unscoped /api/video/m3u8?path= SQLite entries when providerId is set", async () => {
  const provider = "stream-legacy-gnula";
  clearProvider(provider);

  try {
    upsert(provider, "/pelicula/legacy-revenge", {
      title: "Legacy Revenge",
      movieUrl: "/api/video/m3u8?path=pelicula%2Flegacy-revenge",
    });

    let freshCalls = 0;
    const driver: MovieDriver = {
      id: provider,
      name: "Legacy Gnula",
      async getAll() { return undefined; },
      async getDetail() { return undefined; },
      async getUrl() {
        freshCalls++;
        return { url: "/api/video/m3u8?url=https%3A%2F%2Ffresh.test%2Fmaster.m3u8" };
      },
    };

    const decorator = new CachedDriverDecorator(driver);
    const result = await decorator.getUrl("/pelicula/legacy-revenge");
    assert.equal(freshCalls, 1, "Must re-resolve instead of serving legacy unscoped path");
    assert.ok(result.url?.includes("fresh.test"));
    assert.equal(get(provider, "/pelicula/legacy-revenge"), undefined, "Legacy unscoped row must be purged");
  } finally {
    clearProvider(provider);
  }
});
