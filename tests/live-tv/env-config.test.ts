import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseLivePlaylistsEnv } from "@/lib/live-tv/env-config";

describe("parseLivePlaylistsEnv", () => {
  it("returns empty array for missing or blank env", () => {
    assert.deepEqual(parseLivePlaylistsEnv(undefined), []);
    assert.deepEqual(parseLivePlaylistsEnv("   "), []);
  });

  it("parses single bare URL and single local path", () => {
    const singleUrl = parseLivePlaylistsEnv("https://example.com/canales.m3u");
    assert.equal(singleUrl.length, 1);
    assert.equal(singleUrl[0].id, "principal");
    assert.equal(singleUrl[0].source, "https://example.com/canales.m3u");

    const singleFile = parseLivePlaylistsEnv("./data/canales.m3u");
    assert.equal(singleFile.length, 1);
    assert.equal(singleFile[0].source, "./data/canales.m3u");
  });

  it("parses semicolon-separated named entries even when URLs contain commas and equals signs", () => {
    const raw =
      "Latam=https://host.example/list.m3u?tags=a,b&k=1;Deportes=./data/deportes.m3u";
    const entries = parseLivePlaylistsEnv(raw);
    assert.equal(entries.length, 2);
    assert.equal(entries[0].name, "Latam");
    assert.equal(entries[0].source, "https://host.example/list.m3u?tags=a,b&k=1");
    assert.equal(entries[1].name, "Deportes");
    assert.equal(entries[1].source, "./data/deportes.m3u");
  });

  it("supports accented Spanish labels and safe comma separation without breaking query commas", () => {
    const raw =
      "Películas=https://host.example/list.m3u?tags=1,2,Música=./data/musica.m3u,https://other.example/live.m3u";
    const entries = parseLivePlaylistsEnv(raw);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].name, "Películas");
    assert.equal(entries[0].id, "peliculas");
    assert.equal(entries[0].source, "https://host.example/list.m3u?tags=1,2");
    assert.equal(entries[1].name, "Música");
    assert.equal(entries[1].source, "./data/musica.m3u");
    assert.equal(entries[2].source, "https://other.example/live.m3u");
  });

  it("parses JSON array format and ensures unique ids", () => {
    const raw = JSON.stringify([
      { id: "main", name: "Principal", source: "https://example.com/a.m3u" },
      { name: "Extra", source: "./b.m3u" },
      { id: "main", name: "Principal 2", source: "./c.m3u" },
    ]);
    const entries = parseLivePlaylistsEnv(raw);
    assert.equal(entries.length, 3);
    assert.equal(entries[0].id, "main");
    assert.equal(entries[1].source, "./b.m3u");
    assert.notEqual(entries[2].id, "main");
  });
});
