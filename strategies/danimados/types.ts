export const DANIMADOS_PROVIDER_ID = "danimados";
export const DANIMADOS_PROVIDER_NAME = "Danimados";
export const DANIMADOS_BASE_URL = "https://danimados.cc";
export const DANIMADOS_LINK_PREFIX = "dn--";
export const DANIMADOS_FETCH_TIMEOUT_MS = 12_000;
export const DANIMADOS_MAX_TAGS = 4;

export interface DanimadosFetchOptions {
  referer?: string;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: string;
  fetchFn?: typeof fetch;
}

export interface DanimadosPlayerOption {
  postId: string;
  nume: string;
  type: "tv" | "movie";
}

export interface DanimadosAjaxResponse {
  embed_url?: string;
  type?: string;
}
