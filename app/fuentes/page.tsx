import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { Navbar } from "@/components/layout/Navbar";
import { CustomSourcesAdminClient } from "@/components/fuentes/CustomSourcesAdminClient";
import {
  buildTmdbAdminTargetDetail,
  canManageCustomSources,
  type TmdbAdminTargetDetail,
} from "@/services/custom-source.manager";
import {
  getCustomSourceCountsByEpisode,
  listAllCustomSources,
} from "@/services/custom-source.store";
import { listPendingReviews } from "@/services/pending-review.store";
import { getTmdbDetail } from "@/services/tmdb.service";
import type { MediaType } from "@/types/movie";

export const dynamic = "force-dynamic";

interface FuentesPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function extractTokenFromCookieValue(rawValue: string | undefined): string | null {
  if (!rawValue || !rawValue.trim()) return null;
  const candidates = [rawValue];
  try {
    const decoded = decodeURIComponent(rawValue);
    if (decoded !== rawValue) candidates.push(decoded);
  } catch {
    // Ignore malformed URI encoding
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as { token?: unknown };
      if (typeof parsed?.token === "string" && parsed.token.trim()) {
        return parsed.token.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function readSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0].trim() || undefined;
  }
  return undefined;
}

function parsePositiveIntParam(raw: string | undefined): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return parsed > 0 ? parsed : undefined;
}

export default async function FuentesPage({ searchParams }: FuentesPageProps) {
  const cookieStore = await cookies();
  const token = extractTokenFromCookieValue(cookieStore.get("pb_auth")?.value);
  const access = await canManageCustomSources(token);

  if (!access.authenticated) {
    redirect("/login");
  }

  if (!access.allowed) {
    return (
      <main className="min-h-screen bg-[#090a0c] text-white">
        <Navbar />
        <div className="max-w-lg mx-auto px-4 pt-32 pb-24 text-center space-y-4">
          <ShieldAlert className="w-12 h-12 text-[#e50914] mx-auto" />
          <h1 className="font-poppins text-2xl font-bold text-white">
            Acceso restringido
          </h1>
          <p className="text-sm text-gray-400">
            Tu cuenta no tiene permisos para administrar fuentes personalizadas.
          </p>
          <Link
            href="/"
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#e50914] hover:bg-[#b80710] text-white text-sm font-bold transition"
          >
            Volver al inicio
          </Link>
        </div>
      </main>
    );
  }

  const resolvedParams = await searchParams;
  const rawType = readSingleParam(resolvedParams.type)?.toLowerCase();
  const mediaType: MediaType | undefined =
    rawType === "serie"
      ? "serie"
      : rawType === "movie" || rawType === "pelicula"
        ? "movie"
        : undefined;
  const tmdbId = parsePositiveIntParam(readSingleParam(resolvedParams.tmdbId));
  const initialSeason = parsePositiveIntParam(readSingleParam(resolvedParams.season));
  const initialEpisode = parsePositiveIntParam(readSingleParam(resolvedParams.episode));
  const rawTab = readSingleParam(resolvedParams.tab);
  const initialTab =
    rawTab === "library" || rawTab === "editor" || rawTab === "pending"
      ? rawTab
      : undefined;

  const initialLibrary = listAllCustomSources();
  const initialPendingReviews = listPendingReviews();
  let initialTarget: TmdbAdminTargetDetail | null = null;

  if (mediaType && tmdbId) {
    try {
      const detail = await getTmdbDetail(mediaType, tmdbId);
      const counts =
        mediaType === "serie" ? getCustomSourceCountsByEpisode(tmdbId) : {};
      initialTarget = buildTmdbAdminTargetDetail(
        mediaType,
        tmdbId,
        detail,
        counts,
      );
    } catch {
      initialTarget = null;
    }
  }

  return (
    <main className="min-h-screen bg-[#090a0c] text-white">
      <Navbar />
      <CustomSourcesAdminClient
        initialLibrary={initialLibrary}
        initialPendingReviews={initialPendingReviews}
        initialTarget={initialTarget}
        initialSeason={initialSeason}
        initialEpisode={initialEpisode}
        initialTab={initialTab}
      />
    </main>
  );
}
