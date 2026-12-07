import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HOSTER_EXTRACTORS,
  DroploadExtractor,
  SupervideoExtractor,
  extractDroploadM3u8,
  extractSupervideoM3u8,
} from "../../../strategies/_shared/extractors/index.ts";

function buildPackedScript(fileUrl: string): string {
  // Encodes: jwplayer("vplayer").setup({sources:[{file:"<fileUrl>"}]});
  // Using base-10 Dean Edwards payload where token 0 = fileUrl
  const escaped = fileUrl.replace(/'/g, "\\'");
  return `<script>eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('1("2").3({4:[{5:"0"}]});',10,6,'${escaped}|jwplayer|vplayer|setup|sources|file'.split('|'),0,{}))</script>`;
}

test("DroploadExtractor matches dropload/dr0pstream/dropcdn hosts with priority 4", () => {
  const extractor = new DroploadExtractor();
  assert.equal(extractor.name, "dropload");
  assert.equal(extractor.priority, 4);
  assert.equal(extractor.canHandle("dropload.io"), true);
  assert.equal(extractor.canHandle("unknown", "https://dr0pstream.com/e/abc123"), true);
  assert.equal(extractor.canHandle("mirror", "https://r1.dropcdn.io/hls2/m.m3u8"), true);
  assert.equal(extractor.canHandle("voe.sx", "https://voe.sx/e/abc"), false);
  assert.equal(extractor.canHandle("doodstream.com", "https://doodstream.com/e/abc"), false);
});

test("SupervideoExtractor matches supervideo/superplayer/supercdn hosts with priority 5", () => {
  const extractor = new SupervideoExtractor();
  assert.equal(extractor.name, "supervideo");
  assert.equal(extractor.priority, 5);
  assert.equal(extractor.canHandle("supervideo.tv"), true);
  assert.equal(extractor.canHandle("unknown", "https://superplayer.ws/e/xyz789"), true);
  assert.equal(extractor.canHandle("mirror", "https://srv2.supercdn.ws/hls2/m.m3u8"), true);
  assert.equal(extractor.canHandle("streamwish.to", "https://streamwish.to/e/abc"), false);
});

test("extractDroploadM3u8 unpacks Dean Edwards payload and forwards Referer header", async () => {
  const expected = "https://r1.dropcdn.io/hls2/03/00016/abc_o/master.m3u8?t=tok123";
  let capturedReferer: string | undefined;

  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string> | undefined;
    capturedReferer = headers?.Referer;
    return new Response(buildPackedScript(expected), { status: 200 });
  }) as typeof fetch;

  const url = await extractDroploadM3u8("https://dr0pstream.com/e/abc", {
    referer: "https://playlatinsrc.co/",
    fetchFn: mockFetch,
  });

  assert.equal(url, expected);
  assert.equal(capturedReferer, "https://playlatinsrc.co/");
});

test("extractDroploadM3u8 falls back to direct m3u8 URL when HTML is not packed", async () => {
  const expected = "https://r1.dropcdn.io/hls2/01/00001/raw_o/master.m3u8?t=raw";
  const mockFetch = (async () =>
    new Response(`<script>var config={file:"${expected}"};</script>`, {
      status: 200,
    })) as typeof fetch;

  const url = await extractDroploadM3u8("https://dr0pstream.com/e/raw", {
    fetchFn: mockFetch,
  });

  assert.equal(url, expected);
});

test("extractSupervideoM3u8 unpacks Dean Edwards payload to HLS master manifest", async () => {
  const expected = "https://srv2.supercdn.ws/hls2/03/00016/abc_o/master.m3u8?t=svtok";
  const mockFetch = (async () =>
    new Response(buildPackedScript(expected), { status: 200 })) as typeof fetch;

  const url = await extractSupervideoM3u8("https://superplayer.ws/e/abc", {
    referer: "https://playlatinsrc.co/",
    fetchFn: mockFetch,
  });

  assert.equal(url, expected);
});

test("DroploadExtractor and SupervideoExtractor scan past earlier decoy packed scripts to unpack player m3u8", async () => {
  const decoyPacked =
    `<script>eval(function(p,a,c,k,e,d){while(c--)if(k[c])p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c]);return p}('0.1="2";',10,3,'window|adblock|false'.split('|'),0,{}))</script>`;
  const droploadUrl = "https://r1.dropcdn.io/hls2/03/00016/second_o/master.m3u8?t=ok";
  const supervideoUrl = "https://srv2.supercdn.ws/hls2/03/00016/second_o/master.m3u8?t=ok";

  const dl = await extractDroploadM3u8("https://dr0pstream.com/e/second", {
    fetchFn: (async () =>
      new Response(`${decoyPacked}\n${buildPackedScript(droploadUrl)}`, {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(dl, droploadUrl);

  const sv = await extractSupervideoM3u8("https://superplayer.ws/e/second", {
    fetchFn: (async () =>
      new Response(`${decoyPacked}\n${buildPackedScript(supervideoUrl)}`, {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(sv, supervideoUrl);
});

test("DroploadExtractor and SupervideoExtractor return null on dead CDNs, aviso.mp4, HTTP errors, and network failures", async () => {
  const deadEmbed = await extractDroploadM3u8("https://radiantgroveproduction.cfd/e/abc", {
    fetchFn: (async () => {
      throw new Error("should not fetch dead CDN");
    }) as typeof fetch,
  });
  assert.equal(deadEmbed, null);

  const avisoFetch = (async () =>
    new Response(buildPackedScript("https://r1.dropcdn.io/aviso.mp4"), {
      status: 200,
    })) as typeof fetch;
  assert.equal(
    await extractDroploadM3u8("https://dr0pstream.com/e/takedown", { fetchFn: avisoFetch }),
    null,
  );
  assert.equal(
    await extractSupervideoM3u8("https://superplayer.ws/e/takedown", { fetchFn: avisoFetch }),
    null,
  );

  const errorFetch = (async () => new Response("Not Found", { status: 404 })) as typeof fetch;
  assert.equal(
    await extractDroploadM3u8("https://dr0pstream.com/e/missing", { fetchFn: errorFetch }),
    null,
  );
  assert.equal(
    await extractSupervideoM3u8("https://superplayer.ws/e/missing", { fetchFn: errorFetch }),
    null,
  );

  const throwingFetch = (async () => {
    throw new Error("ECONNRESET");
  }) as typeof fetch;
  assert.equal(
    await extractDroploadM3u8("https://dr0pstream.com/e/err", { fetchFn: throwingFetch }),
    null,
  );
  assert.equal(
    await extractSupervideoM3u8("https://superplayer.ws/e/err", { fetchFn: throwingFetch }),
    null,
  );
});

test("DEFAULT_HOSTER_EXTRACTORS remains unchanged for existing providers", () => {
  assert.deepEqual(
    DEFAULT_HOSTER_EXTRACTORS.map((e) => e.name),
    ["vimeos", "streamwish", "voe", "vidhide"],
  );
});
