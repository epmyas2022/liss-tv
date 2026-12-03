import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseM3u } from "@/lib/live-tv/parser";

describe("parseM3u", () => {
  it("parses #EXTINF attributes, #EXTGRP fallback, #EXTVLCOPT headers, and repairs mojibake", () => {
    const sample = [
      "#EXTM3U",
      '#EXTINF:-1 tvg-id="f24" tvg-logo="https://cdn.example/f24.svg" group-title="EspaÃ±a",France 24, ES',
      "#EXTVLCOPT:http-user-agent=CustomUA/1.0",
      "#EXTVLCOPT:http-referrer=https://ref.example/",
      "#EXTVLCOPT:http-origin=https://origin.example",
      "https://live.example/f24.m3u8",
      "#EXTINF:0,Canal Sin Grupo",
      "#EXTGRP:PelÃ­culas",
      "http://10.0.0.1:8000/play/a1.m3u8",
      '#EXTINF:0 group-title="-",Dash Group',
      "http://10.0.0.1:8000/play/a2.m3u8",
    ].join("\r\n");

    const entries = parseM3u(sample);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].name, "France 24, ES");
    assert.equal(entries[0].group, "España");
    assert.equal(entries[0].logo, "https://cdn.example/f24.svg");
    assert.equal(entries[0].tvgId, "f24");
    assert.deepEqual(entries[0].headers, {
      userAgent: "CustomUA/1.0",
      referer: "https://ref.example/",
      origin: "https://origin.example",
    });
    assert.equal(entries[1].group, "Películas");
    assert.equal(entries[2].group, "General");
  });

  it("deduplicates identical stream URLs, strips BOM, and ignores non-http entries", () => {
    const sample = [
      "\uFEFF#EXTM3U",
      "# === SECTION COMMENT ===",
      '#EXTINF:0 group-title="Deportes",ESPN',
      "https://live.example/espn.m3u8",
      '#EXTINF:0 group-title="Deportes",ESPN Dup',
      "https://live.example/espn.m3u8",
      '#EXTINF:0 group-title="Other",Invalid',
      "rtmp://legacy.example/live",
      '#EXTINF:0 group-title="General",No Logo Bad URL',
      "not-a-url",
    ].join("\n");

    const entries = parseM3u(sample);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].name, "ESPN");
  });
});
