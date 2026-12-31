"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Eye,
  ExternalLink,
  Film,
  FolderOpen,
  Link2,
  Plus,
  Search,
  Trash2,
  Tv,
} from "lucide-react";
import {
  addCustomSourceAction,
  dismissPendingReviewAction,
  getCustomSourceEpisodeCountsAction,
  getTmdbTargetForCustomSourcesAction,
  listAllCustomSourcesAction,
  listCustomSourcesAction,
  listPendingReviewsAction,
  previewCustomSourceAction,
  removeCustomSourceAction,
  searchOkRuSuggestionsAction,
  searchTmdbForCustomSourcesAction,
} from "@/app/actions/custom-sources";
import type {
  TmdbAdminSearchItem,
  TmdbAdminTargetDetail,
} from "@/services/custom-source.manager";
import type { CustomSourcePreview } from "@/services/custom-source.service";
import type { CustomSourceRecord } from "@/services/custom-source.store";
import type { OkRuSuggestion } from "@/services/okru-search.service";
import type { PendingReviewRecord } from "@/services/pending-review.store";
import type { MediaType } from "@/types/movie";
import { Spinner } from "@/components/ui/Spinner";
import { PendingReviewTab } from "./PendingReviewTab";
import { SourcePreviewPlayer } from "./SourcePreviewPlayer";

const LANGUAGE_OPTIONS = ["Latino", "Español", "Sub", "Original"] as const;
const QUALITY_FILTER_OPTIONS = [
  { label: "Todas", minHeight: 0 },
  { label: "≥ 480p", minHeight: 480 },
  { label: "≥ 720p", minHeight: 720 },
  { label: "1080p+", minHeight: 1080 },
] as const;

const DEFAULT_POSTER = "/default-poster.svg";

export interface CustomSourcesAdminClientProps {
  initialLibrary: CustomSourceRecord[];
  initialPendingReviews: PendingReviewRecord[];
  initialTarget: TmdbAdminTargetDetail | null;
  initialSeason?: number;
  initialEpisode?: number;
  initialTab?: "editor" | "library" | "pending";
}

function formatDurationMinutes(seconds: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "<1 min";
  return `${minutes} min`;
}

function qualityBadgeClass(height: number | null): string {
  if (height === null) return "bg-white/[0.07] text-gray-300 border border-white/10";
  if (height >= 1080) return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/35";
  if (height >= 720) return "bg-sky-500/20 text-sky-300 border border-sky-500/35";
  if (height >= 480) return "bg-amber-500/20 text-amber-300 border border-amber-500/35";
  return "bg-red-500/20 text-red-300 border border-red-500/35";
}

function pickInitialSeason(
  target: TmdbAdminTargetDetail | null,
  requestedSeason?: number,
): number {
  if (!target || target.mediaType !== "serie") return 1;
  if (
    requestedSeason &&
    target.seasons.some((s) => s.seasonNumber === requestedSeason)
  ) {
    return requestedSeason;
  }
  return target.seasons[0]?.seasonNumber ?? requestedSeason ?? 1;
}

function pickInitialEpisode(
  target: TmdbAdminTargetDetail | null,
  seasonNumber: number,
  requestedEpisode?: number,
): number {
  if (!target || target.mediaType !== "serie") return 1;
  const seasonGroup = target.seasons.find((s) => s.seasonNumber === seasonNumber);
  if (
    requestedEpisode &&
    seasonGroup?.episodes.some((ep) => ep.episode === requestedEpisode)
  ) {
    return requestedEpisode;
  }
  return seasonGroup?.episodes[0]?.episode ?? requestedEpisode ?? 1;
}

export function CustomSourcesAdminClient({
  initialLibrary,
  initialPendingReviews,
  initialTarget,
  initialSeason,
  initialEpisode,
  initialTab,
}: CustomSourcesAdminClientProps) {
  const defaultSeason = pickInitialSeason(initialTarget, initialSeason);
  const defaultEpisode = pickInitialEpisode(
    initialTarget,
    defaultSeason,
    initialEpisode,
  );

  const [activeTab, setActiveTab] = useState<"editor" | "library" | "pending">(
    initialTab ??
      (initialTarget
        ? "editor"
        : initialPendingReviews.length > 0
          ? "pending"
          : initialLibrary.length > 0
            ? "library"
            : "editor"),
  );

  // Global library & pending review state
  const [library, setLibrary] = useState<CustomSourceRecord[]>(initialLibrary);
  const [pendingReviews, setPendingReviews] = useState<PendingReviewRecord[]>(
    initialPendingReviews,
  );
  const [dismissingPendingId, setDismissingPendingId] = useState<string | null>(null);
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryTypeFilter, setLibraryTypeFilter] = useState<"all" | MediaType>("all");
  const [libraryMinQuality, setLibraryMinQuality] = useState<number>(0);

  // TMDB search state
  const [tmdbQuery, setTmdbQuery] = useState("");
  const [tmdbResults, setTmdbResults] = useState<TmdbAdminSearchItem[]>([]);
  const [searchingTmdb, setSearchingTmdb] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState(false);

  // Active target + episode selection
  const [target, setTarget] = useState<TmdbAdminTargetDetail | null>(initialTarget);
  const [selectedSeason, setSelectedSeason] = useState<number>(defaultSeason);
  const [selectedEpisode, setSelectedEpisode] = useState<number>(defaultEpisode);
  const [targetSources, setTargetSources] = useState<CustomSourceRecord[]>(() => {
    if (!initialTarget) return [];
    return initialLibrary.filter(
      (item) =>
        item.mediaType === initialTarget.mediaType &&
        item.tmdbId === initialTarget.tmdbId &&
        (initialTarget.mediaType === "movie" ||
          (item.season === defaultSeason && item.episode === defaultEpisode)),
    );
  });
  const [loadingTargetSources, setLoadingTargetSources] = useState(false);

  // Add / preview form state
  const [rawInput, setRawInput] = useState("");
  const [language, setLanguage] = useState<string>(LANGUAGE_OPTIONS[0]);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Preview player state
  const [preview, setPreview] = useState<CustomSourcePreview | null>(null);
  const [previewSourceInput, setPreviewSourceInput] = useState<string | null>(null);
  const [previewingKey, setPreviewingKey] = useState<string | null>(null);
  const previewAnchorRef = useRef<HTMLDivElement | null>(null);
  const libraryPreviewAnchorRef = useRef<HTMLDivElement | null>(null);

  // Monotonic request guards to prevent stale async responses from overwriting newer selections
  const targetReqIdRef = useRef(0);
  const sourcesReqIdRef = useRef(0);
  const okRuReqIdRef = useRef(0);
  const previewReqIdRef = useRef(0);
  const activeCoordKeyRef = useRef<string>(
    initialTarget
      ? `${initialTarget.mediaType}:${initialTarget.tmdbId}:${initialTarget.mediaType === "serie" ? `${defaultSeason}:${defaultEpisode}` : "0:0"}`
      : "",
  );

  // On-demand OK.ru search state
  const [searchingOkRu, setSearchingOkRu] = useState(false);
  const [okRuSuggestions, setOkRuSuggestions] = useState<OkRuSuggestion[] | null>(null);
  const [okRuWarning, setOkRuWarning] = useState<string | null>(null);
  const [okRuMinQuality, setOkRuMinQuality] = useState<number>(0);
  const [savingSuggestionId, setSavingSuggestionId] = useState<string | null>(null);

  // Debounced TMDB search
  useEffect(() => {
    const trimmed = tmdbQuery.trim();
    if (trimmed.length < 2) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      setSearchingTmdb(true);
      void searchTmdbForCustomSourcesAction(trimmed)
        .then((res) => {
          if (cancelled) return;
          if ("items" in res) {
            setTmdbResults(res.items);
          } else {
            setErrorMessage(res.error);
          }
        })
        .catch(() => {
          if (!cancelled) setErrorMessage("Error buscando títulos en TMDB.");
        })
        .finally(() => {
          if (!cancelled) setSearchingTmdb(false);
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tmdbQuery]);

  const refreshGlobalLibrary = async () => {
    try {
      const res = await listAllCustomSourcesAction({});
      if ("sources" in res) {
        setLibrary(res.sources);
      }
    } catch {
      // Ignore background refresh failure
    }
  };

  const refreshPendingReviews = async () => {
    try {
      const res = await listPendingReviewsAction({});
      if ("items" in res) {
        setPendingReviews(res.items);
      }
    } catch {
      // Ignore background refresh failure
    }
  };

  const handleDismissPending = async (item: PendingReviewRecord) => {
    setDismissingPendingId(item.id);
    setErrorMessage(null);
    try {
      const res = await dismissPendingReviewAction(item.id);
      if ("error" in res) {
        setErrorMessage(res.error);
        return;
      }
      setPendingReviews((prev) => prev.filter((entry) => entry.id !== item.id));
    } catch {
      setErrorMessage("No se pudo descartar el pendiente.");
    } finally {
      setDismissingPendingId(null);
    }
  };

  const refreshAuthoritativeEpisodeCounts = async (tmdbId: number) => {
    try {
      const res = await getCustomSourceEpisodeCountsAction(tmdbId);
      if (!("counts" in res)) return;
      const freshCounts = res.counts;
      setTarget((prev) => {
        if (!prev || prev.mediaType !== "serie" || prev.tmdbId !== tmdbId) {
          return prev;
        }
        return {
          ...prev,
          episodeCounts: freshCounts,
          seasons: prev.seasons.map((s) => ({
            ...s,
            episodes: s.episodes.map((ep) => ({
              ...ep,
              savedCount: freshCounts[`${ep.season}:${ep.episode}`] ?? 0,
            })),
          })),
        };
      });
    } catch {
      // Ignore background count refresh failure
    }
  };

  const fetchSourcesForCoords = async (
    nextTarget: TmdbAdminTargetDetail,
    seasonNum: number,
    episodeNum: number,
  ) => {
    const reqId = ++sourcesReqIdRef.current;
    setLoadingTargetSources(true);
    try {
      const res = await listCustomSourcesAction({
        mediaType: nextTarget.mediaType,
        tmdbId: nextTarget.tmdbId,
        ...(nextTarget.mediaType === "serie"
          ? { season: seasonNum, episode: episodeNum }
          : {}),
      });
      if (sourcesReqIdRef.current !== reqId) return;
      if ("sources" in res) {
        setTargetSources(res.sources);
      }
    } catch {
      if (sourcesReqIdRef.current === reqId) {
        setErrorMessage("No se pudieron cargar las fuentes de este título.");
      }
    } finally {
      if (sourcesReqIdRef.current === reqId) {
        setLoadingTargetSources(false);
      }
    }
  };

  const invalidateInFlightContextRequests = () => {
    sourcesReqIdRef.current += 1;
    okRuReqIdRef.current += 1;
    previewReqIdRef.current += 1;
    setSearchingOkRu(false);
    setPreviewingKey(null);
  };

  const handleSelectTmdbTarget = async (
    mediaType: MediaType,
    tmdbId: number,
    seasonHint?: number,
    episodeHint?: number,
  ) => {
    const reqId = ++targetReqIdRef.current;
    invalidateInFlightContextRequests();
    setLoadingTarget(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    setPreview(null);
    setPreviewSourceInput(null);
    setOkRuSuggestions(null);
    setOkRuWarning(null);

    try {
      const res = await getTmdbTargetForCustomSourcesAction(mediaType, tmdbId);
      if (targetReqIdRef.current !== reqId) return;
      if ("error" in res) {
        setErrorMessage(res.error);
        return;
      }

      const loaded = res.target;
      const nextSeason = pickInitialSeason(loaded, seasonHint);
      const nextEpisode = pickInitialEpisode(loaded, nextSeason, episodeHint);
      activeCoordKeyRef.current = `${loaded.mediaType}:${loaded.tmdbId}:${loaded.mediaType === "serie" ? `${nextSeason}:${nextEpisode}` : "0:0"}`;
      setTarget(loaded);
      setSelectedSeason(nextSeason);
      setSelectedEpisode(nextEpisode);
      setTmdbQuery("");
      setTmdbResults([]);
      setSearchingTmdb(false);
      setActiveTab("editor");
      await fetchSourcesForCoords(loaded, nextSeason, nextEpisode);
    } catch {
      if (targetReqIdRef.current === reqId) {
        setErrorMessage("No se pudo cargar la ficha desde TMDB.");
      }
    } finally {
      if (targetReqIdRef.current === reqId) {
        setLoadingTarget(false);
      }
    }
  };

  const handleSelectSeason = async (seasonNum: number) => {
    if (!target) return;
    invalidateInFlightContextRequests();
    const nextEpisode = pickInitialEpisode(target, seasonNum);
    activeCoordKeyRef.current = `serie:${target.tmdbId}:${seasonNum}:${nextEpisode}`;
    setSelectedSeason(seasonNum);
    setSelectedEpisode(nextEpisode);
    setOkRuSuggestions(null);
    setOkRuWarning(null);
    setPreview(null);
    setPreviewSourceInput(null);
    setErrorMessage(null);
    setSuccessMessage(null);
    await fetchSourcesForCoords(target, seasonNum, nextEpisode);
  };

  const handleSelectEpisode = async (seasonNum: number, episodeNum: number) => {
    if (!target) return;
    invalidateInFlightContextRequests();
    activeCoordKeyRef.current = `serie:${target.tmdbId}:${seasonNum}:${episodeNum}`;
    setSelectedSeason(seasonNum);
    setSelectedEpisode(episodeNum);
    setOkRuSuggestions(null);
    setOkRuWarning(null);
    setPreview(null);
    setPreviewSourceInput(null);
    setErrorMessage(null);
    setSuccessMessage(null);
    await fetchSourcesForCoords(target, seasonNum, episodeNum);
  };

  const handlePreviewInput = async (
    inputText: string,
    key: string,
    scrollTarget: "editor" | "library" = "editor",
  ) => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      setErrorMessage("Pega un enlace o código <iframe> para previsualizar.");
      return;
    }

    const reqId = ++previewReqIdRef.current;
    setPreviewingKey(key);
    setErrorMessage(null);
    try {
      const res = await previewCustomSourceAction(trimmed);
      if (previewReqIdRef.current !== reqId) return;
      if ("error" in res) {
        setErrorMessage(res.error);
        return;
      }
      setPreview(res.preview);
      setPreviewSourceInput(trimmed);
      const anchor =
        scrollTarget === "library"
          ? libraryPreviewAnchorRef.current
          : previewAnchorRef.current;
      anchor?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    } catch {
      if (previewReqIdRef.current === reqId) {
        setErrorMessage("Error inesperado al preparar la vista previa.");
      }
    } finally {
      if (previewReqIdRef.current === reqId) {
        setPreviewingKey(null);
      }
    }
  };

  const saveSourceInput = async (inputText: string, suggestionId?: string) => {
    if (!target) {
      setErrorMessage("Primero selecciona una película o serie.");
      return;
    }
    const trimmed = inputText.trim();
    if (!trimmed) {
      setErrorMessage("Pega un enlace o código <iframe> antes de guardar.");
      return;
    }

    const snapshotTarget = target;
    const snapshotSeason = selectedSeason;
    const snapshotEpisode = selectedEpisode;
    const snapshotCoordKey = `${snapshotTarget.mediaType}:${snapshotTarget.tmdbId}:${snapshotTarget.mediaType === "serie" ? `${snapshotSeason}:${snapshotEpisode}` : "0:0"}`;

    setErrorMessage(null);
    setSuccessMessage(null);
    if (suggestionId) {
      setSavingSuggestionId(suggestionId);
    } else {
      setSubmitting(true);
    }

    try {
      const res = await addCustomSourceAction({
        mediaType: snapshotTarget.mediaType,
        tmdbId: snapshotTarget.tmdbId,
        ...(snapshotTarget.mediaType === "serie"
          ? { season: snapshotSeason, episode: snapshotEpisode }
          : {}),
        rawInput: trimmed,
        language,
        mediaTitle: snapshotTarget.title,
        mediaYear: snapshotTarget.year,
        posterUrl: snapshotTarget.posterUrl,
      });

      if ("error" in res) {
        setErrorMessage(res.error);
        return;
      }

      const saved = res.source;
      const qualityText = saved.maxQualityHeight ? ` · ${saved.maxQualityHeight}p` : "";
      const durationText = formatDurationMinutes(saved.durationSeconds);
      setRawInput("");
      setSuccessMessage(
        `Fuente guardada: ${saved.label}${qualityText}${durationText ? ` · ${durationText}` : ""}`,
      );

      const refreshes: Promise<unknown>[] = [
        refreshGlobalLibrary(),
        refreshPendingReviews(),
      ];
      if (activeCoordKeyRef.current === snapshotCoordKey) {
        refreshes.push(
          fetchSourcesForCoords(snapshotTarget, snapshotSeason, snapshotEpisode),
        );
      }
      if (snapshotTarget.mediaType === "serie") {
        refreshes.push(refreshAuthoritativeEpisodeCounts(snapshotTarget.tmdbId));
      }
      await Promise.all(refreshes);
    } catch {
      setErrorMessage("Ocurrió un error al guardar la fuente.");
    } finally {
      setSubmitting(false);
      setSavingSuggestionId(null);
    }
  };

  const handleDeleteSource = async (record: CustomSourceRecord) => {
    setDeletingId(record.id);
    setErrorMessage(null);
    try {
      const res = await removeCustomSourceAction(record.id);
      if ("error" in res) {
        setErrorMessage(res.error);
        return;
      }
      setLibrary((prev) => prev.filter((item) => item.id !== record.id));
      setTargetSources((prev) => prev.filter((item) => item.id !== record.id));
      if (record.mediaType === "serie") {
        await refreshAuthoritativeEpisodeCounts(record.tmdbId);
      }
    } catch {
      setErrorMessage("No se pudo eliminar la fuente.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleSearchOkRu = async () => {
    if (!target) return;
    const reqId = ++okRuReqIdRef.current;
    setSearchingOkRu(true);
    setOkRuWarning(null);
    setErrorMessage(null);
    try {
      const res = await searchOkRuSuggestionsAction({
        title: target.title,
        year: target.year || undefined,
        mediaType: target.mediaType,
        runtimeMinutes: target.runtimeMinutes,
        ...(target.mediaType === "serie"
          ? { season: selectedSeason, episode: selectedEpisode }
          : {}),
      });
      if (okRuReqIdRef.current !== reqId) return;
      if ("error" in res) {
        setOkRuWarning(res.error);
        setOkRuSuggestions([]);
        return;
      }
      setOkRuSuggestions(res.suggestions);
      if (res.warning) {
        setOkRuWarning(res.warning);
      }
    } catch {
      if (okRuReqIdRef.current === reqId) {
        setOkRuWarning("No se pudo buscar en OK.ru en este momento.");
        setOkRuSuggestions([]);
      }
    } finally {
      if (okRuReqIdRef.current === reqId) {
        setSearchingOkRu(false);
      }
    }
  };

  const filteredOkRuSuggestions = useMemo(() => {
    if (!okRuSuggestions) return null;
    if (okRuMinQuality <= 0) return okRuSuggestions;
    return okRuSuggestions.filter(
      (item) => (item.maxQualityHeight ?? 0) >= okRuMinQuality,
    );
  }, [okRuSuggestions, okRuMinQuality]);

  const filteredLibrary = useMemo(() => {
    const query = librarySearch.trim().toLowerCase();
    return library.filter((item) => {
      if (libraryTypeFilter !== "all" && item.mediaType !== libraryTypeFilter) {
        return false;
      }
      if (
        libraryMinQuality > 0 &&
        (item.maxQualityHeight ?? 0) < libraryMinQuality
      ) {
        return false;
      }
      if (!query) return true;
      return (
        item.mediaTitle.toLowerCase().includes(query) ||
        item.videoTitle.toLowerCase().includes(query) ||
        item.label.toLowerCase().includes(query) ||
        item.hostName.toLowerCase().includes(query) ||
        item.sourceUrl.toLowerCase().includes(query) ||
        String(item.tmdbId) === query
      );
    });
  }, [library, librarySearch, libraryTypeFilter, libraryMinQuality]);

  const activeSeasonGroup =
    target?.mediaType === "serie"
      ? target.seasons.find((s) => s.seasonNumber === selectedSeason) ??
        target.seasons[0]
      : undefined;

  const activeEpisodeInfo = activeSeasonGroup?.episodes.find(
    (ep) => ep.episode === selectedEpisode,
  );

  const detailHref = target
    ? `/${target.mediaType === "serie" ? "serie" : "pelicula"}/tmdb--${target.tmdbId}`
    : null;

  return (
    <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 sm:pt-28 pb-24">
      {/* Page header & top mode tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-6 h-6 text-[#e50914] shrink-0" />
            <h1 className="font-poppins text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Mis fuentes
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-gray-400 mt-1">
            Administra enlaces personalizados de OK.ru, hosters o streams directos con prioridad #1 en Web y Smart TV.
          </p>
        </div>

        <div className="grid grid-cols-3 sm:inline-flex p-1 rounded-xl bg-[#131519] border border-white/10 shrink-0 gap-1 sm:gap-0">
          <button
            type="button"
            onClick={() => setActiveTab("editor")}
            className={`px-2.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition cursor-pointer ${
              activeTab === "editor"
                ? "bg-[#e50914] text-white shadow"
                : "text-gray-300 hover:text-white"
            }`}
          >
            Agregar / Editar
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("library")}
            className={`px-2.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition cursor-pointer ${
              activeTab === "library"
                ? "bg-[#e50914] text-white shadow"
                : "text-gray-300 hover:text-white"
            }`}
          >
            Biblioteca ({library.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("pending")}
            className={`px-2.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-bold transition cursor-pointer inline-flex items-center justify-center gap-1.5 ${
              activeTab === "pending"
                ? "bg-[#e50914] text-white shadow"
                : "text-gray-300 hover:text-white"
            }`}
          >
            <span>Pendientes</span>
            <span
              className={`px-1.5 py-0.5 rounded-md text-[11px] font-extrabold ${
                activeTab === "pending"
                  ? "bg-black/25 text-white"
                  : pendingReviews.length > 0
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-white/10 text-gray-400"
              }`}
            >
              {pendingReviews.length}
            </span>
          </button>
        </div>
      </div>

      {/* Global feedback banners */}
      {errorMessage && (
        <div className="mb-5 flex items-start gap-2.5 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs sm:text-sm text-red-200">
          <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span className="flex-1">{errorMessage}</span>
        </div>
      )}

      {successMessage && (
        <div className="mb-5 flex items-start gap-2.5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs sm:text-sm text-emerald-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span className="flex-1">{successMessage}</span>
        </div>
      )}

      {/* ── TAB 1: EDITOR WORKSPACE ── */}
      {activeTab === "editor" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT COLUMN: TMDB Search + Selected Title & Episodes */}
          <div className="lg:col-span-5 space-y-5 min-w-0">
            {/* Search TMDB card */}
            <section className="rounded-2xl bg-[#131519] border border-white/10 p-4 space-y-3">
              <label className="block text-xs font-bold text-gray-300 uppercase tracking-wider">
                Buscar película o serie en TMDB
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={tmdbQuery}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setTmdbQuery(nextVal);
                    if (nextVal.trim().length < 2) {
                      setTmdbResults([]);
                      setSearchingTmdb(false);
                    }
                  }}
                  placeholder="Ej. El diario de un chico en apuros, Dexter..."
                  className="w-full pl-10 pr-9 py-2.5 rounded-xl bg-[#0b0d11] border border-white/15 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#e50914] transition"
                />
                {searchingTmdb && (
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    <Spinner size="sm" className="!w-4 !h-4" />
                  </div>
                )}
              </div>

              {tmdbResults.length > 0 && (
                <ul className="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
                  {tmdbResults.map((item) => (
                    <li key={`${item.mediaType}:${item.tmdbId}`}>
                      <button
                        type="button"
                        onClick={() =>
                          void handleSelectTmdbTarget(item.mediaType, item.tmdbId)
                        }
                        className="w-full flex items-center gap-3 p-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.09] border border-white/[0.06] text-left transition cursor-pointer"
                      >
                        <div className="relative w-10 h-14 rounded-lg overflow-hidden bg-white/[0.06] shrink-0">
                          <Image
                            src={item.image || DEFAULT_POSTER}
                            alt={item.title}
                            fill
                            sizes="40px"
                            unoptimized
                            className="object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-white truncate">
                            {item.title}
                          </p>
                          <div className="flex items-center gap-2 text-xs text-gray-400 mt-0.5">
                            <span className="inline-flex items-center gap-1">
                              {item.mediaType === "serie" ? (
                                <Tv className="w-3 h-3 text-[#e50914]" />
                              ) : (
                                <Film className="w-3 h-3 text-[#e50914]" />
                              )}
                              {item.mediaType === "serie" ? "Serie" : "Película"}
                            </span>
                            {item.year && <span>· {item.year}</span>}
                          </div>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Selected Target Card + Series Episode Picker */}
            {loadingTarget ? (
              <div className="rounded-2xl bg-[#131519] border border-white/10 p-6 flex items-center justify-center gap-3 text-sm text-gray-300">
                <Spinner size="sm" />
                <span>Cargando ficha de TMDB...</span>
              </div>
            ) : target ? (
              <section className="rounded-2xl bg-[#131519] border border-white/10 p-4 space-y-4">
                <div className="flex items-start gap-3.5">
                  <div className="relative w-16 h-24 rounded-xl overflow-hidden bg-white/[0.06] shrink-0 border border-white/10">
                    <Image
                      src={target.posterUrl || DEFAULT_POSTER}
                      alt={target.title}
                      fill
                      sizes="64px"
                      unoptimized
                      className="object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold uppercase px-2 py-0.5 rounded bg-[#e50914]/20 text-[#ff6b72] border border-[#e50914]/30">
                        {target.mediaType === "serie" ? "Serie" : "Película"}
                      </span>
                      {target.year && (
                        <span className="text-xs text-gray-400">{target.year}</span>
                      )}
                      {target.runtimeMinutes && (
                        <span className="text-xs text-gray-400">
                          · {target.runtimeMinutes} min
                        </span>
                      )}
                    </div>
                    <h2 className="font-poppins text-base sm:text-lg font-bold text-white leading-snug mt-1">
                      {target.title}
                    </h2>
                    {detailHref && (
                      <Link
                        href={detailHref}
                        className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-white mt-2 transition"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Ir a la ficha</span>
                      </Link>
                    )}
                  </div>
                </div>

                {/* Series real season & episode selector */}
                {target.mediaType === "serie" && target.seasons.length > 0 && (
                  <div className="pt-3 border-t border-white/[0.08] space-y-3">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 custom-scrollbar">
                      {target.seasons.map((seasonItem) => {
                        const isSelected =
                          seasonItem.seasonNumber === selectedSeason;
                        const seasonSavedTotal = seasonItem.episodes.reduce(
                          (acc, ep) => acc + (ep.savedCount > 0 ? 1 : 0),
                          0,
                        );
                        return (
                          <button
                            key={seasonItem.seasonNumber}
                            type="button"
                            onClick={() =>
                              void handleSelectSeason(seasonItem.seasonNumber)
                            }
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition cursor-pointer border shrink-0 ${
                              isSelected
                                ? "bg-[#e50914] border-[#e50914] text-white"
                                : "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-white/[0.09]"
                            }`}
                          >
                            T{seasonItem.seasonNumber}
                            {seasonSavedTotal > 0 ? ` (${seasonSavedTotal})` : ""}
                          </button>
                        );
                      })}
                    </div>

                    {activeSeasonGroup && (
                      <ul className="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
                        {activeSeasonGroup.episodes.map((ep) => {
                          const isSelected =
                            ep.season === selectedSeason &&
                            ep.episode === selectedEpisode;
                          return (
                            <li key={`${ep.season}:${ep.episode}`}>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleSelectEpisode(ep.season, ep.episode)
                                }
                                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-xs sm:text-sm transition cursor-pointer border ${
                                  isSelected
                                    ? "bg-white/[0.11] border-[#e50914] text-white font-semibold"
                                    : "bg-white/[0.03] border-white/[0.06] text-gray-300 hover:bg-white/[0.07]"
                                }`}
                              >
                                <span className="truncate">
                                  <span className="text-gray-400 font-mono mr-2">
                                    {ep.numberEpisode}
                                  </span>
                                  {ep.title}
                                </span>
                                {ep.savedCount > 0 && (
                                  <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[11px] font-bold shrink-0">
                                    <Check className="w-3 h-3" />
                                    {ep.savedCount}
                                  </span>
                                )}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <div className="rounded-2xl bg-[#131519] border border-dashed border-white/15 p-6 text-center space-y-2">
                <FolderOpen className="w-8 h-8 text-gray-500 mx-auto" />
                <p className="text-sm font-semibold text-gray-200">
                  Ningún título seleccionado
                </p>
                <p className="text-xs text-gray-400">
                  Usa el buscador de arriba para elegir una película o serie y agregarle fuentes.
                </p>
              </div>
            )}

            {/* Desktop quick-access library list in left column */}
            {library.length > 0 && (
              <section className="hidden lg:block rounded-2xl bg-[#131519] border border-white/10 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold text-gray-300 uppercase tracking-wider">
                    Biblioteca reciente ({library.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab("library")}
                    className="text-xs font-semibold text-[#e50914] hover:text-red-400 transition cursor-pointer"
                  >
                    Ver todas →
                  </button>
                </div>
                <ul className="space-y-1.5 max-h-60 overflow-y-auto custom-scrollbar pr-1">
                  {library.slice(0, 8).map((item) => {
                    const titleLabel =
                      item.mediaTitle || item.videoTitle || `TMDB #${item.tmdbId}`;
                    return (
                      <li key={`side:${item.id}`}>
                        <button
                          type="button"
                          onClick={() =>
                            void handleSelectTmdbTarget(
                              item.mediaType,
                              item.tmdbId,
                              item.mediaType === "serie" ? item.season : undefined,
                              item.mediaType === "serie" ? item.episode : undefined,
                            )
                          }
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.06] text-left transition cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-white truncate">
                              {titleLabel}
                            </p>
                            <p className="text-[11px] text-gray-400 truncate">
                              {item.mediaType === "serie"
                                ? `T${item.season}E${item.episode} · `
                                : ""}
                              {item.hostName} · {item.language}
                            </p>
                          </div>
                          {item.maxQualityHeight && (
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${qualityBadgeClass(item.maxQualityHeight)}`}
                            >
                              {item.maxQualityHeight}p
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </div>

          {/* RIGHT COLUMN: Preview + Paste/Save + OK.ru Search + Active Target Saved Sources */}
          <div className="lg:col-span-7 space-y-5 min-w-0">
            <div ref={previewAnchorRef} />

            {preview && (
              <SourcePreviewPlayer
                key={`${preview.normalizedUrl}:${preview.streamUrl}`}
                preview={preview}
                saving={submitting}
                onSave={
                  target && previewSourceInput
                    ? () => void saveSourceInput(previewSourceInput)
                    : undefined
                }
                onClose={() => {
                  setPreview(null);
                  setPreviewSourceInput(null);
                }}
              />
            )}

            {/* Add / Paste Source Card */}
            <section className="rounded-2xl bg-[#131519] border border-white/10 p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-poppins text-sm sm:text-base font-bold text-white">
                    Agregar enlace o &lt;iframe&gt;
                  </h3>
                  {target && (
                    <p className="text-xs text-gray-400 mt-0.5">
                      Destino: <span className="text-gray-200 font-medium">{target.title}</span>
                      {target.mediaType === "serie" && (
                        <span>
                          {" "}
                          · T{selectedSeason}E{selectedEpisode}
                          {activeEpisodeInfo ? ` (${activeEpisodeInfo.title})` : ""}
                        </span>
                      )}
                    </p>
                  )}
                </div>
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveSourceInput(rawInput);
                }}
                className="space-y-3.5"
              >
                <input
                  type="text"
                  value={rawInput}
                  onChange={(e) => setRawInput(e.target.value)}
                  placeholder="Pega enlace de OK.ru, MediaFire, <iframe>, Vidara, VOE o .m3u8..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#0b0d11] border border-white/15 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#e50914] transition"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  {LANGUAGE_OPTIONS.map((lang) => {
                    const active = language === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        onClick={() => setLanguage(lang)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer border ${
                          active
                            ? "bg-[#e50914] border-[#e50914] text-white"
                            : "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-white/[0.08]"
                        }`}
                      >
                        {lang}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={!rawInput.trim() || previewingKey === "manual"}
                    onClick={() => void handlePreviewInput(rawInput, "manual")}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold transition cursor-pointer"
                  >
                    {previewingKey === "manual" ? (
                      <>
                        <Spinner size="sm" className="!w-4 !h-4" />
                        <span>Cargando preview...</span>
                      </>
                    ) : (
                      <>
                        <Eye className="w-4 h-4 text-[#e50914]" />
                        <span>Previsualizar</span>
                      </>
                    )}
                  </button>

                  <button
                    type="submit"
                    disabled={!target || !rawInput.trim() || submitting}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#e50914] hover:bg-[#b80710] disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-bold transition cursor-pointer"
                  >
                    {submitting ? (
                      <>
                        <Spinner size="sm" className="!w-4 !h-4" />
                        <span>Probando y guardando...</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-4 h-4" />
                        <span>Probar y guardar</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </section>

            {/* On-demand OK.ru Search + Quality Filter */}
            {target && (
              <section className="rounded-2xl bg-[#131519] border border-white/10 p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="font-poppins text-sm sm:text-base font-bold text-white">
                      Sugerencias en OK.ru
                    </h3>
                    <p className="text-xs text-gray-400">
                      Búsqueda bajo demanda con calidad real y duración detectada.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={searchingOkRu}
                    onClick={() => void handleSearchOkRu()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 text-xs sm:text-sm font-semibold text-white transition cursor-pointer disabled:opacity-50"
                  >
                    {searchingOkRu ? (
                      <Spinner size="sm" className="!w-4 !h-4" />
                    ) : (
                      <Search className="w-4 h-4 text-[#e50914]" />
                    )}
                    <span>{searchingOkRu ? "Buscando..." : "Buscar en OK.ru"}</span>
                  </button>
                </div>

                {/* Quality filter pills */}
                {okRuSuggestions && okRuSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {QUALITY_FILTER_OPTIONS.map((opt) => {
                        const active = okRuMinQuality === opt.minHeight;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => setOkRuMinQuality(opt.minHeight)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                              active
                                ? "bg-[#e50914] border-[#e50914] text-white"
                                : "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-white/[0.08]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <span className="text-[11px] text-gray-400">
                      Mostrando {filteredOkRuSuggestions?.length ?? 0} de {okRuSuggestions.length}
                    </span>
                  </div>
                )}

                {okRuWarning && (
                  <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>{okRuWarning}</span>
                  </div>
                )}

                {filteredOkRuSuggestions !== null &&
                  filteredOkRuSuggestions.length === 0 &&
                  !okRuWarning && (
                    <p className="text-xs text-gray-400">
                      {okRuSuggestions && okRuSuggestions.length > 0
                        ? "Ninguna sugerencia cumple con el filtro de calidad seleccionado. Baja el filtro a 'Todas' para ver los demás resultados."
                        : "No se encontraron sugerencias reproducibles en OK.ru. Puedes pegar un enlace manualmente arriba."}
                    </p>
                  )}

                {filteredOkRuSuggestions && filteredOkRuSuggestions.length > 0 && (
                  <ul className="space-y-2.5">
                    {filteredOkRuSuggestions.map((item) => {
                      const durationText = formatDurationMinutes(item.durationSeconds);
                      const isPreviewingThis = previewingKey === `okru:${item.videoId}`;
                      const isSavingThis = savingSuggestionId === item.videoId;
                      return (
                        <li
                          key={item.videoId}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-white/[0.03] border border-white/[0.08]"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs sm:text-sm font-medium text-white truncate">
                              {item.title}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[11px]">
                              <span
                                className={`px-2 py-0.5 rounded font-bold ${qualityBadgeClass(item.maxQualityHeight)}`}
                              >
                                {item.maxQualityHeight ? `${item.maxQualityHeight}p` : "Calidad ?"}
                              </span>
                              {durationText && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.06] text-gray-200">
                                  <Clock className="w-3 h-3" />
                                  {durationText}
                                </span>
                              )}
                              {item.hasHls && (
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold">
                                  HLS
                                </span>
                              )}
                              <span className="text-gray-500 truncate">
                                #{item.videoId}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={Boolean(previewingKey)}
                              onClick={() =>
                                void handlePreviewInput(
                                  item.embedUrl,
                                  `okru:${item.videoId}`,
                                )
                              }
                              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50"
                            >
                              {isPreviewingThis ? (
                                <Spinner size="sm" className="!w-3.5 !h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                              <span>Ver</span>
                            </button>

                            <button
                              type="button"
                              disabled={submitting || Boolean(savingSuggestionId)}
                              onClick={() =>
                                void saveSourceInput(item.embedUrl, item.videoId)
                              }
                              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-[#e50914] hover:bg-[#b80710] disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
                            >
                              {isSavingThis ? (
                                <Spinner size="sm" className="!w-3.5 !h-3.5" />
                              ) : (
                                <Plus className="w-3.5 h-3.5" />
                              )}
                              <span>Usar</span>
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}

            {/* Saved sources for active target */}
            {target && (
              <section className="rounded-2xl bg-[#131519] border border-white/10 p-4 sm:p-5 space-y-3">
                <h3 className="font-poppins text-sm sm:text-base font-bold text-white">
                  Fuentes guardadas para este{" "}
                  {target.mediaType === "serie"
                    ? `episodio (T${selectedSeason}E${selectedEpisode})`
                    : "título"}{" "}
                  ({targetSources.length})
                </h3>

                {loadingTargetSources ? (
                  <div className="flex items-center gap-2 text-xs text-gray-400 py-2">
                    <Spinner size="sm" className="!w-4 !h-4" />
                    <span>Cargando fuentes...</span>
                  </div>
                ) : targetSources.length === 0 ? (
                  <p className="text-xs text-gray-500">
                    Todavía no hay fuentes personalizadas guardadas aquí.
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {targetSources.map((src) => {
                      const durationText = formatDurationMinutes(src.durationSeconds);
                      const isPreviewingThis = previewingKey === `saved:${src.id}`;
                      return (
                        <li
                          key={src.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-white/[0.04] border border-white/[0.08]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#e50914] text-white">
                                {src.hostName}
                              </span>
                              {src.maxQualityHeight && (
                                <span
                                  className={`text-[11px] font-bold px-2 py-0.5 rounded ${qualityBadgeClass(src.maxQualityHeight)}`}
                                >
                                  {src.maxQualityHeight}p
                                </span>
                              )}
                              <span className="text-xs font-semibold text-white truncate">
                                {src.label}
                              </span>
                              {durationText && (
                                <span className="text-[11px] text-gray-400">
                                  · {durationText}
                                </span>
                              )}
                            </div>
                            {src.videoTitle && (
                              <p className="text-xs text-gray-300 truncate mt-1">
                                {src.videoTitle}
                              </p>
                            )}
                            <p className="text-[11px] text-gray-500 truncate mt-0.5">
                              {src.sourceUrl}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={Boolean(previewingKey)}
                              onClick={() =>
                                void handlePreviewInput(
                                  src.sourceUrl,
                                  `saved:${src.id}`,
                                )
                              }
                              title="Previsualizar"
                              className="p-2 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-gray-200 transition cursor-pointer disabled:opacity-50"
                            >
                              {isPreviewingThis ? (
                                <Spinner size="sm" className="!w-4 !h-4" />
                              ) : (
                                <Eye className="w-4 h-4" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === src.id}
                              onClick={() => void handleDeleteSource(src)}
                              title="Eliminar fuente"
                              className="p-2 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition cursor-pointer disabled:opacity-50"
                            >
                              {deletingId === src.id ? (
                                <Spinner size="sm" className="!w-4 !h-4" />
                              ) : (
                                <Trash2 className="w-4 h-4" />
                              )}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </div>
        </div>
      )}

      {/* ── TAB 2: GLOBAL LIBRARY ── */}
      {activeTab === "library" && (
        <div className="space-y-5">
          <div ref={libraryPreviewAnchorRef} />

          {preview && (
            <SourcePreviewPlayer
              key={`${preview.normalizedUrl}:${preview.streamUrl}`}
              preview={preview}
              onClose={() => {
                setPreview(null);
                setPreviewSourceInput(null);
              }}
            />
          )}

          {/* Filter bar */}
          <div className="rounded-2xl bg-[#131519] border border-white/10 p-4 flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-gray-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={librarySearch}
                onChange={(e) => setLibrarySearch(e.target.value)}
                placeholder="Filtrar por título, servidor, idioma o TMDB ID..."
                className="w-full pl-10 pr-4 py-2 rounded-xl bg-[#0b0d11] border border-white/15 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#e50914]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: "all", label: "Todas" },
                  { id: "movie", label: "Películas" },
                  { id: "serie", label: "Series" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setLibraryTypeFilter(opt.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                    libraryTypeFilter === opt.id
                      ? "bg-[#e50914] border-[#e50914] text-white"
                      : "bg-white/[0.04] border-white/10 text-gray-300 hover:bg-white/[0.08]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}

              <select
                aria-label="Calidad mínima"
                value={libraryMinQuality}
                onChange={(e) =>
                  setLibraryMinQuality(Number.parseInt(e.target.value, 10) || 0)
                }
                className="px-3 py-1.5 rounded-lg bg-[#0b0d11] border border-white/15 text-xs font-semibold text-gray-200 focus:outline-none focus:border-[#e50914]"
              >
                <option value={0}>Cualquier calidad</option>
                <option value={480}>≥ 480p</option>
                <option value={720}>≥ 720p</option>
                <option value={1080}>1080p+</option>
              </select>
            </div>
          </div>

          {filteredLibrary.length === 0 ? (
            <div className="rounded-2xl bg-[#131519] border border-dashed border-white/15 p-10 text-center space-y-3">
              <FolderOpen className="w-10 h-10 text-gray-500 mx-auto" />
              <p className="text-sm font-semibold text-gray-200">
                {library.length === 0
                  ? "Aún no has guardado fuentes personalizadas."
                  : "Ninguna fuente coincide con los filtros actuales."}
              </p>
              <button
                type="button"
                onClick={() => setActiveTab("editor")}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#e50914] hover:bg-[#b80710] text-white text-sm font-bold transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Agregar primera fuente</span>
              </button>
            </div>
          ) : (
            <ul className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredLibrary.map((item) => {
                const displayTitle =
                  item.mediaTitle || item.videoTitle || `TMDB #${item.tmdbId}`;
                const itemHref = `/${item.mediaType === "serie" ? "serie" : "pelicula"}/tmdb--${item.tmdbId}`;
                const durationText = formatDurationMinutes(item.durationSeconds);
                const isPreviewingThis = previewingKey === `lib:${item.id}`;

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
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#e50914] text-white">
                          {item.hostName}
                        </span>
                        {item.maxQualityHeight && (
                          <span
                            className={`text-[11px] font-bold px-2 py-0.5 rounded ${qualityBadgeClass(item.maxQualityHeight)}`}
                          >
                            {item.maxQualityHeight}p
                          </span>
                        )}
                        {item.mediaType === "serie" && (
                          <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-white/[0.08] text-gray-200">
                            T{item.season}E{item.episode}
                          </span>
                        )}
                      </div>

                      <p className="text-sm font-bold text-white truncate">
                        {displayTitle}
                        {item.mediaYear ? ` (${item.mediaYear})` : ""}
                      </p>

                      <p className="text-xs text-gray-400 truncate">
                        {item.label}
                        {durationText ? ` · ${durationText}` : ""}
                      </p>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            void handleSelectTmdbTarget(
                              item.mediaType,
                              item.tmdbId,
                              item.mediaType === "serie" ? item.season : undefined,
                              item.mediaType === "serie" ? item.episode : undefined,
                            )
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] text-xs font-semibold text-white transition cursor-pointer"
                        >
                          Administrar
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(previewingKey)}
                          onClick={() =>
                            void handlePreviewInput(
                              item.sourceUrl,
                              `lib:${item.id}`,
                              "library",
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-medium text-gray-200 transition cursor-pointer disabled:opacity-50"
                        >
                          {isPreviewingThis ? (
                            <Spinner size="sm" className="!w-3.5 !h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                          <span>Ver</span>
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
                          disabled={deletingId === item.id}
                          onClick={() => void handleDeleteSource(item)}
                          title="Eliminar fuente"
                          className="ml-auto p-1.5 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition cursor-pointer disabled:opacity-50"
                        >
                          {deletingId === item.id ? (
                            <Spinner size="sm" className="!w-3.5 !h-3.5" />
                          ) : (
                            <Trash2 className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {/* ── TAB 3: PENDING REVIEW ── */}
      {activeTab === "pending" && (
        <PendingReviewTab
          items={pendingReviews}
          dismissingId={dismissingPendingId}
          onAddSource={(item) =>
            void handleSelectTmdbTarget(
              item.mediaType,
              item.tmdbId,
              item.mediaType === "serie" ? item.season : undefined,
              item.mediaType === "serie" ? item.episode : undefined,
            )
          }
          onDismiss={(item) => void handleDismissPending(item)}
        />
      )}
    </div>
  );
}
