export const VIPBOX_PROVIDER_ID = "vipbox";
export const VIPBOX_PROVIDER_NAME = "VIPBox";
export const VIPBOX_BASE_URL = "https://www.vipboxtv.st";
export const VIPBOX_FOOTBALL_LIST_PATH = "/football-stream";
export const VIPBOX_SLOTS_PER_EVENT = 3;

export interface VipboxSiteConfig {
  csrf: string;
  csrf_ip: string;
  sec_expires: string;
  sec_hash: string;
}

export interface VipboxEmbedAttributes {
  pldm: string;
  fallbackDomains: string[];
  gc: string;
  pid: string;
  play: string;
  player: string;
}

export interface VipboxSecKeyConfig {
  urlSource: string | number[];
  secTokenUrl: string | number[];
  sCode: string;
  strUnqId: string;
  expireTs: string | number;
  device_id: string;
  session_id: string;
  edgeHostId?: string;
  csrf_token?: string;
  tokenName?: string;
  tokenName_2?: string;
  tokenValue_2?: string;
}

export interface VipboxAuthResponse {
  success?: boolean;
  valid_until?: number;
  refresh_after?: number;
}
