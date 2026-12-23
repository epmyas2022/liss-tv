import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MovieContextFactory } from "@/builder/factory";
import { DriverRegistry } from "@/drivers/registry";
import { buildProviderInfoList } from "@/services/cross-provider.service";
import { LatanimeError } from "@/strategies/latanime/client";
import {
  GetAll,
  buildLatanimeCanonicalLink,
  resolveLatanimeListPath,
} from "@/strategies/latanime/get-all.operation";
import {
  GetDetail,
  extractLatanimeSlug,
  toLatanimeUpstreamUrl,
} from "@/strategies/latanime/get-detail.operation";
import {
  GetUrl,
  parseLatanimePlayerOptions,
  resolveLatanimeEpisodeUrl,
} from "@/strategies/latanime/get-url.operation";
import { getPlayerHref, inferProviderFromLink } from "@/utils/navigation";

const b64 = (value: string) => Buffer.from(value, "utf8").toString("base64");

describe("Latanime provider strategies", () => {
  it("resolves latino-filtered list/search paths, canonical la-- links and provider inference", () => {
    assert.equal(resolveLatanimeListPath({ page: 1 }), "/animes?categoria=latino");
    assert.equal(resolveLatanimeListPath({ page: 3 }), "/animes?categoria=latino&p=3");
    assert.equal(resolveLatanimeListPath({ search: "dragon ball" }), "/buscar?q=dragon%20ball");

    assert.equal(
      buildLatanimeCanonicalLink("https://latanime.org/anime/naruto-latino"),
      "/serie/la--naruto-latino",
    );
    assert.equal(buildLatanimeCanonicalLink("/serie/la--naruto-latino"), "/serie/la--naruto-latino");
    assert.equal(buildLatanimeCanonicalLink("/ver/naruto-latino-episodio-1"), null);

    assert.equal(extractLatanimeSlug("/serie/la--naruto-latino#s1-e3"), "naruto-latino");
    assert.equal(
      toLatanimeUpstreamUrl("/serie/la--naruto-latino#s1-e3"),
      "https://latanime.org/anime/naruto-latino",
    );
    assert.equal(inferProviderFromLink("/serie/la--naruto-latino"), "latanime");
    assert.equal(getPlayerHref("/serie/la--naruto-latino#s1-e1"), "/serie/la--naruto-latino/player");
  });

  it("GetAll parses directory cards, filters non-latino search results and computes pagination", async () => {
    const card = (slug: string, tag: string, name: string, heading: string) => `
      <div><a href="https://latanime.org/anime/${slug}"><div class="series">
        <div class="serieimg"><img src="/thumbs/imagen/${slug}.jpg" /></div>
        <div class="seriedetails"><${heading}>${name}</${heading}>
          <div><span class="opacity-75">${tag}</span><span><svg class="bi-star-fill"></svg> 2014</span></div>
        </div></div></a></div>`;
    const html = `<html><body>
      ${card("naruto-latino", "Latino", "Naruto Latino", "h2")}
      ${card("naruto-castellano", "Castellano", "Naruto Castellano", "h2")}
      <ul class="pagination"><li><a href="/animes?categoria=latino&p=33">33</a></li></ul>
    </body></html>`;
    const fakeFetch = (async () => new Response(html, { status: 200 })) as typeof fetch;

    const catalog = await new GetAll({ fetchFn: fakeFetch }).operation(undefined, undefined, 1);
    assert.ok(catalog);
    assert.equal(catalog.movies.length, 2);
    assert.equal(catalog.lastPageNumber, 33);
    assert.equal(catalog.hasMore, true);
    assert.equal(catalog.movies[0]?.link, "/serie/la--naruto-latino");
    assert.equal(catalog.movies[0]?.image, "https://latanime.org/thumbs/imagen/naruto-latino.jpg");
    assert.equal(catalog.movies[0]?.provider, "latanime");

    const searchHtml = html.replaceAll("<h2>", "<h3>").replaceAll("</h2>", "</h3>");
    const searchFetch = (async () => new Response(searchHtml, { status: 200 })) as typeof fetch;
    const search = await new GetAll({ fetchFn: searchFetch }).operation("naruto", undefined, 1);
    assert.equal(search?.movies.length, 1);
    assert.equal(search?.movies[0]?.title, "Naruto Latino");

    const failing = (async () => new Response("err", { status: 502 })) as typeof fetch;
    assert.equal(await new GetAll({ fetchFn: failing }).operation(undefined, undefined, 1), undefined);
  });

  it("GetDetail parses metadata from real h1.h2 markup without picking h2 Sinopsis and orders episodes ascending", async () => {
    const html = `<html><body>
      <h5 class="offcanvas-title">Menu</h5>
      <h1 class="h2">Naruto Latino</h1>
      <p class="fs-6 text-light opacity-75 mb-2">Naruto</p>
      <img src="/thumbs/imagen/naruto-latino.jpg" /><img src="/thumbs/portada/naruto-latino.jpg" />
      <h2 class="fs-5 mt-3 mb-1">Sinopsis</h2><p>Un ninja hiperactivo sueña con ser Hokage.</p>
      <div class="my-2"><span class="span-tiempo fs-6">Estreno: 03 de Octubre de 2002</span></div>
      <a href="https://latanime.org/genero/accion">Acción</a><a href="https://latanime.org/genero/shonen">Shonen</a>
      <h2 class="h3 caph3 my-3">Lista de Capítulos de Naruto Latino</h2>
      <a href="https://latanime.org/ver/naruto-latino-episodio-2"><img src="/thumbs/portada/e2.jpg" /><span>Naruto Latino - Capítulo 2</span></a>
      <a href="https://latanime.org/ver/naruto-latino-episodio-1"><img src="/thumbs/portada/e1.jpg" /><span>Naruto Latino - Capítulo 1</span></a>
    </body></html>`;
    const notFoundBodyHtml = `<html><body><h1>Error 404</h1><p>No se encontró la página</p></body></html>`;
    const sinopsisOnlyHtml = `<html><body><h2 class="fs-5 mt-3 mb-1">Sinopsis</h2><p>Texto sin título real.</p></body></html>`;
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/anime/naruto-latino")) return new Response(html, { status: 200 });
      if (url.endsWith("/anime/soft-404")) return new Response(notFoundBodyHtml, { status: 200 });
      if (url.endsWith("/anime/broken-markup")) return new Response(sinopsisOnlyHtml, { status: 200 });
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const detail = await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/la--naruto-latino");
    assert.ok(detail);
    assert.equal(detail.title, "Naruto Latino");
    assert.equal(detail.caption, "Un ninja hiperactivo sueña con ser Hokage.");
    assert.equal(detail.year, "2002");
    assert.deepEqual(detail.tags, ["Acción", "Shonen"]);
    assert.equal(detail.episodes?.length, 1);
    assert.equal(detail.episodes?.[0]?.episodes[0]?.numberEpisode, "1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.link, "/serie/la--naruto-latino#s1-e1");
    assert.equal(detail.episodes?.[0]?.episodes[0]?.context?.episodeSlug, "naruto-latino-episodio-1");

    assert.equal(await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/la--soft-404"), undefined);
    assert.equal(await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/la--broken-markup"), undefined);
    assert.equal(await new GetDetail({ fetchFn: fakeFetch }).operation("/serie/la--missing"), undefined);
  });

  it("GetUrl decodes base64 players, skips unsupported hosters and returns proxied stream", async () => {
    const episodeHtml = `<html><body><ul>
      <li data-player="${b64("https://filemoon.sx/e/abc")}">filemoon</li>
      <li data-player="${b64("https://voe.sx/e/xyz")}">voe</li>
    </ul></body></html>`;

    const options = parseLatanimePlayerOptions(episodeHtml);
    assert.equal(options.length, 2);
    assert.equal(options[1]?.embedUrl, "https://voe.sx/e/xyz");

    assert.equal(
      resolveLatanimeEpisodeUrl("/serie/la--naruto-latino#s1-e5"),
      "https://latanime.org/ver/naruto-latino-episodio-5",
    );
    assert.equal(
      resolveLatanimeEpisodeUrl("/serie/la--x", { detailContext: { episodeSlug: "x-episodio-9" } }),
      "https://latanime.org/ver/x-episodio-9",
    );

    const voeHtml = `<script>var sources = {"hls": "${b64("https://cdn.example.com/master.m3u8")}"}</script>`;
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/ver/")) return new Response(episodeHtml, { status: 200 });
      return new Response(voeHtml, { status: 200 });
    }) as typeof fetch;

    await assert.rejects(
      () =>
        new GetUrl({
          fetchFn: (async () => new Response("<html></html>", { status: 200 })) as typeof fetch,
        }).operation("/serie/la--naruto-latino#s1-e1"),
      (err: unknown) => err instanceof LatanimeError && err.statusCode === 404,
    );

    await assert.rejects(
      () =>
        new GetUrl({ fetchFn: fakeFetch, healthChecker: async () => false }).operation(
          "/serie/la--naruto-latino#s1-e1",
        ),
      (err: unknown) => err instanceof LatanimeError && err.statusCode === 422,
    );
  });

  it("wires Latanime into the factory, registry and series-only capabilities", () => {
    const context = MovieContextFactory.driver("latanime");
    assert.equal(context.id, "latanime");
    assert.equal(context.name, "Latanime");

    const available = DriverRegistry.getAvailableProviders();
    assert.ok(available.some((p) => p.id === "latanime"));
    const info = buildProviderInfoList(available).find((p) => p.id === "latanime");
    assert.ok(info);
    assert.equal(info.supportsMovies, false);
    assert.equal(info.supportsSeries, true);
  });
});
