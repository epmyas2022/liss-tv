import { MovieContext } from "@/strategies/context";
import { SoloLatinoMovieBuilder } from "./solo-latino.build";
import { GnulaMovieBuilder } from "./gnula.build";
import { SerieslanMovieBuilder } from "./serieslan.build";
import { MegadedeMovieBuilder } from "./megadede.build";
import { SeriesmetroMovieBuilder } from "./seriesmetro.build";
import { CinecalidadMovieBuilder } from "./cinecalidad.build";
import { PelismartMovieBuilder } from "./pelismart.build";
import { Pelis182MovieBuilder } from "./pelis182.build";
import { PoseidonHdMovieBuilder } from "./poseidonhd.build";
import { PelisforteMovieBuilder } from "./pelisforte.build";
import { SeriesflixMovieBuilder } from "./seriesflix.build";
import { LacartoonsMovieBuilder } from "./lacartoons.build";
import { LatanimeMovieBuilder } from "./latanime.build";
import { Cuevana3MovieBuilder } from "./cuevana3.build";
import { RetrotveMovieBuilder } from "./retrotve.build";
import { PeliplayhdMovieBuilder } from "./peliplayhd.build";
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
    pelis182: new Pelis182MovieBuilder(),
    poseidonhd: new PoseidonHdMovieBuilder(),
    pelisforte: new PelisforteMovieBuilder(),
    seriesflix: new SeriesflixMovieBuilder(),
    lacartoons: new LacartoonsMovieBuilder(),
    latanime: new LatanimeMovieBuilder(),
    cuevana3: new Cuevana3MovieBuilder(),
    retrotve: new RetrotveMovieBuilder(),
    peliplayhd: new PeliplayhdMovieBuilder(),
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

  static createPelis182Context(): MovieContext {
    return new Pelis182MovieBuilder().build();
  }

  static createPoseidonHdContext(): MovieContext {
    return new PoseidonHdMovieBuilder().build();
  }

  static createPelisforteContext(): MovieContext {
    return new PelisforteMovieBuilder().build();
  }

  static createSeriesflixContext(): MovieContext {
    return new SeriesflixMovieBuilder().build();
  }

  static createLacartoonsContext(): MovieContext {
    return new LacartoonsMovieBuilder().build();
  }

  static createLatanimeContext(): MovieContext {
    return new LatanimeMovieBuilder().build();
  }

  static createRetrotveContext(): MovieContext {
    return new RetrotveMovieBuilder().build();
  }

  static createPeliplayhdContext(): MovieContext {
    return new PeliplayhdMovieBuilder().build();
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
      | "pelis182"
      | "poseidonhd"
      | "pelisforte"
      | "seriesflix"
      | "lacartoons"
      | "latanime"
      | "cuevana3"
      | "retrotve"
      | "peliplayhd",
  ): MovieContext {
    const builder = MovieContextFactory.providers[name];

    if (!builder) {
      throw new Error(`No builder found for provider: ${name}`);
    }

    return builder.build();
  }
}
