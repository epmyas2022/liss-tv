import { MovieContext } from "@/strategies/context";
import {
  CUEVANA3_PROVIDER_ID,
  CUEVANA3_PROVIDER_NAME,
  GetAll,
  GetDetail,
  GetUrl,
} from "@/strategies/cuevana3/index";
import type { MovieBuilder } from "@/types/movie";

export class Cuevana3MovieBuilder implements MovieBuilder<MovieContext> {
  name: string = CUEVANA3_PROVIDER_NAME;
  id: string = CUEVANA3_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      CUEVANA3_PROVIDER_ID,
      CUEVANA3_PROVIDER_NAME,
    );
  }
}
