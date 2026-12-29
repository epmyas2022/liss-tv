import { NextRequest, NextResponse } from "next/server";
import { requireV1Auth } from "@/services/v1-auth.service";
import type { AlternateContentTypeInput } from "@/services/cross-provider.service";
import { resolveAlternateProvidersForAction } from "@/services/tmdb-source-resolver.service";
import {
  asNonEmptyString,
  handleV1Error,
  v1ErrorResponse,
  type V1AlternativesResponse,
} from "@/utils/api-v1";

export const dynamic = "force-dynamic";

const ALLOWED_TYPES: ReadonlySet<AlternateContentTypeInput> = new Set([
  "movie",
  "pelicula",
  "serie",
  "anime",
]);

function parseOptionalType(
  raw: string | null,
): { ok: true; value: AlternateContentTypeInput | undefined } | { ok: false; error: string } {
  const cleaned = asNonEmptyString(raw)?.toLowerCase();
  if (!cleaned) {
    return { ok: true, value: undefined };
  }
  if (ALLOWED_TYPES.has(cleaned as AlternateContentTypeInput)) {
    return { ok: true, value: cleaned as AlternateContentTypeInput };
  }
  return {
    ok: false,
    error: "El parámetro 'type' debe ser 'movie', 'pelicula', 'serie' o 'anime'",
  };
}

export async function GET(req: NextRequest) {
  const auth = await requireV1Auth(req);
  if (!auth.ok) {
    return auth.response;
  }

  const searchParams = req.nextUrl.searchParams;
  const title = asNonEmptyString(searchParams.get("title"));
  if (!title) {
    return v1ErrorResponse(
      400,
      "INVALID_REQUEST",
      "El parámetro 'title' es obligatorio",
    );
  }

  const parsedType = parseOptionalType(searchParams.get("type"));
  if (!parsedType.ok) {
    return v1ErrorResponse(400, "INVALID_REQUEST", parsedType.error);
  }

  const excludeProvider = asNonEmptyString(searchParams.get("excludeProvider"));
  const season = asNonEmptyString(searchParams.get("season"));
  const episode = asNonEmptyString(searchParams.get("episode"));
  const tmdbId = asNonEmptyString(searchParams.get("tmdbId"));
  const imdbId = asNonEmptyString(searchParams.get("imdbId"));
  const year = asNonEmptyString(searchParams.get("year"));
  const originalTitle = asNonEmptyString(searchParams.get("originalTitle"));

  try {
    const result = await resolveAlternateProvidersForAction({
      title,
      type: parsedType.value,
      excludeProvider,
      season,
      episode,
      ...(tmdbId ? { tmdbId } : {}),
      ...(imdbId ? { imdbId } : {}),
      ...(year ? { year } : {}),
      ...(originalTitle ? { originalTitle } : {}),
    });

    const payload: V1AlternativesResponse = {
      query: result.query,
      alternatives: result.alternatives.map((item) => ({
        provider: item.provider,
        providerName: item.providerName,
        title: item.title,
        link: item.link,
        image: item.image,
        year: item.year,
        type: item.type,
        context: item.context,
      })),
    };

    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    return handleV1Error(err, "Error al buscar proveedores alternativos");
  }
}
