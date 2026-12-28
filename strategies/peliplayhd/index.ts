export { PeliplayhdError, peliplayhdFetch } from "./client";
export {
  GetAll,
  buildPeliplayhdListPath,
  extractPeliplayhdSlug,
  parsePeliplayhdCatalogHtml,
} from "./get-all.operation";
export {
  GetDetail,
  extractPeliplayhdRoute,
  extractSeasonButtons,
  parsePeliplayhdDetailHtml,
  parsePeliplayhdEpisodesFragment,
  toPeliplayhdUpstreamPath,
} from "./get-detail.operation";
export {
  GetUrl,
  extractIframeSrcFromHtml,
  extractTrembedUrls,
} from "./get-url.operation";
export {
  PELIPLAYHD_BASE_URL,
  PELIPLAYHD_LINK_PREFIX,
  PELIPLAYHD_PROVIDER_ID,
  PELIPLAYHD_PROVIDER_NAME,
} from "./types";
