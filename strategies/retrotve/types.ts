export const RETROTVE_PROVIDER_ID = "retrotve";
export const RETROTVE_PROVIDER_NAME = "RetroTVE";
export const RETROTVE_BASE_URL = "https://retrotve.com";
export const RETROTVE_SLUG_PREFIX = "rtv--";

export interface RetrotveExtractedStream {
  url: string;
  referer: string;
  mediaType: "hls" | "mp4";
}
