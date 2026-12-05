"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Radio,
  Search,
  Volume2,
  VolumeX,
} from "lucide-react";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { LiveChannelCard } from "@/components/live-tv/LiveChannelCard";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

export const CATEGORY_ALL = "__ALL__";
export const CATEGORY_FAVORITES = "__FAVORITES__";

interface LiveChannelShelfProps {
  visible: boolean;
  activeChannel: PublicLiveChannel;
  activeSourceIndex: number;
  filteredChannels: PublicLiveChannel[];
  categories: string[];
  selectedCategory: string;
  favoritesCount: number;
  isActiveFavorite: boolean;
  muted: boolean;
  isFullscreen: boolean;
  isFavorite: (id: string) => boolean;
  onSelectCategory: (category: string) => void;
  onSelectChannel: (channel: PublicLiveChannel) => void;
  onSelectSourceIndex: (index: number) => void;
  onToggleFavorite: (channelId: string) => void;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  onOpenGuide: () => void;
  onOpenSearch: () => void;
}

const FROSTED_BTN =
  "inline-flex items-center justify-center gap-1.5 h-9 rounded-full bg-[#1c1c20]/60 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_10px_28px_rgba(0,0,0,0.45)] text-white/90 hover:bg-white/18 transition-colors cursor-pointer text-xs font-medium";

export function LiveChannelShelf({
  visible,
  activeChannel,
  activeSourceIndex,
  filteredChannels,
  categories,
  selectedCategory,
  favoritesCount,
  isActiveFavorite,
  muted,
  isFullscreen,
  isFavorite,
  onSelectCategory,
  onSelectChannel,
  onSelectSourceIndex,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  onToggleMute,
  onToggleFullscreen,
  onOpenGuide,
  onOpenSearch,
}: LiveChannelShelfProps) {
  const shelfRef = useRef<HTMLDivElement | null>(null);
  const activeCardRef = useRef<HTMLDivElement | null>(null);
  const catRailRef = useRef<HTMLDivElement | null>(null);
  const [canScrollCatLeft, setCanScrollCatLeft] = useState(false);
  const [canScrollCatRight, setCanScrollCatRight] = useState(false);

  const updateCatScrollState = useCallback(() => {
    const el = catRailRef.current;
    if (!el) return;
    setCanScrollCatLeft(el.scrollLeft > 4);
    setCanScrollCatRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    if (!visible) return;
    updateCatScrollState();
    window.addEventListener("resize", updateCatScrollState);
    return () => window.removeEventListener("resize", updateCatScrollState);
  }, [categories.length, favoritesCount, updateCatScrollState, visible]);

  const scrollCategories = useCallback((direction: -1 | 1) => {
    const el = catRailRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * 260, behavior: "smooth" });
  }, []);

  useEffect(() => {
    if (!visible) return;
    activeCardRef.current?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
  }, [activeChannel.id, selectedCategory, visible]);

  const formattedNum = String(activeChannel.number).padStart(2, "0");

  return (
    <section
      aria-label="Controles y canales en vivo"
      className={`hidden md:block fixed bottom-0 left-0 right-0 z-30 px-4 sm:px-8 pb-7 pt-12 bg-gradient-to-t from-black/95 via-black/75 to-transparent transition-all duration-300 ease-out ${
        visible
          ? "opacity-100 translate-y-0 pointer-events-auto"
          : "opacity-0 translate-y-6 pointer-events-none"
      }`}
    >
      <div className="max-w-[1800px] mx-auto flex flex-col gap-4">
        {/* Active Channel Info + Apple TV Frosted Action Cluster */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-2 text-[11px] font-semibold tracking-wider text-white/90">
              <span className="w-2 h-2 rounded-full bg-[#ff2d38] shadow-[0_0_10px_rgba(255,45,56,0.9)] animate-pulse" />
              <span>EN VIVO</span>
              <span className="text-white/35">·</span>
              <span className="text-white/75 font-medium tabular-nums">
                Canal {formattedNum}
              </span>
              <span className="text-white/35">·</span>
              <span className="text-white/75 font-medium">{activeChannel.group}</span>
            </div>
            <h1 className="text-2xl sm:text-3xl lg:text-[34px] font-bold tracking-tight text-white leading-tight truncate mt-1">
              {activeChannel.name}
            </h1>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {activeChannel.sources.length > 1 && (
              <div
                role="group"
                aria-label="Seleccionar señal"
                className="inline-flex items-center gap-1 h-9 pl-3 pr-1 rounded-full bg-[#1c1c20]/60 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_10px_28px_rgba(0,0,0,0.45)]"
              >
                <Radio className="w-3.5 h-3.5 text-white/70 shrink-0" />
                <span className="text-[11px] font-medium text-white/75 mr-1">
                  Señal
                </span>
                {activeChannel.sources.map((source, idx) => {
                  const isSelected = idx === activeSourceIndex;
                  return (
                    <FocusElementProvider
                      key={source.id}
                      strokeSize={0}
                      className="rounded-full"
                      styleFocus={{
                        outline: "2px solid rgba(255,255,255,0.92)",
                        outlineOffset: "2px",
                      }}
                      onEnterPress={() => onSelectSourceIndex(idx)}
                    >
                      <button
                        type="button"
                        onClick={() => onSelectSourceIndex(idx)}
                        aria-pressed={isSelected}
                        aria-label={`Señal ${idx + 1}`}
                        className={`inline-flex items-center justify-center min-w-[28px] h-7 px-2 rounded-full text-xs font-semibold tabular-nums transition-all cursor-pointer ${
                          isSelected
                            ? "bg-white text-[#0a0a0c] shadow-[0_2px_8px_rgba(0,0,0,0.35)]"
                            : "text-white/75 hover:text-white hover:bg-white/15"
                        }`}
                      >
                        {idx + 1}
                      </button>
                    </FocusElementProvider>
                  );
                })}
              </div>
            )}

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onPrevChannel}
            >
              <button
                type="button"
                onClick={onPrevChannel}
                className={`${FROSTED_BTN} px-3.5`}
                aria-label="Canal anterior"
              >
                <ChevronLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Anterior</span>
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onNextChannel}
            >
              <button
                type="button"
                onClick={onNextChannel}
                className={`${FROSTED_BTN} px-3.5`}
                aria-label="Siguiente canal"
              >
                <span className="hidden sm:inline">Siguiente</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={() => onToggleFavorite(activeChannel.id)}
            >
              <button
                type="button"
                onClick={() => onToggleFavorite(activeChannel.id)}
                className={`${FROSTED_BTN} w-9`}
                aria-label={
                  isActiveFavorite ? "Quitar de favoritos" : "Agregar a favoritos"
                }
              >
                <Heart
                  className={`w-4 h-4 ${isActiveFavorite ? "text-[#ff2d38]" : ""}`}
                  fill={isActiveFavorite ? "currentColor" : "none"}
                />
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onToggleMute}
            >
              <button
                type="button"
                onClick={onToggleMute}
                className={`${FROSTED_BTN} w-9`}
                aria-label={muted ? "Activar sonido" : "Silenciar"}
              >
                {muted ? (
                  <VolumeX className="w-4 h-4" />
                ) : (
                  <Volume2 className="w-4 h-4" />
                )}
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onOpenSearch}
            >
              <button
                type="button"
                onClick={onOpenSearch}
                className={`${FROSTED_BTN} px-3.5`}
                aria-label="Buscar canal en vivo"
              >
                <Search className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Buscar canal</span>
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onOpenGuide}
            >
              <button
                type="button"
                onClick={onOpenGuide}
                className={`${FROSTED_BTN} px-4`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Guía completa</span>
              </button>
            </FocusElementProvider>

            <FocusElementProvider
              strokeSize={0}
              className="rounded-full"
              styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
              onEnterPress={onToggleFullscreen}
            >
              <button
                type="button"
                onClick={onToggleFullscreen}
                className={`${FROSTED_BTN} w-9`}
                aria-label={
                  isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"
                }
              >
                {isFullscreen ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </button>
            </FocusElementProvider>
          </div>
        </div>

        {/* Category Segmented Bar (edge-faded scroll rail with subtle scroll chevrons) */}
        <div className="flex items-center justify-between gap-4 min-w-0">
          <div className="relative flex items-center flex-1 min-w-0">
            {canScrollCatLeft && (
              <button
                type="button"
                onClick={() => scrollCategories(-1)}
                aria-label="Desplazar categorías a la izquierda"
                className="hidden sm:inline-flex items-center justify-center absolute left-0 z-10 w-8 h-8 rounded-full bg-[#15161c]/90 backdrop-blur-xl border border-white/15 text-white/85 hover:text-white hover:bg-white/20 shadow-lg transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}

            <div
              ref={catRailRef}
              role="tablist"
              aria-label="Categorías de canales"
              onScroll={updateCatScrollState}
              className="flex items-center gap-2 overflow-x-auto no-scrollbar w-full py-1 px-1 scroll-smooth"
              style={{
                maskImage:
                  canScrollCatLeft && canScrollCatRight
                    ? "linear-gradient(to right, transparent, black 40px, black calc(100% - 40px), transparent)"
                    : canScrollCatLeft
                      ? "linear-gradient(to right, transparent, black 40px, black 100%)"
                      : canScrollCatRight
                        ? "linear-gradient(to right, black 0%, black calc(100% - 40px), transparent)"
                        : undefined,
                WebkitMaskImage:
                  canScrollCatLeft && canScrollCatRight
                    ? "linear-gradient(to right, transparent, black 40px, black calc(100% - 40px), transparent)"
                    : canScrollCatLeft
                      ? "linear-gradient(to right, transparent, black 40px, black 100%)"
                      : canScrollCatRight
                        ? "linear-gradient(to right, black 0%, black calc(100% - 40px), transparent)"
                        : undefined,
              }}
            >
              <CategoryPill
                label="Todos"
                active={selectedCategory === CATEGORY_ALL}
                onClick={() => onSelectCategory(CATEGORY_ALL)}
              />
              {favoritesCount > 0 && (
                <CategoryPill
                  label={`Favoritos (${favoritesCount})`}
                  active={selectedCategory === CATEGORY_FAVORITES}
                  onClick={() => onSelectCategory(CATEGORY_FAVORITES)}
                />
              )}
              {categories.map((cat) => (
                <CategoryPill
                  key={cat}
                  label={cat}
                  active={selectedCategory === cat}
                  onClick={() => onSelectCategory(cat)}
                />
              ))}
            </div>

            {canScrollCatRight && (
              <button
                type="button"
                onClick={() => scrollCategories(1)}
                aria-label="Desplazar categorías a la derecha"
                className="hidden sm:inline-flex items-center justify-center absolute right-0 z-10 w-8 h-8 rounded-full bg-[#15161c]/90 backdrop-blur-xl border border-white/15 text-white/85 hover:text-white hover:bg-white/20 shadow-lg transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>

          <span className="hidden xl:inline text-[11px] text-white/45 shrink-0">
            PgUp / PgDn para zapear · / para buscar · G para guía
          </span>
        </div>

        {/* tvOS 16:9 Focusable Horizontal Shelf */}
        <div
          ref={shelfRef}
          className="flex items-start gap-4 overflow-x-auto no-scrollbar py-2 -my-2 px-1 -mx-1"
        >
          {filteredChannels.length === 0 ? (
            <div className="py-6 text-sm text-white/55">
              No hay canales en esta categoría.
            </div>
          ) : (
            filteredChannels.map((channel) => {
              const isCurrent = channel.id === activeChannel.id;
              return (
                <div
                  key={channel.id}
                  ref={isCurrent ? activeCardRef : undefined}
                  className="shrink-0"
                >
                  <LiveChannelCard
                    channel={channel}
                    isActive={isCurrent}
                    isFavorite={isFavorite(channel.id)}
                    onSelect={onSelectChannel}
                    onToggleFavorite={onToggleFavorite}
                    compact
                  />
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
}

function CategoryPill({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <FocusElementProvider
      strokeSize={0}
      className="rounded-full shrink-0"
      styleFocus={{
        outline: "2px solid rgba(255,255,255,0.92)",
        outlineOffset: "1px",
      }}
      onEnterPress={onClick}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={onClick}
        className={`px-4 py-1.5 rounded-full text-xs whitespace-nowrap transition-all duration-150 cursor-pointer select-none border ${
          active
            ? "bg-white/95 text-[#0a0a0c] border-white font-semibold shadow-[0_4px_14px_rgba(0,0,0,0.35)]"
            : "bg-[#1c1c20]/65 backdrop-blur-xl border-white/12 text-white/75 font-medium hover:text-white hover:bg-white/15"
        }`}
      >
        {label}
      </button>
    </FocusElementProvider>
  );
}
