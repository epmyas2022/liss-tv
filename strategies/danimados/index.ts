export { DanimadosError, danimadosFetch } from "./client";
export {
  GetAll,
  buildDanimadosListPath,
  extractDanimadosSeriesSlug,
  parseDanimadosCatalogHtml,
} from "./get-all.operation";
export {
  GetDetail,
  extractDanimadosSlug,
  parseDanimadosDetailHtml,
  toDanimadosUpstreamPath,
} from "./get-detail.operation";
export {
  GetUrl,
  extractDanimadosPlayerOptions,
  toArchiveDirectMp4Url,
} from "./get-url.operation";
export {
  DANIMADOS_BASE_URL,
  DANIMADOS_LINK_PREFIX,
  DANIMADOS_PROVIDER_ID,
  DANIMADOS_PROVIDER_NAME,
} from "./types";
