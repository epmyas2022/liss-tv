import type { NextRequest } from "next/server";
import { handleDirectVideoProxy } from "@/utils/direct-video-proxy";

export async function GET(req: NextRequest) {
  return handleDirectVideoProxy(req, "GET");
}

export async function HEAD(req: NextRequest) {
  return handleDirectVideoProxy(req, "HEAD");
}
