import { MovieContext } from "@/strategies/context";
import {
  GetAll,
  GetDetail,
  GetUrl,
  PELIPLAYHD_PROVIDER_ID,
  PELIPLAYHD_PROVIDER_NAME,
} from "@/strategies/peliplayhd/index";
import type { MovieBuilder } from "@/types/movie";

export class PeliplayhdMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = PELIPLAYHD_PROVIDER_NAME;
  id: string = PELIPLAYHD_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      PELIPLAYHD_PROVIDER_ID,
      PELIPLAYHD_PROVIDER_NAME,
    );
  }
}
