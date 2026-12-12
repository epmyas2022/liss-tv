"use client";

import Image from "next/image";
import { AlertCircle, Check, Film, Play, RefreshCw, Server, X } from "lucide-react";
import type { AlternateProviderMatch } from "@/services/cross-provider.service";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { Spinner } from "./Spinner";

export interface AlternateProvidersPanelProps {
  mode: "overlay" | "inline";
  contentTitle?: string;
  alternatives: AlternateProviderMatch[];
  loading: boolean;
  searchError?: string | null;
  resolvingProvider: string | null;
  activeProvider: string | null;
  itemErrors: Record<string, string>;
  onSelect: (match: AlternateProviderMatch) => void;
  onRetrySearch?: () => void;
  onClose?: () => void;
}

function SkeletonCard() {
  return (
    <div className="relative overflow-hidden flex items-center gap-3.5 p-2.5 rounded-xl bg-white/[0.04] border border-white/[0.06]">
      <div className="w-11 h-16 rounded-lg bg-white/[0.07] shrink-0" />
      <div className="flex-1 min-w-0 space-y-2 py-1">
        <div className="h-3 w-20 rounded-full bg-white/[0.09]" />
        <div className="h-4 w-3/4 rounded bg-white/[0.07]" />
        <div className="h-2.5 w-12 rounded bg-white/[0.05]" />
      </div>
      <div
        className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/[0.07] to-transparent"
        style={{ animation: "shimmer 1.6s infinite" }}
      />
    </div>
  );
}

export function AlternateProvidersPanel({
  mode,
  contentTitle,
  alternatives,
  loading,
  searchError,
  resolvingProvider,
  activeProvider,
  itemErrors,
  onSelect,
  onRetrySearch,
  onClose,
}: AlternateProvidersPanelProps) {
  const isOverlay = mode === "overlay";
  const panelClasses = isOverlay
    ? "fixed inset-x-0 bottom-0 sm:inset-y-0 sm:right-0 sm:left-auto z-50 w-full sm:w-[390px] max-h-[78dvh] sm:max-h-none flex flex-col rounded-t-3xl sm:rounded-none bg-[#0f1115]/96 border-t sm:border-t-0 sm:border-l border-white/[0.10] shadow-[0_-16px_48px_rgba(0,0,0,0.85)] sm:shadow-[-24px_0_64px_rgba(0,0,0,0.88)] backdrop-blur-2xl overflow-hidden text-left"
    : "w-full max-w-xl flex flex-col rounded-2xl bg-[#131519]/90 border border-white/[0.09] shadow-[0_20px_50px_rgba(0,0,0,0.75)] backdrop-blur-xl overflow-hidden text-left";

  const panelBody = (
    <div
      className={panelClasses}
      role="dialog"
      aria-modal={isOverlay || undefined}
      aria-label="Fuentes alternativas disponibles"
    >
      {/* Mobile drag handle */}
      {isOverlay && (
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <div className="w-10 h-1 rounded-full bg-white/20" />
        </div>
      )}

      {/* Header */}
      <div className="px-5 py-4 border-b border-white/[0.07] bg-gradient-to-b from-white/[0.03] to-transparent flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-[#e50914]/15 border border-[#e50914]/30">
              <Server className="w-3.5 h-3.5 text-[#e50914]" />
            </span>
            <h2 className="text-sm font-semibold tracking-tight text-white">
              Cambiar fuente de video
            </h2>
          </div>
          {contentTitle && (
            <p className="text-xs text-gray-400 truncate mt-1 pl-8">
              {contentTitle}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onRetrySearch && !loading && (
            <FocusElementProvider
              className="rounded-lg"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #e50914" }}
              onEnterPress={onRetrySearch}
            >
              <button
                type="button"
                onClick={onRetrySearch}
                title="Volver a buscar"
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </FocusElementProvider>
          )}
          {onClose && (
            <FocusElementProvider
              className="rounded-lg"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #e50914" }}
              onEnterPress={onClose}
            >
              <button
                type="button"
                onClick={onClose}
                title="Cerrar"
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="p-4 overflow-y-auto custom-scrollbar">
        {loading ? (
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-xs text-gray-400 pb-1">
              <Spinner size="sm" className="!w-3.5 !h-3.5" />
              <span>Buscando en otros servidores...</span>
            </div>
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        ) : searchError ? (
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300 text-xs">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{searchError}</span>
          </div>
        ) : alternatives.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-7 px-4 text-center gap-2">
            <div className="w-10 h-10 rounded-full bg-white/[0.05] border border-white/[0.08] flex items-center justify-center">
              <Film className="w-4 h-4 text-gray-400" />
            </div>
            <p className="text-sm font-medium text-gray-200">
              Sin coincidencias disponibles
            </p>
            <p className="text-xs text-gray-500 max-w-xs">
              No encontramos este título en los demás servidores habilitados en este momento.
            </p>
          </div>
        ) : (
          <ul
            className={
              isOverlay
                ? "flex flex-col gap-2.5"
                : "grid grid-cols-1 sm:grid-cols-2 gap-2.5"
            }
          >
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);

              return (
                <li key={`${item.provider}:${item.link}`}>
                  <FocusElementProvider
                    className="rounded-xl"
                    strokeSize={0}
                    styleFocus={{
                      outline: "2px solid #e50914",
                      outlineOffset: "1px",
                    }}
                    onEnterPress={() => {
                      if (!isDisabled) onSelect(item);
                    }}
                  >
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onSelect(item)}
                      className={`group w-full text-left p-2.5 rounded-xl border transition-all duration-200 flex items-center gap-3.5 ${
                        isActive
                          ? "bg-[#e50914]/[0.14] border-[#e50914]/60 shadow-[0_0_24px_rgba(229,9,20,0.18)]"
                          : "bg-white/[0.03] hover:bg-[#1c1f26] border-white/[0.07] hover:border-white/20"
                      } ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      {/* Poster Thumbnail */}
                      <div className="relative w-11 h-16 rounded-lg overflow-hidden bg-white/[0.06] border border-white/[0.08] shrink-0 flex items-center justify-center">
                        {item.image ? (
                          <Image
                            src={item.image}
                            alt={item.title}
                            fill
                            sizes="44px"
                            unoptimized
                            className="object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <Film className="w-4 h-4 text-gray-500" />
                        )}
                      </div>

                      {/* Metadata */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${
                              isActive
                                ? "bg-[#e50914] text-white"
                                : "bg-white/[0.08] text-gray-200 group-hover:bg-[#e50914]/20 group-hover:text-red-300"
                            } transition-colors`}
                          >
                            {item.providerName}
                          </span>
                          {item.year && (
                            <span className="text-[11px] font-medium text-gray-400">
                              {item.year}
                            </span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-white truncate mt-1">
                          {item.title}
                        </p>
                        {itemError ? (
                          <p className="text-[11px] text-red-400 mt-1 line-clamp-2">
                            {itemError}
                          </p>
                        ) : (
                          <p className="text-[11px] text-gray-400 mt-0.5">
                            {isResolving
                              ? "Cargando fuente..."
                              : isActive
                                ? "Reproduciendo ahora"
                                : "Tocar para reproducir"}
                          </p>
                        )}
                      </div>

                      {/* Action Indicator */}
                      <div className="shrink-0 pr-0.5">
                        {isResolving ? (
                          <Spinner size="sm" className="!w-5 !h-5" />
                        ) : isActive ? (
                          <span className="w-7 h-7 rounded-full bg-[#e50914] text-white flex items-center justify-center shadow-lg">
                            <Check className="w-3.5 h-3.5" />
                          </span>
                        ) : (
                          <span className="w-7 h-7 rounded-full bg-white/[0.06] group-hover:bg-[#e50914] text-gray-300 group-hover:text-white flex items-center justify-center transition-colors">
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          </span>
                        )}
                      </div>
                    </button>
                  </FocusElementProvider>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );

  if (isOverlay && onClose) {
    return (
      <>
        <div
          className="fixed inset-0 z-40 bg-black/60 backdrop-blur-[3px] transition-opacity"
          onClick={onClose}
        />
        {panelBody}
      </>
    );
  }

  return panelBody;
}
