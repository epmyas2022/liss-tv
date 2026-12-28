import { MovieContext } from "@/strategies/context";
import { GnulaMovieBuilder } from "./gnula.build";
import { Pelis182MovieBuilder } from "./pelis182.build";
import { PoseidonHdMovieBuilder } from "./poseidonhd.build";
import { SeriesflixMovieBuilder } from "./seriesflix.build";
import { LacartoonsMovieBuilder } from "./lacartoons.build";
import { LatanimeMovieBuilder } from "./latanime.build";
import { PeliplayhdMovieBuilder } from "./peliplayhd.build";
import { DanimadosMovieBuilder } from "./danimados.build";
import type { MovieBuilder } from "@/types/movie";

export class MovieContextFactory {
  private static providers: { [key: string]: MovieBuilder<MovieContext> } = {
    gnula: new GnulaMovieBuilder(),
    pelis182: new Pelis182MovieBuilder(),
    poseidonhd: new PoseidonHdMovieBuilder(),
    seriesflix: new SeriesflixMovieBuilder(),
    lacartoons: new LacartoonsMovieBuilder(),
    latanime: new LatanimeMovieBuilder(),
    peliplayhd: new PeliplayhdMovieBuilder(),
    danimados: new DanimadosMovieBuilder(),
  };

  private constructor() {}

  static createGnulaContext(): MovieContext {
    return new GnulaMovieBuilder().build();
  }

  static createPelis182Context(): MovieContext {
    return new Pelis182MovieBuilder().build();
  }

  static createPoseidonHdContext(): MovieContext {
    return new PoseidonHdMovieBuilder().build();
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

  static createPeliplayhdContext(): MovieContext {
    return new PeliplayhdMovieBuilder().build();
  }

  static createDanimadosContext(): MovieContext {
    return new DanimadosMovieBuilder().build();
  }

  static driver(
    name:
      | "gnula"
      | "pelis182"
      | "poseidonhd"
      | "seriesflix"
      | "lacartoons"
      | "latanime"
      | "peliplayhd"
      | "danimados",
  ): MovieContext {
    const builder = MovieContextFactory.providers[name];

    if (!builder) {
      throw new Error(`No builder found for provider: ${name}`);
    }

    return builder.build();
  }
}
