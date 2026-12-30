import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  DroploadExtractor,
  SupervideoExtractor,
  extractDroploadM3u8,
  extractSupervideoM3u8,
} from "@/strategies/_shared/extractors/index";

function buildPackedJwPlayerHtml(streamUrl: string): string {
  const urlObj = new URL(streamUrl);
  const host = urlObj.hostname;
  const pathParts = urlObj.pathname.split("/").filter(Boolean);
  const token = urlObj.searchParams.get("t") ?? "tok123";
  // Real-shaped Dean Edwards P.A.C.K.E.R. payload mirroring dr0pstream.com / superplayer.ws
  const template = `jwplayer("vplayer").setup({sources:[{file:"https://0/1/2?t=3"}]});`;
  const dict = [host, pathParts.slice(0, -1).join("/"), pathParts[pathParts.length - 1], token].join("|");
  const packed = `eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('${template}',10,4,'${dict}'.split('|'),0,{}))`;
  return `<!DOCTYPE html><html><body><script>${packed}</script></body></html>`;
}

describe("Shared DroploadExtractor and SupervideoExtractor", () => {
  it("matches Dropload and Supervideo domains and includes them in DEFAULT_HOSTER_EXTRACTORS", () => {
    const dropload = new DroploadExtractor();
    const supervideo = new SupervideoExtractor();

    assert.equal(dropload.name, "dropload");
    assert.equal(dropload.priority, 4);
    assert.equal(dropload.canHandle("dropload.io", ""), true);
    assert.equal(dropload.canHandle("", "https://dr0pstream.com/e/8eod8xa05lr3"), true);
    assert.equal(dropload.canHandle("", "https://r1.dropcdn.io/hls2/master.m3u8"), true);
    assert.equal(dropload.canHandle("voe", "https://voe.sx/e/abc"), false);

    assert.equal(supervideo.name, "supervideo");
    assert.equal(supervideo.priority, 5);
    assert.equal(supervideo.canHandle("supervideo.tv", ""), true);
    assert.equal(supervideo.canHandle("", "https://superplayer.ws/e/gfj9a2xb43a8"), true);
    assert.equal(supervideo.canHandle("", "https://srv2.supercdn.ws/hls2/master.m3u8"), true);
    assert.equal(supervideo.canHandle("streamwish", "https://hglink.to/e/abc"), false);

    assert.deepEqual(
      DEFAULT_HOSTER_EXTRACTORS.map((ext) => ext.name),
      [
        "vidara",
        "fastream",
        "streamwish",
        "doodstream",
        "voe",
        "vidhide",
        "dropload",
        "supervideo",
        "vimeos",
        "okru",
        "mediafire",
      ],
    );
  });

  it("unpacks Dean Edwards payload in DroploadExtractor and forwards Referer and Chrome/124 User-Agent", async () => {
    let capturedHeaders: Record<string, string> | undefined;
    const expectedM3u8 = "https://r1.dropcdn.io/hls2/01/00040/8eod8xa05lr3_n/master.m3u8?t=tokDrop";
    const mockFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = init?.headers as Record<string, string>;
      return new Response(buildPackedJwPlayerHtml(expectedM3u8), { status: 200 });
    }) as typeof fetch;

    const extracted = await extractDroploadM3u8("https://dr0pstream.com/e/8eod8xa05lr3", {
      referer: "https://playlatinsrc.co/",
      fetchFn: mockFetch,
    });

    assert.equal(extracted, expectedM3u8);
    assert.equal(capturedHeaders?.Referer, "https://playlatinsrc.co/");
    assert.equal(
      capturedHeaders?.["User-Agent"],
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    );
  });

  it("falls back to direct unpacked .m3u8 in raw HTML and unpacks Supervideo payloads", async () => {
    const rawHtml = `<html><script>jwplayer("v").setup({sources:[{file:"https://r2.dropcdn.io/hls2/direct/master.m3u8?t=raw"}]});</script></html>`;
    const fromRaw = await new DroploadExtractor().extract("https://dr0pstream.com/e/raw1", {
      fetchFn: (async () => new Response(rawHtml, { status: 200 })) as typeof fetch,
    });
    assert.equal(fromRaw, "https://r2.dropcdn.io/hls2/direct/master.m3u8?t=raw");

    const expectedSuper = "https://srv2.supercdn.ws/hls2/03/00016/gfj9a2xb43a8_o/master.m3u8?t=tokSuper";
    const fromSuper = await extractSupervideoM3u8("https://superplayer.ws/e/gfj9a2xb43a8", {
      referer: "https://playlatinsrc.co/",
      fetchFn: (async () => new Response(buildPackedJwPlayerHtml(expectedSuper), { status: 200 })) as typeof fetch,
    });
    assert.equal(fromSuper, expectedSuper);
  });

  it("returns null for dead CDNs, aviso.mp4 takedown videos, HTTP errors, and thrown network errors", async () => {
    const deadEmbed = await extractDroploadM3u8("https://radiantgroveproduction.cfd/e/abc", {
      fetchFn: (async () => {
        throw new Error("should not fetch dead CDN");
      }) as typeof fetch,
    });
    assert.equal(deadEmbed, null);

    const avisoHtml = `<script>jwplayer("v").setup({sources:[{file:"https://dr0pstream.com/static/aviso.mp4"}]});</script>`;
    const fromAviso = await extractDroploadM3u8("https://dr0pstream.com/e/deleted", {
      fetchFn: (async () => new Response(avisoHtml, { status: 200 })) as typeof fetch,
    });
    assert.equal(fromAviso, null);

    const from404 = await extractSupervideoM3u8("https://superplayer.ws/e/missing", {
      fetchFn: (async () => new Response("Not found", { status: 404 })) as typeof fetch,
    });
    assert.equal(from404, null);

    const fromThrow = await extractSupervideoM3u8("https://superplayer.ws/e/offline", {
      fetchFn: (async () => {
        throw new Error("ECONNRESET");
      }) as typeof fetch,
    });
    assert.equal(fromThrow, null);
  });
});
