import { NextRequest, NextResponse } from "next/server";
import { requireV1Auth } from "@/services/v1-auth.service";
import {
  resolveV1LiveStreamPayload,
  type V1LiveStreamMode,
} from "@/services/v1-live.service";
import {
  asNonEmptyString,
  handleV1Error,
  isPlainObject,
  v1ErrorResponse,
} from "@/utils/api-v1";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await requireV1Auth(req);
  if (!auth.ok) {
    return auth.response;
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return v1ErrorResponse(400, "INVALID_REQUEST", "Cuerpo JSON inválido");
  }

  if (!isPlainObject(rawBody)) {
    return v1ErrorResponse(
      400,
      "INVALID_REQUEST",
      "El cuerpo de la petición debe ser un objeto JSON",
    );
  }

  const channelId = asNonEmptyString(rawBody.channelId);
  if (!channelId) {
    return v1ErrorResponse(
      400,
      "INVALID_REQUEST",
      "El campo 'channelId' es obligatorio",
    );
  }

  let mode: V1LiveStreamMode = "browser";
  if (rawBody.mode !== undefined && rawBody.mode !== null) {
    if (rawBody.mode !== "native" && rawBody.mode !== "browser") {
      return v1ErrorResponse(
        400,
        "INVALID_REQUEST",
        "El campo 'mode' debe ser 'native' o 'browser'",
      );
    }
    mode = rawBody.mode;
  }

  try {
    const payload = await resolveV1LiveStreamPayload({
      channelId,
      mode,
      origin: req.nextUrl.origin,
    });
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return handleV1Error(err, "Error al resolver el stream en vivo");
  }
}
