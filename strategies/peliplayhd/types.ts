export const PELIPLAYHD_PROVIDER_ID = "peliplayhd";
export const PELIPLAYHD_PROVIDER_NAME = "PeliPlayHD";
export const PELIPLAYHD_BASE_URL = "https://peliplayhd.com";
export const PELIPLAYHD_LINK_PREFIX = "pph--";
export const PELIPLAYHD_FETCH_TIMEOUT_MS = 12_000;
export const PELIPLAYHD_MAX_TAGS = 4;

export interface PeliplayhdFetchOptions {
  referer?: string;
  headers?: Record<string, string>;
  method?: "GET" | "POST";
  body?: string;
  fetchFn?: typeof fetch;
}
