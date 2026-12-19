import { MovieContext } from "@/strategies/context";
import {
  GetAll,
  GetDetail,
  GetUrl,
  PELISFORTE_PROVIDER_ID,
  PELISFORTE_PROVIDER_NAME,
} from "@/strategies/pelisforte/index";
import type { MovieBuilder } from "@/types/movie";

export class PelisforteMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = PELISFORTE_PROVIDER_NAME;
  id: string = PELISFORTE_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      PELISFORTE_PROVIDER_ID,
      PELISFORTE_PROVIDER_NAME,
    );
  }
}
