import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatEpisodeNumber,
  formatSeasonLabel,
} from "@/utils/episode-format";

describe("episode-format", () => {
  it("extracts episode number from SxEE format without concatenating season and episode", () => {
    assert.equal(formatEpisodeNumber({ numberEpisode: "1x01", link: "/serie/tmdb--1#s1-e1" }), "01");
    assert.equal(formatEpisodeNumber({ numberEpisode: "1x02", link: "/serie/tmdb--1#s1-e2" }), "02");
    assert.equal(formatEpisodeNumber({ numberEpisode: "2x14", link: "/serie/tmdb--1#s2-e14" }), "14");
    assert.equal(formatEpisodeNumber({ numberEpisode: "10x03", link: "/serie/tmdb--1#s10-e3" }), "03");
  });

  it("extracts episode number from context.episode, SxxExx, plain numbers, hash links, or fallback index", () => {
    assert.equal(
      formatEpisodeNumber({ numberEpisode: "1x09", context: { season: 1, episode: 9 }, link: "/serie/x" }),
      "09",
    );
    assert.equal(formatEpisodeNumber({ numberEpisode: "S02E05", link: "/serie/x" }), "05");
    assert.equal(formatEpisodeNumber({ numberEpisode: "7", link: "/serie/x" }), "07");
    assert.equal(formatEpisodeNumber({ numberEpisode: "Episodio 12", link: "/serie/x" }), "12");
    assert.equal(formatEpisodeNumber({ numberEpisode: "", link: "/serie/x#s3-e4" }), "04");
    assert.equal(formatEpisodeNumber({ numberEpisode: "", link: "/serie/x" }, 2), "03");
  });

  it("formats season labels without duplicating Temporada prefix", () => {
    assert.equal(formatSeasonLabel("1"), "Temporada 1");
    assert.equal(formatSeasonLabel("Temporada 1"), "Temporada 1");
    assert.equal(formatSeasonLabel("  temporada  3 "), "Temporada 3");
    assert.equal(formatSeasonLabel("Season 2"), "Temporada 2");
    assert.equal(formatSeasonLabel("Especiales"), "Especiales");
    assert.equal(formatSeasonLabel("Libro 1: Agua"), "Libro 1: Agua");
    assert.equal(formatSeasonLabel("", 1), "Temporada 2");
  });
});
