import { MovieContext } from "@/strategies/context";
import { GetAll } from "@/strategies/poseidonhd/get-all.operation";
import { GetDetail } from "@/strategies/poseidonhd/get-detail.operation";
import { GetUrl } from "@/strategies/poseidonhd/get-url.operation";
import {
  POSEIDONHD_PROVIDER_ID,
  POSEIDONHD_PROVIDER_NAME,
} from "@/strategies/poseidonhd/types";
import type { MovieBuilder } from "@/types/movie";

export class PoseidonHdMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = POSEIDONHD_PROVIDER_NAME;
  id: string = POSEIDONHD_PROVIDER_ID;

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      POSEIDONHD_PROVIDER_ID,
      POSEIDONHD_PROVIDER_NAME,
    );
  }
}
