import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseM3u } from "@/lib/live-tv/parser";
import { serializeM3u } from "@/lib/live-tv/serializer";

describe("serializeM3u", () => {
  it("round-trips metadata, logos, groups, and #EXTVLCOPT headers cleanly", () => {
    const entries = parseM3u(
      [
        "#EXTM3U",
        '#EXTINF:-1 tvg-id="espn" tvg-name="ESPN" tvg-logo="https://img.example/espn.png" group-title="Deportes",ESPN HD',
        "#EXTVLCOPT:http-user-agent=VLC/3.0",
        "#EXTVLCOPT:http-referrer=https://origin.example/",
        "https://live.example/espn.m3u8",
        '#EXTINF:-1 group-title="General",Simple Channel',
        "https://live.example/simple.m3u8",
      ].join("\n"),
    );

    const output = serializeM3u(entries);
    assert.ok(output.startsWith("#EXTM3U\n"));
    const reparsed = parseM3u(output);
    assert.deepEqual(reparsed, entries);
  });
});
