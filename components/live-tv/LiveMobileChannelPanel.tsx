"use client";

import { ChevronLeft, ChevronRight, Heart, LayoutGrid, Radio, Search } from "lucide-react";
import { LiveChannelCard } from "@/components/live-tv/LiveChannelCard";
import {
  CATEGORY_ALL,
  CATEGORY_FAVORITES,
} from "@/components/live-tv/LiveChannelShelf";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

interface LiveMobileChannelPanelProps {
  activeChannel: PublicLiveChannel;
  activeSourceIndex: number;
  filteredChannels: PublicLiveChannel[];
  categories: string[];
  selectedCategory: string;
  favoritesCount: number;
  isActiveFavorite: boolean;
  isFavorite: (id: string) => boolean;
  onSelectCategory: (category: string) => void;
  onSelectChannel: (channel: PublicLiveChannel) => void;
  onSelectSourceIndex: (index: number) => void;
  onToggleFavorite: (channelId: string) => void;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onOpenSearch: () => void;
  onOpenGuide: () => void;
}

const MOBILE_ICON_BTN =
  "inline-flex items-center justify-center w-9 h-9 rounded-full bg-white/[0.08] border border-white/12 text-white/90 active:scale-95 active:bg-white/20 transition-all cursor-pointer shrink-0";

export function LiveMobileChannelPanel({
  activeChannel,
  activeSourceIndex,
  filteredChannels,
  categories,
  selectedCategory,
  favoritesCount,
  isActiveFavorite,
  isFavorite,
  onSelectCategory,
  onSelectChannel,
  onSelectSourceIndex,
  onToggleFavorite,
  onPrevChannel,
  onNextChannel,
  onOpenSearch,
  onOpenGuide,
}: LiveMobileChannelPanelProps) {
  const formattedNum = String(activeChannel.number).padStart(2, "0");

  return (
    <div className="md:hidden flex-1 flex flex-col bg-[#090a0c]">
      {/* Active Channel Bar */}
      <div className="px-4 pt-3.5 pb-3 border-b border-white/[0.07] bg-[#0c0d11]">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-white/85">
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff2d38] shadow-[0_0_8px_rgba(255,45,56,0.9)] animate-pulse" />
              <span>EN VIVO</span>
              <span className="text-white/35">·</span>
              <span className="text-white/65 tabular-nums">CH {formattedNum}</span>
              <span className="text-white/35">·</span>
              <span className="text-white/65 truncate">{activeChannel.group}</span>
            </div>
            <h1 className="text-lg font-bold tracking-tight text-white leading-snug truncate mt-0.5">
              {activeChannel.name}
            </h1>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
            <button
              type="button"
              onClick={onPrevChannel}
              aria-label="Canal anterior"
              className={MOBILE_ICON_BTN}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onNextChannel}
              aria-label="Siguiente canal"
              className={MOBILE_ICON_BTN}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onToggleFavorite(activeChannel.id)}
              aria-label={
                isActiveFavorite ? "Quitar de favoritos" : "Agregar a favoritos"
              }
              className={MOBILE_ICON_BTN}
            >
              <Heart
                className={`w-4 h-4 ${isActiveFavorite ? "text-[#ff2d38]" : ""}`}
                fill={isActiveFavorite ? "currentColor" : "none"}
              />
            </button>
          </div>
        </div>

        {/* Signal switcher pill (only shown when backup signals exist) */}
        {activeChannel.sources.length > 1 && (
          <div className="flex items-center justify-between gap-2 mt-2.5">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-white/60">
              <Radio className="w-3 h-3 text-white/60 shrink-0" />
              <span>Señal</span>
            </div>
            <div
              role="group"
              aria-label="Seleccionar señal"
              className="inline-flex items-center gap-1 p-0.5 rounded-full bg-white/[0.06] border border-white/10"
            >
              {activeChannel.sources.map((source, idx) => {
                const isSelected = idx === activeSourceIndex;
                return (
                  <button
                    key={source.id}
                    type="button"
                    onClick={() => onSelectSourceIndex(idx)}
                    aria-pressed={isSelected}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold tabular-nums transition-all cursor-pointer ${
                      isSelected
                        ? "bg-white text-[#0a0a0c]"
                        : "text-white/70 active:bg-white/15"
                    }`}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Quick Search + Full Guide Row */}
        <div className="flex items-center gap-2 mt-3">
          <button
            type="button"
            onClick={onOpenSearch}
            className="flex-1 flex items-center gap-2 h-9 px-3.5 rounded-full bg-white/[0.07] border border-white/10 text-xs text-white/55 active:bg-white/12 transition-colors text-left cursor-pointer"
          >
            <Search className="w-3.5 h-3.5 text-white/50 shrink-0" />
            <span className="truncate">Buscar canal o categoría...</span>
          </button>
          <button
            type="button"
            onClick={onOpenGuide}
            aria-label="Guía completa"
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-white/[0.08] border border-white/12 text-xs font-medium text-white/90 active:bg-white/18 transition-colors shrink-0 cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>Guía</span>
          </button>
        </div>
      </div>

      {/* Category Pills Strip */}
      <div className="px-4 py-3 border-b border-white/[0.06] bg-[#090a0c]">
        <div
          role="tablist"
          aria-label="Categorías de canales"
          className="flex items-center gap-2 overflow-x-auto no-scrollbar"
        >
          <MobileCategoryPill
            label="Todos"
            active={selectedCategory === CATEGORY_ALL}
            onClick={() => onSelectCategory(CATEGORY_ALL)}
          />
          {favoritesCount > 0 && (
            <MobileCategoryPill
              label={`Favoritos (${favoritesCount})`}
              active={selectedCategory === CATEGORY_FAVORITES}
              onClick={() => onSelectCategory(CATEGORY_FAVORITES)}
            />
          )}
          {categories.map((cat) => (
            <MobileCategoryPill
              key={cat}
              label={cat}
              active={selectedCategory === cat}
              onClick={() => onSelectCategory(cat)}
            />
          ))}
        </div>
      </div>

      {/* Scrollable 2-Column Channel Grid */}
      <div className="px-4 pt-4 pb-8 flex-1">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-white/55">
            {selectedCategory === CATEGORY_ALL
              ? "Todos los canales"
              : selectedCategory === CATEGORY_FAVORITES
                ? "Tus favoritos"
                : selectedCategory}
          </h2>
          <span className="text-[11px] text-white/45 tabular-nums">
            {filteredChannels.length}{" "}
            {filteredChannels.length === 1 ? "canal" : "canales"}
          </span>
        </div>

        {filteredChannels.length === 0 ? (
          <div className="py-12 text-center text-sm text-white/50">
            No hay canales en esta categoría.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3.5">
            {filteredChannels.map((channel) => (
              <LiveChannelCard
                key={channel.id}
                channel={channel}
                isActive={channel.id === activeChannel.id}
                isFavorite={isFavorite(channel.id)}
                onSelect={onSelectChannel}
                onToggleFavorite={onToggleFavorite}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function MobileCategoryPill({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`px-3.5 py-1.5 rounded-full text-xs whitespace-nowrap transition-all cursor-pointer select-none border shrink-0 ${
        active
          ? "bg-white text-[#0a0a0c] border-white font-semibold"
          : "bg-[#15171e] border-white/10 text-white/75 font-medium active:bg-white/15"
      }`}
    >
      {label}
    </button>
  );
}
