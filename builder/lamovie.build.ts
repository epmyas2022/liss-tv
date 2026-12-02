import { MovieContext } from "@/strategies/context";
import { GetAll } from "@/strategies/lamovie/get-all.operation";
import { GetDetail } from "@/strategies/lamovie/get-detail.operation";
import { GetUrl } from "@/strategies/lamovie/get-url.operation";
import type { MovieBuilder } from "@/types/movie";

export class LaMovieBuilder implements MovieBuilder<MovieContext> {
  name: string = "LaMovie";
  id: string = "lamovie";

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      "lamovie",
      "LaMovie",
    );
  }
}
