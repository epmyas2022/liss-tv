"use client";

import Image from "next/image";
import { Check, Layers, Play, Plus, RefreshCw, X } from "lucide-react";
import type { AlternateProviderMatch } from "@/services/cross-provider.service";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { Spinner } from "./Spinner";

const DEFAULT_PROVIDER_CARD_IMAGE = "/default-poster.svg";

export interface AlternateProvidersPanelProps {
  mode: "overlay" | "inline";
  contentTitle?: string;
  fallbackImage?: string;
  alternatives: AlternateProviderMatch[];
  loading: boolean;
  searchError?: string | null;
  resolvingProvider: string | null;
  activeProvider: string | null;
  itemErrors: Record<string, string>;
  onSelect: (match: AlternateProviderMatch) => void;
  onRetrySearch?: () => void;
  onOpenCustomSources?: () => void;
  onClose?: () => void;
}

function OverlaySkeletonRow() {
  return (
    <div className="relative overflow-hidden flex items-center gap-3.5 p-2.5 rounded-xl bg-white/[0.03] border border-white/[0.06]">
      <div className="w-11 h-16 rounded-lg bg-white/[0.08] shrink-0" />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="h-3.5 w-24 rounded bg-white/[0.09]" />
        <div className="h-3 w-3/4 rounded bg-white/[0.06]" />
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
  fallbackImage,
  alternatives,
  loading,
  searchError,
  resolvingProvider,
  activeProvider,
  itemErrors,
  onSelect,
  onRetrySearch,
  onOpenCustomSources,
  onClose,
}: AlternateProvidersPanelProps) {
  // ── INLINE MODE (Player Error Screen): Compact cards with movie thumbnails ──
  if (mode === "inline") {
    return (
      <div className="w-full max-w-lg pt-5 border-t border-white/10 text-left">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-medium text-gray-400">
            {loading
              ? "Buscando en otros servidores..."
              : "Probar en otro servidor"}
          </span>
          <div className="flex items-center gap-3">
            {onOpenCustomSources && (
              <FocusElementProvider
                className="rounded-lg"
                strokeSize={0}
                styleFocus={{ outline: "2px solid #e50914" }}
                onEnterPress={onOpenCustomSources}
              >
                <button
                  type="button"
                  onClick={onOpenCustomSources}
                  className="text-xs text-[#e50914] hover:text-red-400 font-semibold transition cursor-pointer inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Agregar fuente</span>
                </button>
              </FocusElementProvider>
            )}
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
                  className="text-xs text-gray-400 hover:text-white transition cursor-pointer inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Actualizar</span>
                </button>
              </FocusElementProvider>
            )}
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <OverlaySkeletonRow />
            <OverlaySkeletonRow />
          </div>
        ) : searchError ? (
          <p className="text-xs text-gray-500 text-center py-2">{searchError}</p>
        ) : alternatives.length === 0 ? (
          <p className="text-xs text-gray-500 text-center py-2">
            No se encontraron otros servidores para este título.
          </p>
        ) : (
          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);
              const cardImage = item.image || fallbackImage || DEFAULT_PROVIDER_CARD_IMAGE;

              return (
                <li key={`${item.provider}:${item.link}`} className="min-w-0">
                  <FocusElementProvider
                    className="rounded-xl w-full min-w-0"
                    strokeSize={0}
                    styleFocus={{ outline: "2px solid #e50914", outlineOffset: "2px" }}
                    onEnterPress={() => {
                      if (!isDisabled) onSelect(item);
                    }}
                  >
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onSelect(item)}
                      className={`group w-full overflow-hidden text-left p-2.5 rounded-xl border transition-all duration-200 flex items-center gap-3 ${
                        isActive
                          ? "bg-white/[0.09] border-[#e50914]/60"
                          : "bg-[#131519] hover:bg-[#1c1f26] border-white/[0.08] hover:border-white/20"
                      } ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      <div className="relative w-11 h-16 rounded-lg overflow-hidden bg-white/[0.06] shrink-0 flex items-center justify-center">
                        <Image
                          src={cardImage}
                          alt={item.title}
                          fill
                          sizes="44px"
                          unoptimized
                          className="object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            title={item.providerName}
                            className="text-[11px] font-bold px-2 py-0.5 rounded bg-[#e50914] text-white truncate min-w-0"
                          >
                            {item.providerName}
                          </span>
                          {item.year && (
                            <span className="text-[11px] text-gray-400 shrink-0">
                              {item.year}
                            </span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-white truncate mt-1">
                          {item.title}
                        </p>
                        {itemError && (
                          <p className="text-[11px] text-amber-400/90 truncate mt-0.5">
                            {itemError}
                          </p>
                        )}
                      </div>

                      <div className="shrink-0 pr-0.5">
                        {isResolving ? (
                          <Spinner size="sm" className="!w-4 !h-4" />
                        ) : isActive ? (
                          <Check className="w-4 h-4 text-[#e50914]" />
                        ) : (
                          <Play className="w-4 h-4 text-gray-400 group-hover:text-[#e50914] fill-current transition-colors" />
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
    );
  }

  // ── OVERLAY MODE (In-player): Mobile bottom-sheet / Desktop & TV side drawer ──
  const drawerBody = (
    <div
      className="fixed inset-x-0 bottom-0 sm:inset-y-0 sm:right-0 sm:left-auto z-[10001] w-full sm:w-[350px] md:w-[380px] max-h-[72dvh] sm:max-h-none flex flex-col rounded-t-2xl sm:rounded-none bg-[#131519]/96 border-t sm:border-t-0 sm:border-l border-white/10 shadow-2xl backdrop-blur-xl overflow-hidden text-left pb-[env(safe-area-inset-bottom)]"
      role="dialog"
      aria-modal={true}
      aria-label="Cambiar fuente de video"
    >
      <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0">
        <div className="w-10 h-1 rounded-full bg-white/25" />
      </div>

      <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-white/[0.08] flex items-center justify-between gap-3 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5">
          <Layers className="w-4 h-4 text-[#e50914] shrink-0" />
          <div className="min-w-0">
            <h2 className="font-poppins text-sm sm:text-base font-bold text-white tracking-tight">
              Cambiar fuente
            </h2>
            {contentTitle && (
              <p className="text-xs text-gray-400 truncate">
                {contentTitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenCustomSources && (
            <FocusElementProvider
              className="rounded-lg"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #e50914" }}
              onEnterPress={onOpenCustomSources}
            >
              <button
                type="button"
                onClick={onOpenCustomSources}
                title="Agregar fuente"
                className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 px-2.5 py-1.5 rounded-lg bg-[#e50914]/15 hover:bg-[#e50914]/25 text-[#ff6b72] hover:text-white text-xs font-semibold transition cursor-pointer flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Fuente</span>
              </button>
            </FocusElementProvider>
          )}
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
                title="Actualizar"
                className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer flex items-center justify-center"
              >
                <RefreshCw className="w-4 h-4" />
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
                className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
        </div>
      </div>

      <div className="p-3.5 sm:p-4 overflow-y-auto overscroll-contain custom-scrollbar flex-1">
        {loading ? (
          <div className="space-y-2.5">
            <OverlaySkeletonRow />
            <OverlaySkeletonRow />
            <OverlaySkeletonRow />
          </div>
        ) : searchError ? (
          <p className="px-2 py-4 text-xs text-red-400">{searchError}</p>
        ) : alternatives.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-gray-400">
            No encontramos este título en otros proveedores habilitados.
          </p>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);
              const cardImage = item.image || fallbackImage || DEFAULT_PROVIDER_CARD_IMAGE;

              return (
                <li key={`${item.provider}:${item.link}`} className="min-w-0">
                  <FocusElementProvider
                    className="rounded-xl w-full min-w-0"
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
                      className={`group w-full overflow-hidden text-left p-2.5 rounded-xl border transition-all duration-200 flex items-center gap-3.5 ${
                        isActive
                          ? "bg-white/[0.09] border-[#e50914]/60"
                          : "bg-white/[0.03] hover:bg-[#1c1f26] border-white/[0.06] hover:border-white/20"
                      } ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      <div className="relative w-11 h-16 rounded-lg overflow-hidden bg-white/[0.06] shrink-0 flex items-center justify-center">
                        <Image
                          src={cardImage}
                          alt={item.title}
                          fill
                          sizes="44px"
                          unoptimized
                          className="object-cover"
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            title={item.providerName}
                            className="text-xs font-bold px-2 py-0.5 rounded bg-[#e50914] text-white truncate min-w-0"
                          >
                            {item.providerName}
                          </span>
                          {item.year && (
                            <span className="text-xs text-gray-400 shrink-0">{item.year}</span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-white truncate mt-1">
                          {item.title}
                        </p>
                        {itemError && (
                          <p className="text-[11px] text-amber-400/90 truncate mt-0.5">
                            {itemError}
                          </p>
                        )}
                      </div>

                      <div className="shrink-0">
                        {isResolving ? (
                          <Spinner size="sm" className="!w-4 !h-4" />
                        ) : isActive ? (
                          <Check className="w-4 h-4 text-[#e50914]" />
                        ) : (
                          <Play className="w-4 h-4 text-gray-400 group-hover:text-[#e50914] fill-current transition-colors" />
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

  if (onClose) {
    return (
      <>
        <div
          className="fixed inset-0 z-[10000] bg-black/65 backdrop-blur-[2px]"
          onClick={onClose}
        />
        {drawerBody}
      </>
    );
  }

  return drawerBody;
}
