import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import { buildProviderInfoList } from "@/services/cross-provider.service";
import { LacartoonsError } from "@/strategies/lacartoons/client";
import {
  buildTurboembedAesIvHex,
  buildTurboembedAesKeyHex,
  decryptTurboembedTracking,
  encryptTurboembedSlug,
  extractEmbedOriginCandidates,
  extractTurboembedCandidates,
} from "@/strategies/lacartoons/extractors";
import {
  GetAll,
  buildLacartoonsCanonicalLink,
  normalizeLacartoonsImageUrl,
  resolveLacartoonsListPath,
} from "@/strategies/lacartoons/get-all.operation";
import {
  GetDetail,
  extractLacartoonsSerieId,
  toLacartoonsUpstreamUrl,
} from "@/strategies/lacartoons/get-detail.operation";
import {
  GetUrl,
  parseLacartoonsEpisodeIframes,
} from "@/strategies/lacartoons/get-url.operation";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

describe("LACartoons provider strategies", () => {
  it("resolves list/search paths, canonical lc-- links, and provider inference", () => {
    assert.equal(resolveLacartoonsListPath({ page: 1 }), "/");
    assert.equal(resolveLacartoonsListPath({ page: 3 }), "/?page=3");
    assert.equal(
      resolveLacartoonsListPath({ search: "drake", page: 1 }),
      "/?utf8=%E2%9C%93&Titulo=drake",
    );
    assert.equal(
      resolveLacartoonsListPath({ search: "drake", page: 2 }),
      "/?utf8=%E2%9C%93&Titulo=drake&page=2",
    );

    assert.equal(buildLacartoonsCanonicalLink("/serie/144"), "/serie/lc--144");
    assert.equal(buildLacartoonsCanonicalLink("https://www.lacartoons.com/serie/334/"), "/serie/lc--334");
    assert.equal(buildLacartoonsCanonicalLink("/serie/capitulo/8470?t=1"), null);

    assert.equal(extractLacartoonsSerieId("/serie/lc--144#s1-e1"), "144");
    assert.equal(toLacartoonsUpstreamUrl("/serie/lc--144#s1-e1"), "https://www.lacartoons.com/serie/144");
    assert.equal(
      normalizeLacartoonsImageUrl("/rails/active_storage/poster.jpg"),
      "https://www.lacartoons.com/rails/active_storage/poster.jpg",
    );
    assert.equal(inferProviderFromLink("/serie/lc--144"), "lacartoons");
    assert.equal(getPlayerHref("/serie/lc--144#s1-e1"), "/serie/lc--144/player");
  });

  it("GetAll parses series cards, skips episode links, and computes pagination", async () => {
    const html = `
      <html><body>
        <div class="conjuntos-series">
          <a href="/serie/144">
            <img src="/rails/active_storage/drake.jpg" />
            <p class="nombre-serie">Drake &amp; Josh</p>
          </a>
          <a href="/serie/334">
            <img src="/rails/active_storage/malcolm.jpg" />
            <p class="nombre-serie">Malcolm En El Medio</p>
          </a>
          <a href="/serie/capitulo/8470?t=1">Should ignore episode link</a>
        </div>
        <div class="pagination">
          <a href="/?page=2">2</a>
          <a href="/?page=32">32</a>
        </div>
      </body></html>
    `;
    const fakeFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

    const result = await new GetAll({ fetchFn: fakeFetch }).operation(undefined, undefined, 1);
    assert.ok(result);
    assert.equal(result.movies.length, 2);
    assert.equal(result.lastPageNumber, 32);
    assert.equal(result.hasMore, true);
    assert.equal(result.movies[0]?.title, "Drake & Josh");
    assert.equal(result.movies[0]?.link, "/serie/lc--144");
    assert.equal(result.movies[0]?.image, "https://www.lacartoons.com/rails/active_storage/drake.jpg");
    assert.equal(result.movies[0]?.type, "serie");
    assert.equal(result.movies[0]?.provider, "lacartoons");
    assert.equal(result.movies[1]?.link, "/serie/lc--334");
  });

  it("GetAll returns undefined when upstream fails", async () => {
    const fakeFetch = (async () => new Response("Error", { status: 502 })) as typeof fetch;
    const result = await new GetAll({ fetchFn: fakeFetch }).operation(undefined, undefined, 1);
    assert.equal(result, undefined);
  });

  it("GetDetail parses series metadata, strips network badge into tags, and groups seasons/episodes", async () => {
    const html = `
      <html><body>
        <img class="fondo-serie-seccion" src="/rails/active_storage/bg.jpg" />
        <div class="imagen-serie"><img src="/rails/active_storage/poster.jpg" /></div>
        <h2 class="text-center subtitulo-serie-seccion">
          Drake &amp; Josh
          <span class="marcador marcador-nickelodeon">Nickelodeon</span>
        </h2>
        <div class="informacion-serie-seccion">
          <p>Episodios: 57</p>
          <p>Año: 2004</p>
          <p>Valoración: 8</p>
          <p>Reseña: Dos hermanastros viven aventuras en San Diego.</p>
        </div>
        <div class="episodios">
          <a href="/serie/capitulo/8471?t=1">Capitulo 2- Nuestro auto</a>
          <a href="/serie/capitulo/8470?t=1">Capitulo 1- Piloto</a>
          <a href="/serie/capitulo/8476?t=2">Capitulo 1- La apuesta</a>
        </div>
      </body></html>
    `;
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/serie/144")) return new Response(html, { status: 200 });
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const detail = await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/lc--144");
    assert.ok(detail);
    assert.equal(detail.title, "Drake & Josh");
    assert.deepEqual(detail.tags, ["Nickelodeon"]);
    assert.equal(detail.year, "2004");
    assert.equal(detail.rating, "8");
    assert.equal(detail.caption, "Dos hermanastros viven aventuras en San Diego.");
    assert.equal(detail.image, "https://www.lacartoons.com/rails/active_storage/poster.jpg");
    assert.equal(detail.backgroundImage, "https://www.lacartoons.com/rails/active_storage/bg.jpg");
    assert.equal(detail.episodes?.length, 2);
    assert.equal(detail.episodes?.[0]?.season, "1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.numberEpisode, "1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.title, "Piloto");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.link, "/serie/lc--144#s1-e1");
    assert.equal(
      detail.episodes?.[0]?.episodes[0]?.context?.episodePath,
      "/serie/capitulo/8470?t=1",
    );
    assert.equal(detail.episodes?.[1]?.season, "2");

    const missing = await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/lc--99999");
    assert.equal(missing, undefined);
  });

  it("extracts Turboembed HLS candidates via cubeembed resolve + AES-CBC tracking decryption", async () => {
    const fixedNow = Date.UTC(2026, 11, 19, 12, 0, 0);
    const keyHex = buildTurboembedAesKeyHex(fixedNow);
    const ivHex = buildTurboembedAesIvHex("turboembed.com");
    assert.equal(keyHex.length, 32);
    assert.equal(ivHex.length, 32);

    const encryptedSlug = await encryptTurboembedSlug("rb49", "turboembed.com", fixedNow);
    const decryptedSlug = await decryptTurboembedTracking(encryptedSlug, "turboembed.com", fixedNow);
    assert.equal(decryptedSlug, "rb49");

    const encryptedPayload = await encryptTurboembedSlug(
      JSON.stringify({
        stream: {
          tiktok: "https://turboembed.com/e/123/play-tt/master.txt",
          hls: "https://s8.crystalvalleymarketing.site/gcexcooy/play/6rito/master.txt",
        },
      }),
      "turboembed.com",
      fixedNow,
    );

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://cubeembed.rpmvid.com/api/public/resolve")) {
        return new Response(JSON.stringify({ ok: true, url: "https://turboembed.com/rb49" }), {
          status: 200,
        });
      }
      if (url.startsWith("https://turboembed.com/api/stream/tracking?c=")) {
        return new Response(null, {
          status: 204,
          headers: { "x-tracking": encryptedPayload },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const candidates = await extractTurboembedCandidates(
      "https://cubeembed.rpmvid.com/#bfjeqt",
      fakeFetch,
      fixedNow,
    );
    assert.equal(candidates.length, 2);
    assert.equal(
      candidates[0]?.url,
      "https://s8.crystalvalleymarketing.site/gcexcooy/play/6rito/master.txt",
    );
    assert.equal(candidates[0]?.referer, "https://turboembed.com/");
    assert.equal(candidates[0]?.mediaType, "hls");
    assert.equal(candidates[1]?.url, "https://turboembed.com/e/123/play-tt/master.txt");
  });

  it("extracts EmbedOrigin HLS candidates via 2-step #so-play + beat exchange", async () => {
    let beatCalled = false;
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://embedorigin.cc/e/afjyouftcdj5") {
        return new Response(
          `<script id="so-play">${JSON.stringify({ data: { ad: "adTok", view: "viewTok", hls: "", mp4: "" } })}</script>`,
          { status: 200 },
        );
      }
      if (url === "https://embedorigin.cc/app/v1/play/afjyouftcdj5/beat") {
        beatCalled = true;
        return new Response(null, { status: 204 });
      }
      if (url.startsWith("https://embedorigin.cc/e/afjyouftcdj5?ad=adTok")) {
        return new Response(
          `<script id="so-play">${JSON.stringify({ data: { hls: "https://o7.so279tk.cc/file/1/master.m3u8", mp4: "" } })}</script>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const candidates = await extractEmbedOriginCandidates(
      "https://embedorigin.cc/e/afjyouftcdj5",
      fakeFetch,
    );
    assert.equal(beatCalled, true);
    assert.deepEqual(candidates, [
      {
        url: "https://o7.so279tk.cc/file/1/master.m3u8",
        referer: "https://embedorigin.cc/",
        mediaType: "hls",
      },
    ]);
  });

  it("GetUrl resolves via fallback detail lookup, returns proxied HLS with directSegments=false, and maps errors", async () => {
    const serieHtml = `
      <h2 class="subtitulo-serie-seccion">iCarly</h2>
      <a href="/serie/capitulo/8848?t=1">Capitulo 1- Piloto</a>
    `;
    const epHtml = `
      <html><body>
        <iframe src="https://www.youtube.com/embed/trailer"></iframe>
        <iframe src="https://embedorigin.cc/e/afjyouftcdj5"></iframe>
      </body></html>
    `;
    assert.deepEqual(parseLacartoonsEpisodeIframes(epHtml), [
      "https://embedorigin.cc/e/afjyouftcdj5",
    ]);

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://www.lacartoons.com/serie/150") return new Response(serieHtml, { status: 200 });
      if (url === "https://www.lacartoons.com/serie/capitulo/8848?t=1") return new Response(epHtml, { status: 200 });
      if (url === "https://embedorigin.cc/e/afjyouftcdj5") {
        return new Response(
          `<script id="so-play">${JSON.stringify({ data: { hls: "https://o7.so279tk.cc/file/1/master.m3u8" } })}</script>`,
          { status: 200 },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const result = await new GetUrl({
      fetchFn: fakeFetch,
      healthChecker: async () => true,
    }).operation("/serie/lc--150#s1-e1");

    assert.equal(result.directSegments, false);
    assert.equal(result.referer, "https://embedorigin.cc/");
    assert.ok(result.url);
    assert.ok(result.url.startsWith("/api/video/m3u8?url="));
    assert.ok(result.url.includes(encodeURIComponent("https://o7.so279tk.cc/file/1/master.m3u8")));

    await assert.rejects(
      () =>
        new GetUrl({
          fetchFn: (async () => new Response("<html>no iframe</html>", { status: 200 })) as typeof fetch,
        }).operation("/serie/capitulo/8848?t=1"),
      (err: unknown) => err instanceof LacartoonsError && err.statusCode === 404,
    );

    await assert.rejects(
      () =>
        new GetUrl({
          fetchFn: fakeFetch,
          healthChecker: async () => false,
        }).operation("/serie/lc--150#s1-e1"),
      (err: unknown) => err instanceof LacartoonsError && err.statusCode === 422,
    );
  });

  it("sanitizes malformed iframe src attributes and extracts OK.ru HLS (hlsManifestUrl / ondemandHls) plus MP4 fallback", async () => {
    const dirtyEpHtml = `
      <html><body>
        <iframe src="https://ok.ru/videoembed/1392690399817&quot; XSSMARK=&quot;1" allowfullscreen="true"></iframe>
      </body></html>
    `;
    assert.deepEqual(parseLacartoonsEpisodeIframes(dirtyEpHtml), [
      "https://ok.ru/videoembed/1392690399817",
    ]);

    const encodeOkOptions = (metadata: Record<string, unknown>) =>
      JSON.stringify({ flashvars: { metadata: JSON.stringify(metadata) } })
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;");

    const okHtmlPrimary = `<div data-module="OKVideo" data-options="${encodeOkOptions({
      hlsManifestUrl: "https://vd592.okcdn.ru/video.m3u8?cmd=videoPlayerCdn",
      videos: [
        { name: "low", url: "https://vd592.okcdn.ru/?quality=low" },
        { name: "sd", url: "https://vd592.okcdn.ru/?quality=sd" },
      ],
    })}"></div>`;

    const okHtmlOndemandOnly = `<div data-module="OKVideo" data-options="${encodeOkOptions({
      ondemandHls: "https://vd405.okcdn.ru/ondemand/hls4_3403.m3u8",
      videos: [{ name: "low", url: "https://vd405.okcdn.ru/?quality=low" }],
    })}"></div>`;

    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://www.lacartoons.com/serie/capitulo/1?t=1") {
        return new Response(dirtyEpHtml, { status: 200 });
      }
      if (url === "https://www.lacartoons.com/serie/capitulo/747?t=1") {
        return new Response(
          `<html><body><iframe src="https://ok.ru/videoembed/1338665011785"></iframe></body></html>`,
          { status: 200 },
        );
      }
      if (url === "https://ok.ru/videoembed/1392690399817") {
        return new Response(okHtmlPrimary, { status: 200 });
      }
      if (url === "https://ok.ru/videoembed/1338665011785") {
        return new Response(okHtmlOndemandOnly, { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const getUrl = new GetUrl({
      fetchFn: fakeFetch,
      healthChecker: async () => true,
    });

    const resPrimary = await getUrl.operation("/serie/capitulo/1?t=1");
    assert.equal(resPrimary.referer, "https://ok.ru/");
    assert.ok(resPrimary.url?.startsWith("/api/video/m3u8?url="));
    assert.ok(resPrimary.url?.includes(encodeURIComponent("https://vd592.okcdn.ru/video.m3u8?cmd=videoPlayerCdn")));
    assert.ok(resPrimary.fallbackUrl?.startsWith("/api/video?url="));
    assert.ok(resPrimary.fallbackUrl?.includes(encodeURIComponent("https://vd592.okcdn.ru/?quality=sd")));

    const resOndemand = await getUrl.operation("/serie/capitulo/747?t=1");
    assert.ok(resOndemand.url?.includes(encodeURIComponent("https://vd405.okcdn.ru/ondemand/hls4_3403.m3u8")));
    assert.ok(resOndemand.fallbackUrl?.startsWith("/api/video?url="));
  });

  it("wires LACartoons into MovieContextFactory, DriverRegistry, and series-only capabilities", () => {
    const context = MovieContextFactory.driver("lacartoons");
    assert.equal(context.id, "lacartoons");
    assert.equal(context.name, "LACartoons");

    const available = DriverRegistry.getAvailableProviders();
    assert.ok(available.some((p) => p.id === "lacartoons"));

    const infoList = buildProviderInfoList(available);
    const lcInfo = infoList.find((p) => p.id === "lacartoons");
    assert.ok(lcInfo);
    assert.equal(lcInfo.enabled, true);
    assert.equal(lcInfo.supportsMovies, false);
    assert.equal(lcInfo.supportsSeries, true);
  });
});
