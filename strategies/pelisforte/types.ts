export const PELISFORTE_PROVIDER_ID = "pelisforte";
export const PELISFORTE_PROVIDER_NAME = "PelisForte";
export const PELISFORTE_BASE_URL = "https://www2.pelisforte.se";

export interface PelisforteEmbedOption {
  index: number;
  serverLabel: string;
  language: string;
  iframeUrl: string;
}

export interface PelisforteSeasonAjaxTarget {
  season: number;
  postId: string;
}
