import { MovieContext } from "@/strategies/context";
import { SoloLatinoMovieBuilder } from "./solo-latino.build";
import { GnulaMovieBuilder } from "./gnula.build";
import { SerieslanMovieBuilder } from "./serieslan.build";
import { MegadedeMovieBuilder } from "./megadede.build";
import { SeriesmetroMovieBuilder } from "./seriesmetro.build";
import { CinecalidadMovieBuilder } from "./cinecalidad.build";
import { PelismartMovieBuilder } from "./pelismart.build";
import { CineHdPlusMovieBuilder } from "./cinehdplus.build";
import { Pelis182MovieBuilder } from "./pelis182.build";
import type { MovieBuilder } from "@/types/movie";

export class MovieContextFactory {
  private static providers: { [key: string]: MovieBuilder<MovieContext> } = {
    "solo-latino": new SoloLatinoMovieBuilder(),
    gnula: new GnulaMovieBuilder(),
    serieslan: new SerieslanMovieBuilder(),
    megadede: new MegadedeMovieBuilder(),
    seriesmetro: new SeriesmetroMovieBuilder(),
    cinecalidad: new CinecalidadMovieBuilder(),
    pelismart: new PelismartMovieBuilder(),
    cinehdplus: new CineHdPlusMovieBuilder(),
    pelis182: new Pelis182MovieBuilder(),
  };

  private constructor() {}

  static createSoloLatinoContext(): MovieContext {
    return new SoloLatinoMovieBuilder().build();
  }

  static createGnulaContext(): MovieContext {
    return new GnulaMovieBuilder().build();
  }

  static createSerieslanContext(): MovieContext {
    return new SerieslanMovieBuilder().build();
  }

  static createMegadedeContext(): MovieContext {
    return new MegadedeMovieBuilder().build();
  }

  static createSeriesmetroContext(): MovieContext {
    return new SeriesmetroMovieBuilder().build();
  }

  static createCinecalidadContext(): MovieContext {
    return new CinecalidadMovieBuilder().build();
  }

  static createPelismartContext(): MovieContext {
    return new PelismartMovieBuilder().build();
  }

  static createCineHdPlusContext(): MovieContext {
    return new CineHdPlusMovieBuilder().build();
  }

  static createPelis182Context(): MovieContext {
    return new Pelis182MovieBuilder().build();
  }

  static driver(
    name:
      | "solo-latino"
      | "gnula"
      | "serieslan"
      | "megadede"
      | "seriesmetro"
      | "cinecalidad"
      | "pelismart"
      | "cinehdplus"
      | "pelis182",
  ): MovieContext {
    const builder = MovieContextFactory.providers[name];

    if (!builder) {
      throw new Error(`No builder found for provider: ${name}`);
    }

    return builder.build();
  }
}
