"use client";

import Image from "next/image";
import { Check, Film, Play, RefreshCw, Server, X } from "lucide-react";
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

function InlinePosterSkeleton() {
  return (
    <div className="relative overflow-hidden rounded-xl bg-[#131519] border border-white/[0.06] aspect-[2/3] w-full">
      <div
        className="pointer-events-none absolute inset-0 -translate-x-full bg-gradient-to-r from-transparent via-white/[0.08] to-transparent"
        style={{ animation: "shimmer 1.6s infinite" }}
      />
    </div>
  );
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
  // ── INLINE MODE: Liss-TV native MovieCard 2:3 poster grid ──
  if (mode === "inline") {
    return (
      <section
        className="w-full text-left"
        aria-label="Disponible en otros proveedores"
      >
        <div className="flex items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-2.5">
            <span className="w-1 h-5 rounded-full bg-[#e50914]" />
            <h2 className="font-poppins text-base sm:text-lg font-bold text-white tracking-tight">
              {loading
                ? "Buscando en otros proveedores..."
                : "Disponible en otros proveedores"}
            </h2>
          </div>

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
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.10] border border-white/[0.08] text-xs font-medium text-gray-300 hover:text-white transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Actualizar</span>
              </button>
            </FocusElementProvider>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            <InlinePosterSkeleton />
            <InlinePosterSkeleton />
            <InlinePosterSkeleton />
            <InlinePosterSkeleton />
          </div>
        ) : searchError ? (
          <div className="text-xs sm:text-sm text-gray-400 bg-white/[0.04] border border-white/[0.08] px-4 py-3 rounded-xl">
            {searchError}
          </div>
        ) : alternatives.length === 0 ? (
          <div className="text-xs sm:text-sm text-gray-400 bg-white/[0.04] border border-white/[0.08] px-4 py-3 rounded-xl">
            No encontramos coincidencias en otros proveedores habilitados.
          </div>
        ) : (
          <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            {alternatives.map((item) => {
              const isResolving = resolvingProvider === item.provider;
              const isActive = activeProvider === item.provider;
              const itemError = itemErrors[item.provider];
              const isDisabled = Boolean(resolvingProvider);

              return (
                <li key={`${item.provider}:${item.link}`}>
                  <FocusElementProvider
                    strokeSize={0}
                    className="rounded-xl group"
                    styleFocus={{
                      outline: "2px solid #e50914",
                      outlineOffset: "2px",
                      transform: "scale(1.04)",
                    }}
                    onEnterPress={() => {
                      if (!isDisabled) onSelect(item);
                    }}
                  >
                    <button
                      type="button"
                      disabled={isDisabled}
                      onClick={() => onSelect(item)}
                      className={`group/card relative block w-full text-left rounded-xl overflow-hidden bg-[#131519] border border-white/[0.06] hover:border-white/20 transition-all duration-300 hover:shadow-[0_12px_32px_rgba(0,0,0,0.8)] ${
                        isDisabled && !isResolving
                          ? "opacity-50 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      <div className="relative aspect-[2/3] w-full overflow-hidden">
                        <Image
                          src={item.image || "/logo-with-background.png"}
                          alt={item.title}
                          fill
                          sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 18vw"
                          unoptimized
                          className="object-cover transition-transform duration-500 ease-out group-hover/card:scale-105"
                        />

                        <div className="absolute inset-0 bg-gradient-to-t from-[#090a0c] via-[#090a0c]/60 to-transparent opacity-85 group-hover/card:opacity-95 transition-opacity duration-300" />

                        {/* Provider badge matching MovieCard rating badge position */}
                        <span className="absolute top-2.5 right-2.5 bg-[#e50914] text-white text-[11px] font-bold px-2 py-0.5 rounded-md shadow-[0_2px_10px_rgba(229,9,20,0.4)] z-10">
                          {item.providerName}
                        </span>

                        {isActive && (
                          <span className="absolute top-2.5 left-2.5 w-6 h-6 rounded-full bg-black/80 border border-white/20 text-white flex items-center justify-center z-10">
                            <Check className="w-3.5 h-3.5 text-[#e50914]" />
                          </span>
                        )}

                        {isResolving && (
                          <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px] flex items-center justify-center z-20">
                            <Spinner size="md" />
                          </div>
                        )}

                        <div className="absolute bottom-0 left-0 right-0 p-3 flex flex-col gap-1 z-10">
                          <p className="text-white font-semibold text-sm leading-snug line-clamp-2 drop-shadow">
                            {item.title}
                          </p>
                          {item.year && (
                            <span className="text-gray-400 text-xs font-medium">
                              {item.year}
                            </span>
                          )}
                          {itemError ? (
                            <p className="text-[11px] text-red-400 line-clamp-2 mt-1">
                              {itemError}
                            </p>
                          ) : (
                            <div className="max-h-0 opacity-0 group-hover/card:max-h-14 group-hover/card:opacity-100 transition-all duration-300 ease-out overflow-hidden">
                              <div className="pt-2">
                                <span className="flex items-center justify-center gap-2 w-full py-2 px-3 bg-[#e50914] text-white font-bold rounded-xl text-xs">
                                  <Play size={13} className="fill-white shrink-0" />
                                  <span>Reproducir</span>
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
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
      className="fixed inset-x-0 bottom-0 sm:inset-y-0 sm:right-0 sm:left-auto z-50 w-full sm:w-[370px] max-h-[76dvh] sm:max-h-none flex flex-col rounded-t-2xl sm:rounded-none bg-[#131519]/96 border-t sm:border-t-0 sm:border-l border-white/10 shadow-2xl backdrop-blur-xl overflow-hidden text-left"
      role="dialog"
      aria-modal={true}
      aria-label="Cambiar proveedor"
    >
      <div className="sm:hidden flex justify-center pt-2.5 pb-1">
        <div className="w-9 h-1 rounded-full bg-white/20" />
      </div>

      <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-2.5">
          <Server className="w-4 h-4 text-[#e50914] shrink-0" />
          <div className="min-w-0">
            <h2 className="font-poppins text-sm sm:text-base font-bold text-white tracking-tight">
              Otros proveedores
            </h2>
            {contentTitle && (
              <p className="text-xs text-gray-400 truncate">
                {contentTitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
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
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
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
                className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
        </div>
      </div>

      <div className="p-4 overflow-y-auto custom-scrollbar flex-1">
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
                          ? "bg-white/[0.09] border-[#e50914]/60"
                          : "bg-white/[0.03] hover:bg-[#1c1f26] border-white/[0.06] hover:border-white/20"
                      } ${
                        isDisabled && !isResolving
                          ? "opacity-45 cursor-not-allowed"
                          : "cursor-pointer"
                      }`}
                    >
                      <div className="relative w-11 h-16 rounded-lg overflow-hidden bg-white/[0.06] shrink-0 flex items-center justify-center">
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
                          <Film className="w-4 h-4 text-gray-500" />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold px-2 py-0.5 rounded bg-[#e50914] text-white">
                            {item.providerName}
                          </span>
                          {item.year && (
                            <span className="text-xs text-gray-400">{item.year}</span>
                          )}
                        </div>
                        <p className="text-sm font-medium text-white truncate mt-1">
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
          className="fixed inset-0 z-40 bg-black/65 backdrop-blur-[2px]"
          onClick={onClose}
        />
        {drawerBody}
      </>
    );
  }

  return drawerBody;
}
