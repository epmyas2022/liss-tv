"use client";

import Image from "next/image";
import { Check, Film, Play, RefreshCw, X } from "lucide-react";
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

function InlineSkeletonCard() {
  return (
    <div className="relative overflow-hidden rounded-md bg-white/[0.06] aspect-[16/10] w-full">
      <div
        className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/[0.08] to-transparent"
        style={{ animation: "shimmer 1.6s infinite" }}
      />
    </div>
  );
}

function OverlaySkeletonRow() {
  return (
    <div className="relative overflow-hidden flex items-center gap-3.5 py-3 px-2 rounded-lg">
      <div className="w-12 h-16 rounded bg-white/[0.08] shrink-0" />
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
  // ── INLINE MODE (Error Screen): Borderless Netflix/Prime editorial rail ──
  if (mode === "inline") {
    return (
      <section
        className="w-full text-left"
        aria-label="Disponible en otros servidores"
      >
        <div className="flex items-center justify-between gap-4 mb-4">
          <h2 className="text-sm sm:text-base font-medium tracking-wide text-white/80">
            {loading
              ? "Buscando fuentes disponibles..."
              : alternatives.length > 0
                ? "Disponible en otros servidores"
                : "Otros servidores"}
          </h2>
          {onRetrySearch && !loading && (
            <FocusElementProvider
              className="rounded-md"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #ffffff", outlineOffset: "2px" }}
              onEnterPress={onRetrySearch}
            >
              <button
                type="button"
                onClick={onRetrySearch}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-white/60 hover:text-white transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Actualizar</span>
              </button>
            </FocusElementProvider>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
            <InlineSkeletonCard />
            <InlineSkeletonCard />
            <InlineSkeletonCard />
          </div>
        ) : searchError ? (
          <p className="text-sm text-white/50">{searchError}</p>
        ) : alternatives.length === 0 ? (
          <p className="text-sm text-white/45">
            No encontramos este título en otros servidores por ahora.
          </p>
        ) : (
          <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3.5">
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);

              return (
                <li key={`${item.provider}:${item.link}`}>
                  <FocusElementProvider
                    className="rounded-md"
                    strokeSize={0}
                    styleFocus={{
                      outline: "2px solid #ffffff",
                      outlineOffset: "3px",
                    }}
                    onEnterPress={() => {
                      if (!isDisabled) onSelect(item);
                    }}
                  >
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onSelect(item)}
                      className={`group relative w-full text-left rounded-md overflow-hidden bg-[#16181d] transition-transform duration-200 ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer hover:scale-[1.03] focus:outline-none"
                      }`}
                    >
                      <div className="relative aspect-[16/10] w-full overflow-hidden bg-white/[0.04]">
                        {item.image ? (
                          <Image
                            src={item.image}
                            alt={item.title}
                            fill
                            sizes="(max-width: 640px) 50vw, 240px"
                            unoptimized
                            className="object-cover transition-transform duration-300 group-hover:scale-105 opacity-85 group-hover:opacity-100"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Film className="w-6 h-6 text-white/20" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />

                        {/* Center play/loading indicator on hover or active */}
                        <div
                          className={`absolute inset-0 flex items-center justify-center transition-opacity duration-200 ${
                            isResolving
                              ? "opacity-100 bg-black/50"
                              : "opacity-0 group-hover:opacity-100"
                          }`}
                        >
                          {isResolving ? (
                            <Spinner size="sm" />
                          ) : (
                            <span className="w-10 h-10 rounded-full bg-white text-black flex items-center justify-center shadow-xl">
                              <Play className="w-4 h-4 fill-current ml-0.5" />
                            </span>
                          )}
                        </div>

                        {/* Provider label at bottom-left */}
                        <div className="absolute bottom-2.5 left-3 right-3 flex items-end justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white tracking-wide">
                              {item.providerName}
                            </p>
                            <p className="text-[11px] text-white/65 truncate">
                              {item.title}
                            </p>
                          </div>
                          {item.year && (
                            <span className="text-[10px] text-white/50 shrink-0">
                              {item.year}
                            </span>
                          )}
                        </div>

                        {isActive && (
                          <span className="absolute top-2 right-2 w-5 h-5 rounded-full bg-white text-black flex items-center justify-center">
                            <Check className="w-3 h-3" />
                          </span>
                        )}
                      </div>

                      {itemError && (
                        <div className="px-3 py-2 bg-black/90 border-t border-white/10">
                          <p className="text-[11px] text-red-400 line-clamp-2">
                            {itemError}
                          </p>
                        </div>
                      )}
                    </button>
                  </FocusElementProvider>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    );
  }

  // ── OVERLAY MODE (In-player): Mobile bottom-sheet / Desktop & TV side drawer ──
  const drawerBody = (
    <div
      className="fixed inset-x-0 bottom-0 sm:inset-y-0 sm:right-0 sm:left-auto z-50 w-full sm:w-[360px] max-h-[76dvh] sm:max-h-none flex flex-col rounded-t-2xl sm:rounded-none bg-[#0c0d10]/96 border-t sm:border-t-0 sm:border-l border-white/[0.08] shadow-2xl backdrop-blur-2xl overflow-hidden text-left"
      role="dialog"
      aria-modal={true}
      aria-label="Cambiar servidor"
    >
      <div className="sm:hidden flex justify-center pt-2.5 pb-1">
        <div className="w-9 h-1 rounded-full bg-white/20" />
      </div>

      <div className="px-6 py-5 border-b border-white/[0.07] flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-white tracking-tight">
            Servidores
          </h2>
          {contentTitle && (
            <p className="text-xs text-white/50 truncate mt-0.5">
              {contentTitle}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onRetrySearch && !loading && (
            <FocusElementProvider
              className="rounded-full"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #ffffff" }}
              onEnterPress={onRetrySearch}
            >
              <button
                type="button"
                onClick={onRetrySearch}
                title="Actualizar"
                className="p-2 rounded-full text-white/60 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
          {onClose && (
            <FocusElementProvider
              className="rounded-full"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #ffffff" }}
              onEnterPress={onClose}
            >
              <button
                type="button"
                onClick={onClose}
                title="Cerrar"
                className="p-2 rounded-full text-white/60 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
        </div>
      </div>

      <div className="px-4 py-3 overflow-y-auto custom-scrollbar flex-1">
        {loading ? (
          <div className="space-y-1">
            <OverlaySkeletonRow />
            <OverlaySkeletonRow />
            <OverlaySkeletonRow />
          </div>
        ) : searchError ? (
          <p className="px-2 py-4 text-xs text-red-400">{searchError}</p>
        ) : alternatives.length === 0 ? (
          <p className="px-2 py-8 text-center text-sm text-white/50">
            No hay otros servidores disponibles para este título.
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);

              return (
                <li key={`${item.provider}:${item.link}`} className="py-1.5">
                  <FocusElementProvider
                    className="rounded-lg"
                    strokeSize={0}
                    styleFocus={{
                      outline: "2px solid #ffffff",
                      outlineOffset: "-2px",
                    }}
                    onEnterPress={() => {
                      if (!isDisabled) onSelect(item);
                    }}
                  >
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onSelect(item)}
                      className={`group w-full text-left px-2.5 py-2.5 rounded-lg transition-colors flex items-center gap-3.5 ${
                        isActive
                          ? "bg-white/[0.10]"
                          : "hover:bg-white/[0.06]"
                      } ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      <div className="relative w-11 h-16 rounded overflow-hidden bg-white/[0.06] shrink-0 flex items-center justify-center">
                        {item.image ? (
                          <Image
                            src={item.image}
                            alt={item.title}
                            fill
                            sizes="44px"
                            unoptimized
                            className="object-cover"
                          />
                        ) : (
                          <Film className="w-4 h-4 text-white/25" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-white">
                            {item.providerName}
                          </span>
                          {item.year && (
                            <span className="text-xs text-white/40">{item.year}</span>
                          )}
                        </div>
                        <p className="text-xs text-white/60 truncate mt-0.5">
                          {item.title}
                        </p>
                        {itemError && (
                          <p className="text-[11px] text-red-400 mt-1 line-clamp-2">
                            {itemError}
                          </p>
                        )}
                      </div>

                      <div className="shrink-0">
                        {isResolving ? (
                          <Spinner size="sm" className="!w-4 !h-4" />
                        ) : isActive ? (
                          <Check className="w-4 h-4 text-white" />
                        ) : (
                          <Play className="w-4 h-4 text-white/40 group-hover:text-white transition-colors" />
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
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-[2px]"
          onClick={onClose}
        />
        {drawerBody}
      </>
    );
  }

  return drawerBody;
}
