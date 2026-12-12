import { NextResponse, type NextRequest } from "next/server";
import { verifyLiveSession } from "@/lib/live-tv/auth";
import { liveCatalogService } from "@/lib/live-tv/catalog.service";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const isAuthenticated = await verifyLiveSession(req);
  if (!isAuthenticated) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const catalog = await liveCatalogService.getPublicCatalog();
  return NextResponse.json(catalog, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
