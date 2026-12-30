"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Link2,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  addCustomSourceAction,
  listCustomSourcesAction,
  removeCustomSourceAction,
  searchOkRuSuggestionsAction,
} from "@/app/actions/custom-sources";
import type { CustomSourceRecord } from "@/services/custom-source.store";
import type { OkRuSuggestion } from "@/services/okru-search.service";
import type { MediaType } from "@/types/movie";
import { Spinner } from "./Spinner";

const LANGUAGE_OPTIONS = ["Latino", "Español", "Sub", "Original"] as const;

export interface CustomSourcesModalProps {
  open: boolean;
  onClose: () => void;
  mediaType: MediaType;
  tmdbId: number;
  title: string;
  year?: string;
  runtimeMinutes?: number;
  initialSeason?: number;
  initialEpisode?: number;
  onChanged?: () => void;
}

function formatDurationMinutes(seconds: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "<1 min";
  return `${minutes} min`;
}

export function CustomSourcesModal(props: CustomSourcesModalProps) {
  if (!props.open) return null;
  const resetKey = `${props.mediaType}:${props.tmdbId}:${props.initialSeason ?? 1}:${props.initialEpisode ?? 1}`;
  return <CustomSourcesModalContent key={resetKey} {...props} />;
}

function CustomSourcesModalContent({
  onClose,
  mediaType,
  tmdbId,
  title,
  year,
  runtimeMinutes,
  initialSeason,
  initialEpisode,
  onChanged,
}: CustomSourcesModalProps) {
  const defaultSeason =
    initialSeason && initialSeason > 0 ? initialSeason : 1;
  const defaultEpisode =
    initialEpisode && initialEpisode > 0 ? initialEpisode : 1;
  const [season, setSeason] = useState<number>(defaultSeason);
  const [episode, setEpisode] = useState<number>(defaultEpisode);
  const [seasonDraft, setSeasonDraft] = useState<string>(String(defaultSeason));
  const [episodeDraft, setEpisodeDraft] = useState<string>(String(defaultEpisode));
  const [rawInput, setRawInput] = useState("");
  const [language, setLanguage] = useState<string>(LANGUAGE_OPTIONS[0]);
  const [sources, setSources] = useState<CustomSourceRecord[]>([]);
  const [loadedTargetKey, setLoadedTargetKey] = useState<string | null>(null);
  const [refreshCounter, setRefreshCounter] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{
    label: string;
    videoTitle: string;
    durationText: string | null;
  } | null>(null);

  const [searchingOkRu, setSearchingOkRu] = useState(false);
  const [okRuSuggestions, setOkRuSuggestions] = useState<OkRuSuggestion[] | null>(null);
  const [okRuWarning, setOkRuWarning] = useState<string | null>(null);
  const [savingSuggestionId, setSavingSuggestionId] = useState<string | null>(null);

  const currentTargetKey =
    tmdbId > 0
      ? `${mediaType}:${tmdbId}:${mediaType === "serie" ? season : 0}:${mediaType === "serie" ? episode : 0}:${refreshCounter}`
      : null;
  const loadingList = currentTargetKey !== null && loadedTargetKey !== currentTargetKey;

  const updateEpisodeCoords = (nextSeason: number, nextEpisode: number) => {
    setSeason(nextSeason);
    setEpisode(nextEpisode);
    setOkRuSuggestions(null);
    setOkRuWarning(null);
    setSuccessInfo(null);
    setErrorMessage(null);
  };

  useEffect(() => {
    if (!currentTargetKey || tmdbId <= 0) return;
    let cancelled = false;

    void listCustomSourcesAction({
      mediaType,
      tmdbId,
      ...(mediaType === "serie" ? { season, episode } : {}),
    })
      .then((result) => {
        if (cancelled) return;
        if ("sources" in result) {
          setSources(result.sources);
        } else {
          setErrorMessage(result.error);
        }
        setLoadedTargetKey(currentTargetKey);
      })
      .catch(() => {
        if (cancelled) return;
        setErrorMessage("No se pudieron cargar las fuentes guardadas.");
        setLoadedTargetKey(currentTargetKey);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTargetKey, mediaType, tmdbId, season, episode]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const saveSourceInput = async (inputText: string, suggestionId?: string) => {
    const trimmed = inputText.trim();
    if (!trimmed) {
      setErrorMessage("Pega un enlace o código <iframe> antes de guardar.");
      return;
    }

    setErrorMessage(null);
    setSuccessInfo(null);
    if (suggestionId) {
      setSavingSuggestionId(suggestionId);
    } else {
      setSubmitting(true);
    }

    try {
      const result = await addCustomSourceAction({
        mediaType,
        tmdbId,
        ...(mediaType === "serie" ? { season, episode } : {}),
        rawInput: trimmed,
        language,
      });

      if ("error" in result) {
        setErrorMessage(result.error);
        return;
      }

      setRawInput("");
      setSuccessInfo({
        label: result.source.label,
        videoTitle: result.source.videoTitle,
        durationText: formatDurationMinutes(result.source.durationSeconds),
      });
      setRefreshCounter((c) => c + 1);
      onChanged?.();
    } catch {
      setErrorMessage("Ocurrió un error inesperado al probar y guardar la fuente.");
    } finally {
      setSubmitting(false);
      setSavingSuggestionId(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    await saveSourceInput(rawInput);
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setErrorMessage(null);
    try {
      const result = await removeCustomSourceAction(id);
      if ("error" in result) {
        setErrorMessage(result.error);
        return;
      }
      setSources((prev) => prev.filter((item) => item.id !== id));
      onChanged?.();
    } catch {
      setErrorMessage("No se pudo eliminar la fuente.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleSearchOkRu = async () => {
    setSearchingOkRu(true);
    setOkRuWarning(null);
    setErrorMessage(null);
    try {
      const result = await searchOkRuSuggestionsAction({
        title,
        year,
        mediaType,
        runtimeMinutes,
        ...(mediaType === "serie" ? { season, episode } : {}),
      });
      if ("error" in result) {
        setOkRuWarning(result.error);
        setOkRuSuggestions([]);
        return;
      }
      setOkRuSuggestions(result.suggestions);
      if (result.warning) {
        setOkRuWarning(result.warning);
      }
    } catch {
      setOkRuWarning("No se pudo buscar en OK.ru en este momento.");
      setOkRuSuggestions([]);
    } finally {
      setSearchingOkRu(false);
    }
  };

  const handleUseSuggestion = async (suggestion: OkRuSuggestion) => {
    setRawInput(suggestion.embedUrl);
    await saveSourceInput(suggestion.embedUrl, suggestion.videoId);
  };

  return (
    <div
      className="fixed inset-0 z-[10050] flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal={true}
      aria-label={`Mis fuentes para ${title}`}
    >
      <div className="w-full sm:max-w-xl max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-[#131519] border border-white/10 shadow-2xl text-white overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2.5">
            <Link2 className="w-5 h-5 text-[#e50914] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-poppins text-base font-bold text-white truncate">
                Mis fuentes
              </h2>
              <p className="text-xs text-gray-400 truncate">
                {title}
                {year ? ` (${year})` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="p-5 space-y-5 overflow-y-auto overscroll-contain custom-scrollbar flex-1 text-left">
          {/* Series Season/Episode selector */}
          {mediaType === "serie" && (
            <div className="flex items-center gap-3 p-3 rounded-xl bg-white/[0.03] border border-white/[0.08]">
              <label className="flex items-center gap-2 text-xs text-gray-300">
                <span>Temporada</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={seasonDraft}
                  onChange={(e) => {
                    const nextRaw = e.target.value;
                    setSeasonDraft(nextRaw);
                    const val = Number.parseInt(nextRaw, 10);
                    if (Number.isFinite(val) && val > 0) {
                      updateEpisodeCoords(Math.min(99, val), episode);
                    }
                  }}
                  onBlur={() => {
                    const val = Number.parseInt(seasonDraft, 10);
                    const clamped = Number.isFinite(val) && val > 0 ? Math.min(99, val) : 1;
                    setSeasonDraft(String(clamped));
                    if (clamped !== season) {
                      updateEpisodeCoords(clamped, episode);
                    }
                  }}
                  className="w-16 px-2.5 py-1.5 rounded-lg bg-[#0b0d11] border border-white/15 text-white text-sm text-center focus:outline-none focus:border-[#e50914]"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-gray-300">
                <span>Episodio</span>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={episodeDraft}
                  onChange={(e) => {
                    const nextRaw = e.target.value;
                    setEpisodeDraft(nextRaw);
                    const val = Number.parseInt(nextRaw, 10);
                    if (Number.isFinite(val) && val > 0) {
                      updateEpisodeCoords(season, Math.min(999, val));
                    }
                  }}
                  onBlur={() => {
                    const val = Number.parseInt(episodeDraft, 10);
                    const clamped = Number.isFinite(val) && val > 0 ? Math.min(999, val) : 1;
                    setEpisodeDraft(String(clamped));
                    if (clamped !== episode) {
                      updateEpisodeCoords(season, clamped);
                    }
                  }}
                  className="w-16 px-2.5 py-1.5 rounded-lg bg-[#0b0d11] border border-white/15 text-white text-sm text-center focus:outline-none focus:border-[#e50914]"
                />
              </label>
            </div>
          )}

          {/* Add source form */}
          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-gray-300 mb-1.5">
                Enlace o código &lt;iframe&gt;
              </label>
              <input
                type="text"
                value={rawInput}
                onChange={(e) => setRawInput(e.target.value)}
                placeholder="Pega enlace de OK.ru, <iframe>, Vidara, VOE o .m3u8..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0b0d11] border border-white/15 text-sm text-white placeholder:text-gray-500 focus:outline-none focus:border-[#e50914] transition"
              />
            </div>

            {/* Language pills + Submit */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {LANGUAGE_OPTIONS.map((lang) => {
                  const active = language === lang;
                  return (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setLanguage(lang)}
                      className={`px-3 py-1 rounded-full text-xs font-semibold transition cursor-pointer border ${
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

              <button
                type="submit"
                disabled={submitting || !rawInput.trim()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#e50914] hover:bg-[#b80710] disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold transition cursor-pointer shrink-0"
              >
                {submitting ? (
                  <>
                    <Spinner size="sm" className="!w-4 !h-4" />
                    <span>Probando...</span>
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

          {/* Error / Success banners */}
          {errorMessage && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-200">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {successInfo && (
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold text-emerald-100">
                  Fuente guardada: {successInfo.label}
                </p>
                {(successInfo.videoTitle || successInfo.durationText) && (
                  <p className="text-emerald-200/80 truncate mt-0.5">
                    {successInfo.videoTitle}
                    {successInfo.durationText ? ` · ${successInfo.durationText}` : ""}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* On-demand OK.ru search helper */}
          <div className="pt-2 border-t border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-gray-300 uppercase tracking-wider">
                Sugerencias en OK.ru
              </span>
              <button
                type="button"
                disabled={searchingOkRu}
                onClick={() => void handleSearchOkRu()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/15 text-xs font-semibold text-white transition cursor-pointer disabled:opacity-50"
              >
                {searchingOkRu ? (
                  <Spinner size="sm" className="!w-3.5 !h-3.5" />
                ) : (
                  <Search className="w-3.5 h-3.5 text-[#e50914]" />
                )}
                <span>{searchingOkRu ? "Buscando..." : "Buscar en OK.ru"}</span>
              </button>
            </div>

            {okRuWarning && (
              <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>{okRuWarning}</span>
              </div>
            )}

            {okRuSuggestions !== null && okRuSuggestions.length === 0 && !okRuWarning && (
              <p className="text-xs text-gray-400">
                No se encontraron sugerencias reproducibles en OK.ru para este título. Puedes pegar el enlace manualmente arriba.
              </p>
            )}

            {okRuSuggestions && okRuSuggestions.length > 0 && (
              <ul className="space-y-2">
                {okRuSuggestions.map((item) => {
                  const durationText = formatDurationMinutes(item.durationSeconds);
                  const isSavingThis = savingSuggestionId === item.videoId;
                  return (
                    <li
                      key={item.videoId}
                      className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.08]"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs sm:text-sm font-medium text-white truncate">
                          {item.title}
                        </p>
                        <div className="flex items-center gap-2 mt-1 text-[11px] text-gray-400">
                          {durationText && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-200">
                              <Clock className="w-3 h-3" />
                              {durationText}
                            </span>
                          )}
                          {item.hasHls && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold">
                              HLS
                            </span>
                          )}
                          <span className="truncate text-gray-500">
                            ok.ru/videoembed/{item.videoId}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={submitting || Boolean(savingSuggestionId)}
                        onClick={() => void handleUseSuggestion(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#e50914] hover:bg-[#b80710] disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer shrink-0"
                      >
                        {isSavingThis ? (
                          <Spinner size="sm" className="!w-3.5 !h-3.5" />
                        ) : (
                          <Plus className="w-3.5 h-3.5" />
                        )}
                        <span>Usar</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Saved sources list */}
          <div className="pt-2 border-t border-white/[0.08] space-y-2.5">
            <h3 className="text-xs font-semibold text-gray-300 uppercase tracking-wider">
              Fuentes guardadas ({sources.length})
            </h3>

            {loadingList ? (
              <div className="flex items-center gap-2 text-xs text-gray-400 py-2">
                <Spinner size="sm" className="!w-4 !h-4" />
                <span>Cargando fuentes...</span>
              </div>
            ) : sources.length === 0 ? (
              <p className="text-xs text-gray-500 py-1">
                Aún no has guardado fuentes personalizadas para{" "}
                {mediaType === "serie"
                  ? `T${season}E${episode}`
                  : "esta película"}
                .
              </p>
            ) : (
              <ul className="space-y-2">
                {sources.map((src) => {
                  const durationText = formatDurationMinutes(src.durationSeconds);
                  return (
                    <li
                      key={src.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-white/[0.04] border border-white/[0.08]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#e50914] text-white shrink-0">
                            {src.hostName}
                          </span>
                          <span className="text-xs font-semibold text-white truncate">
                            {src.label}
                          </span>
                          {durationText && (
                            <span className="text-[11px] text-gray-400 shrink-0">
                              {durationText}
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
                      <button
                        type="button"
                        disabled={deletingId === src.id}
                        onClick={() => void handleDelete(src.id)}
                        title="Eliminar fuente"
                        className="p-2 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        {deletingId === src.id ? (
                          <Spinner size="sm" className="!w-4 !h-4" />
                        ) : (
                          <Trash2 className="w-4 h-4" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
