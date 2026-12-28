import { MovieContext } from "@/strategies/context";
import {
  DANIMADOS_PROVIDER_ID,
  DANIMADOS_PROVIDER_NAME,
  GetAll,
  GetDetail,
  GetUrl,
} from "@/strategies/danimados/index";
import type { MovieBuilder } from "@/types/movie";

export class DanimadosMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = DANIMADOS_PROVIDER_NAME;
  id: string = DANIMADOS_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      DANIMADOS_PROVIDER_ID,
      DANIMADOS_PROVIDER_NAME,
    );
  }
}
