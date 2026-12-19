import { MovieContext } from "@/strategies/context";
import {
  GetAll,
  GetDetail,
  GetUrl,
  SERIESFLIX_PROVIDER_ID,
  SERIESFLIX_PROVIDER_NAME,
} from "@/strategies/seriesflix/index";
import type { MovieBuilder } from "@/types/movie";

export class SeriesflixMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = SERIESFLIX_PROVIDER_NAME;
  id: string = SERIESFLIX_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      SERIESFLIX_PROVIDER_ID,
      SERIESFLIX_PROVIDER_NAME,
    );
  }
}
