import { MovieContext } from "@/strategies/context";
import {
  GetAll,
  GetDetail,
  GetUrl,
  LACARTOONS_PROVIDER_ID,
  LACARTOONS_PROVIDER_NAME,
} from "@/strategies/lacartoons/index";
import type { MovieBuilder } from "@/types/movie";

export class LacartoonsMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = LACARTOONS_PROVIDER_NAME;
  id: string = LACARTOONS_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      LACARTOONS_PROVIDER_ID,
      LACARTOONS_PROVIDER_NAME,
    );
  }
}
