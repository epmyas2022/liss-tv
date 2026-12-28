import { MovieContext } from "@/strategies/context";
import {
  RETROTVE_PROVIDER_ID,
  RETROTVE_PROVIDER_NAME,
  GetAll,
  GetDetail,
  GetUrl,
} from "@/strategies/retrotve/index";
import type { MovieBuilder } from "@/types/movie";

export class RetrotveMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = RETROTVE_PROVIDER_NAME;
  id: string = RETROTVE_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      RETROTVE_PROVIDER_ID,
      RETROTVE_PROVIDER_NAME,
    );
  }
}
