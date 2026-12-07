import { MovieContext } from "@/strategies/context";
import { GetAll } from "@/strategies/pelis182/get-all.operation";
import { GetDetail } from "@/strategies/pelis182/get-detail.operation";
import { GetUrl } from "@/strategies/pelis182/get-url.operation";
import type { MovieBuilder } from "@/types/movie";

export class Pelis182MovieBuilder implements MovieBuilder<MovieContext> {
  name: string = "Pelis182";
  id: string = "pelis182";

  build(): MovieContext {
    return new MovieContext(
      new GetAll(),
      new GetDetail(),
      new GetUrl(),
      "pelis182",
      "Pelis182",
    );
  }
}
