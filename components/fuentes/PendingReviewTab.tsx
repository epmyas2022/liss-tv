"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Plus,
  Search,
  X,
} from "lucide-react";
import type {
  PendingReviewReason,
  PendingReviewRecord,
} from "@/services/pending-review.store";
import type { MediaType } from "@/types/movie";
import { Spinner } from "@/components/ui/Spinner";

const DEFAULT_POSTER = "/default-poster.svg";

const REASON_META: Record<
  PendingReviewReason,
  { label: string; className: string }
> = {
  no_traditional_sources: {
    label: "Sin fuentes",
    className: "bg-red-500/20 text-red-300 border border-red-500/35",
  },
  only_unverified_matches: {
    label: "Coincidencias similares",
    className: "bg-amber-500/20 text-amber-300 border border-amber-500/35",
  },
  traditional_providers_failed: {
    label: "Proveedores fallaron",
    className: "bg-orange-500/20 text-orange-300 border border-orange-500/35",
  },
  playback_error: {
    label: "Error de reproducción",
    className: "bg-rose-500/20 text-rose-300 border border-rose-500/35",
  },
};

const DATE_FORMATTER = new Intl.DateTimeFormat("es-ES", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function formatFailedDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  try {
    return DATE_FORMATTER.format(new Date(timestamp));
  } catch {
    return "";
  }
}

export interface PendingReviewTabProps {
  items: PendingReviewRecord[];
  dismissingId: string | null;
  onAddSource: (item: PendingReviewRecord) => void;
  onDismiss: (item: PendingReviewRecord) => void;
}

export function PendingReviewTab({
  items,
  dismissingId,
  onAddSource,
  onDismiss,
}: PendingReviewTabProps) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | MediaType>("all");

  const filteredItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    return items.filter((item) => {
      if (typeFilter !== "all" && item.mediaType !== typeFilter) {
        return false;
      }
      if (!query) return true;
      return (
        item.mediaTitle.toLowerCase().includes(query) ||
        item.lastError.toLowerCase().includes(query) ||
        String(item.tmdbId) === query
      );
    });
  }, [items, search, typeFilter]);

  return (
    <div className="space-y-5">
      {/* Info & filter bar */}
      <div className="rounded-2xl bg-[#131519] border border-white/10 p-4 space-y-3">
        <div className="flex items-start gap-2.5 text-xs text-gray-400">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <p>
            Títulos o episodios donde los proveedores tradicionales no devolvieron un enlace válido (se ignoran los addons de respaldo). Al guardar una fuente aquí, desaparecen automáticamente de esta lista.
          </p>
        </div>

        <div className="flex flex-col md:flex-row md:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrar pendientes por título, error o TMDB ID..."
              className="w-full pl-10 pr-4 py-2 rounded-xl bg-[#0b0d11] border border-white/15 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#e50914]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: "all", label: "Todos" },
                { id: "movie", label: "Películas" },
                { id: "serie", label: "Series" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTypeFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                  typeFilter === opt.id
                    ? "bg-[#e50914] border-[#e50914] text-white"
                    : "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-white/[0.08]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div className="rounded-2xl bg-[#131519] border border-dashed border-white/15 p-10 text-center space-y-2.5">
          <CheckCircle2 className="w-10 h-10 text-emerald-400/80 mx-auto" />
          <p className="text-sm font-semibold text-gray-200">
            {items.length === 0
              ? "Todo al día: no hay títulos pendientes de revisión."
              : "Ningún pendiente coincide con los filtros actuales."}
          </p>
        </div>
      ) : (
        <ul className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredItems.map((item) => {
            const displayTitle = item.mediaTitle || `TMDB #${item.tmdbId}`;
            const itemHref = `/${item.mediaType === "serie" ? "serie" : "pelicula"}/tmdb--${item.tmdbId}`;
            const reasonMeta = REASON_META[item.reason];
            const dateLabel = formatFailedDate(item.lastFailedAt);

            return (
              <li
                key={item.id}
                className="rounded-2xl bg-[#131519] border border-white/10 p-3.5 flex gap-3.5 items-start"
              >
                <div className="relative w-14 h-20 rounded-xl overflow-hidden bg-white/[0.06] shrink-0 border border-white/10">
                  <Image
                    src={item.posterUrl || DEFAULT_POSTER}
                    alt={displayTitle}
                    fill
                    sizes="56px"
                    unoptimized
                    className="object-cover"
                  />
                </div>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`text-[11px] font-bold px-2 py-0.5 rounded ${reasonMeta.className}`}
                    >
                      {reasonMeta.label}
                    </span>
                    {item.mediaType === "serie" && (
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/[0.08] text-gray-200">
                        T{item.season}E{item.episode}
                      </span>
                    )}
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-white/[0.06] text-gray-300">
                      ×{item.failureCount}
                    </span>
                    {dateLabel && (
                      <span className="text-[11px] text-gray-500">
                        {dateLabel}
                      </span>
                    )}
                  </div>

                  <p className="text-sm font-bold text-white truncate">
                    {displayTitle}
                    {item.mediaYear ? ` (${item.mediaYear})` : ""}
                  </p>

                  {item.lastError && (
                    <p
                      className="text-xs text-gray-400 line-clamp-2 break-words"
                      title={item.lastError}
                    >
                      {item.lastError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onAddSource(item)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#e50914] hover:bg-[#b80710] text-xs font-bold text-white transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Agregar fuente</span>
                    </button>
                    <Link
                      href={itemHref}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-gray-300 hover:text-white transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Ficha</span>
                    </Link>
                    <button
                      type="button"
                      disabled={dismissingId === item.id}
                      onClick={() => onDismiss(item)}
                      title="Descartar de pendientes"
                      className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer disabled:opacity-50"
                    >
                      {dismissingId === item.id ? (
                        <Spinner size="sm" className="!w-3.5 !h-3.5" />
                      ) : (
                        <X className="w-3.5 h-3.5" />
                      )}
                      <span>Descartar</span>
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
