export const LACARTOONS_PROVIDER_ID = "lacartoons";
export const LACARTOONS_PROVIDER_NAME = "LACartoons";
export const LACARTOONS_BASE_URL = "https://www.lacartoons.com";

export interface LacartoonsExtractedCandidate {
  url: string;
  referer: string;
  mediaType: "hls" | "mp4";
}
