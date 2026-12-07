import { MovieContext } from "@/strategies/context";
import { GetAll } from "@/strategies/cinehdplus/get-all.operation";
import { GetDetail } from "@/strategies/cinehdplus/get-detail.operation";
import { GetUrl } from "@/strategies/cinehdplus/get-url.operation";
import type { MovieBuilder } from "@/types/movie";

export class CineHdPlusMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = "CineHDPlus";
  id: string = "cinehdplus";

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      "cinehdplus",
      "CineHDPlus",
    );
  }
}
