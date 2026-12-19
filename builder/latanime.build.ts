import { MovieContext } from "@/strategies/context";
import {
  GetAll,
  GetDetail,
  GetUrl,
  LATANIME_PROVIDER_ID,
  LATANIME_PROVIDER_NAME,
} from "@/strategies/latanime/index";
import type { MovieBuilder } from "@/types/movie";

export class LatanimeMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = LATANIME_PROVIDER_NAME;
  id: string = LATANIME_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      LATANIME_PROVIDER_ID,
      LATANIME_PROVIDER_NAME,
    );
  }
}
