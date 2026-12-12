"use client";

import { Check, RefreshCw, Server, X } from "lucide-react";
import type { AlternateProviderMatch } from "@/services/cross-provider.service";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { Spinner } from "./Spinner";

export interface AlternateProvidersPanelProps {
  mode: "overlay" | "inline";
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

export function AlternateProvidersPanel({
  mode,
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
  const containerClass =
    mode === "overlay"
      ? "w-80 max-w-[90vw] max-h-[70vh] overflow-y-auto rounded-2xl bg-zinc-950/95 border border-white/15 shadow-2xl backdrop-blur-md p-4 text-left"
      : "w-full max-w-md rounded-2xl bg-zinc-950/90 border border-white/15 p-4 text-left";

  return (
    <div className={containerClass} role="region" aria-label="Otros proveedores disponibles">
      <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-white/10">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Server className="w-4 h-4 text-red-500 shrink-0" />
          <span>Otros proveedores</span>
        </div>
        <div className="flex items-center gap-1.5">
          {onRetrySearch && !loading && (
            <FocusElementProvider
              className="rounded-lg"
              onEnterPress={onRetrySearch}
            >
              <button
                type="button"
                onClick={onRetrySearch}
                title="Buscar de nuevo"
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </FocusElementProvider>
          )}
          {onClose && (
            <FocusElementProvider
              className="rounded-lg"
              onEnterPress={onClose}
            >
              <button
                type="button"
                onClick={onClose}
                title="Cerrar"
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center gap-3 py-6 text-sm text-white/75">
          <Spinner size="sm" />
          <span>Buscando en otros proveedores...</span>
        </div>
      ) : searchError ? (
        <p className="text-xs text-red-400 py-2">{searchError}</p>
      ) : alternatives.length === 0 ? (
        <p className="text-xs text-white/60 py-3">
          No se encontraron coincidencias en otros proveedores habilitados.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {alternatives.map((item) => {
            const isResolving = resolvingProvider === item.provider;
            const isActive = activeProvider === item.provider;
            const itemError = itemErrors[item.provider];
            const isDisabled = Boolean(resolvingProvider);

            return (
              <li key={`${item.provider}:${item.link}`}>
                <FocusElementProvider
                  className="rounded-xl"
                  onEnterPress={() => {
                    if (!isDisabled) onSelect(item);
                  }}
                >
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={() => onSelect(item)}
                    className={`w-full text-left px-3 py-2.5 rounded-xl border transition cursor-pointer flex items-start justify-between gap-2 ${
                      isActive
                        ? "bg-red-600/20 border-red-500/60 text-white"
                        : "bg-white/5 hover:bg-white/10 border-white/10 text-white/90"
                    } ${isDisabled && !isResolving ? "opacity-60 cursor-not-allowed" : ""}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wide text-red-400">
                          {item.providerName}
                        </span>
                        {item.year && (
                          <span className="text-[11px] text-white/50">{item.year}</span>
                        )}
                      </div>
                      <p className="text-sm font-medium text-white truncate mt-0.5">
                        {item.title}
                      </p>
                      {itemError && (
                        <p className="text-xs text-red-400 mt-1">{itemError}</p>
                      )}
                    </div>
                    <div className="shrink-0 mt-0.5">
                      {isResolving ? (
                        <Spinner size="sm" />
                      ) : isActive ? (
                        <Check className="w-4 h-4 text-red-400" />
                      ) : null}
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
