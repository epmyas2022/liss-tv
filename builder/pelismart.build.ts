import { MovieContext } from "@/strategies/context";
import { GetAll } from "@/strategies/pelismart/get-all.operation";
import { GetDetail } from "@/strategies/pelismart/get-detail.operation";
import { GetUrl } from "@/strategies/pelismart/get-url.operation";
import type { MovieBuilder } from "@/types/movie";

export class PelismartMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = "Pelismart";
  id: string = "pelismart";

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      "pelismart",
      "Pelismart",
    );
  }
}
