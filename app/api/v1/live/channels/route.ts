import { NextRequest, NextResponse } from "next/server";
import { requireV1Auth } from "@/services/v1-auth.service";
import { getV1LiveChannelsPayload } from "@/services/v1-live.service";
import { handleV1Error, v1ErrorResponse } from "@/utils/api-v1";

export const dynamic = "force-dynamic";

const MAX_LIMIT = 500;

function parseOptionalPositiveInt(
  raw: string | null,
  field: string,
  max?: number,
): { ok: true; value: number | undefined } | { ok: false; error: string } {
  if (raw === null || raw.trim() === "") {
    return { ok: true, value: undefined };
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      error: `El parámetro '${field}' debe ser un número entero positivo`,
    };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return {
      ok: false,
      error: `El parámetro '${field}' debe ser mayor o igual a 1`,
    };
  }
  if (max !== undefined && parsed > max) {
    return {
      ok: false,
      error: `El parámetro '${field}' no puede exceder ${max}`,
    };
  }
  return { ok: true, value: parsed };
}

export async function GET(req: NextRequest) {
  const auth = await requireV1Auth(req);
  if (!auth.ok) {
    return auth.response;
  }

  const searchParams = req.nextUrl.searchParams;
  const pageParsed = parseOptionalPositiveInt(searchParams.get("page"), "page");
  if (!pageParsed.ok) {
    return v1ErrorResponse(400, "INVALID_REQUEST", pageParsed.error);
  }

  const limitParsed = parseOptionalPositiveInt(
    searchParams.get("limit"),
    "limit",
    MAX_LIMIT,
  );
  if (!limitParsed.ok) {
    return v1ErrorResponse(400, "INVALID_REQUEST", limitParsed.error);
  }

  try {
    const payload = await getV1LiveChannelsPayload({
      group: searchParams.get("group") ?? undefined,
      search: searchParams.get("search") ?? undefined,
      page: pageParsed.value,
      limit: limitParsed.value,
    });
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return handleV1Error(err, "Error al obtener los canales en vivo");
  }
}
