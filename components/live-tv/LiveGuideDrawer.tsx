"use client";

import { useEffect, useMemo, useRef } from "react";
import { Search, X } from "lucide-react";
import FocusContextProvider from "@/components/providers/FocusContextProvider";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { LiveChannelCard } from "@/components/live-tv/LiveChannelCard";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

const SPORTS_EVENTS_GROUP = "Eventos en Vivo";

interface LiveGuideDrawerProps {
  open: boolean;
  focusSearchOnOpen: boolean;
  searchQuery: string;
  channels: PublicLiveChannel[];
  activeChannelId: string;
  isFavorite: (id: string) => boolean;
  onSearchChange: (value: string) => void;
  onSelectChannel: (channel: PublicLiveChannel) => void;
  onToggleFavorite: (channelId: string) => void;
  onClose: () => void;
}

export function LiveGuideDrawer({
  open,
  focusSearchOnOpen,
  searchQuery,
  channels,
  activeChannelId,
  isFavorite,
  onSearchChange,
  onSelectChannel,
  onToggleFavorite,
  onClose,
}: LiveGuideDrawerProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open && focusSearchOnOpen) {
      inputRef.current?.focus();
    }
  }, [open, focusSearchOnOpen]);

  const trimmedQuery = searchQuery.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!trimmedQuery) return [];
    return channels.filter((ch) => {
      const numStr = String(ch.number).padStart(2, "0");
      return (
        ch.name.toLowerCase().includes(trimmedQuery) ||
        ch.group.toLowerCase().includes(trimmedQuery) ||
        numStr.includes(trimmedQuery) ||
        String(ch.number) === trimmedQuery
      );
    });
  }, [channels, trimmedQuery]);

  const groupedChannels = useMemo(() => {
    const map = new Map<string, PublicLiveChannel[]>();
    for (const ch of channels) {
      const list = map.get(ch.group);
      if (list) {
        list.push(ch);
      } else {
        map.set(ch.group, [ch]);
      }
    }
    return [...map.entries()].sort((a, b) => {
      if (a[0] === SPORTS_EVENTS_GROUP) return -1;
      if (b[0] === SPORTS_EVENTS_GROUP) return 1;
      return a[0].localeCompare(b[0], "es");
    });
  }, [channels]);

  const favoriteChannels = useMemo(
    () => channels.filter((ch) => isFavorite(ch.id)),
    [channels, isFavorite],
  );

  if (!open) {
    return null;
  }

  return (
    <FocusContextProvider condition={true} trackChildren={true} isFocusBoundary={true}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Guía completa de canales en vivo"
        className="fixed inset-0 z-50 bg-[#090a0d]/90 backdrop-blur-3xl overflow-y-auto"
      >
        {/* Sticky Search & Close Bar */}
        <div className="sticky top-0 z-20 px-4 sm:px-8 py-4 bg-[#090a0d]/80 backdrop-blur-2xl border-b border-white/10">
          <div className="max-w-[1600px] mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 flex-1 max-w-xl">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-white/50 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key.startsWith("Arrow")) {
                      e.stopPropagation();
                    }
                  }}
                  placeholder="Buscar canal por nombre, categoría o número..."
                  aria-label="Buscar canal"
                  className="w-full h-10 pl-10 pr-9 rounded-full bg-white/[0.08] border border-white/15 text-sm text-white placeholder:text-white/45 focus:outline-none focus:border-white/50 focus:bg-white/[0.12] transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => onSearchChange("")}
                    aria-label="Limpiar búsqueda"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-white/50 hover:text-white cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-3">
              <span className="hidden sm:inline text-xs text-white/50 tabular-nums">
                {trimmedQuery
                  ? `${searchResults.length} resultados`
                  : `${channels.length} canales en vivo`}
              </span>
              <FocusElementProvider
                strokeSize={0}
                className="rounded-full"
                styleFocus={{
                  outline: "2px solid rgba(255,255,255,0.92)",
                  outlineOffset: "2px",
                }}
                onEnterPress={onClose}
              >
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Cerrar guía"
                  className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-white/12 border border-white/15 text-xs font-medium text-white hover:bg-white/20 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  <span>Cerrar</span>
                </button>
              </FocusElementProvider>
            </div>
          </div>
        </div>

        {/* Content */}
        <div className="max-w-[1600px] mx-auto px-4 sm:px-8 pt-6 pb-24 sm:py-8 flex flex-col gap-8 sm:gap-10">
          {trimmedQuery ? (
            searchResults.length === 0 ? (
              <div className="py-20 text-center">
                <p className="text-base font-medium text-white/80">
                  Sin canales que coincidan con &ldquo;{searchQuery}&rdquo;
                </p>
                <p className="text-xs text-white/45 mt-1.5">
                  Probá con otro nombre, número de canal o categoría.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
                {searchResults.map((channel) => (
                  <LiveChannelCard
                    key={channel.id}
                    channel={channel}
                    isActive={channel.id === activeChannelId}
                    isFavorite={isFavorite(channel.id)}
                    onSelect={(ch) => {
                      onSelectChannel(ch);
                      onClose();
                    }}
                    onToggleFavorite={onToggleFavorite}
                  />
                ))}
              </div>
            )
          ) : (
            <>
              {favoriteChannels.length > 0 && (
                <CategoryShelf
                  title="Favoritos"
                  channels={favoriteChannels}
                  activeChannelId={activeChannelId}
                  isFavorite={isFavorite}
                  onSelect={(ch) => {
                    onSelectChannel(ch);
                    onClose();
                  }}
                  onToggleFavorite={onToggleFavorite}
                />
              )}

              {groupedChannels.map(([groupName, groupList]) => (
                <CategoryShelf
                  key={groupName}
                  title={groupName}
                  channels={groupList}
                  activeChannelId={activeChannelId}
                  isFavorite={isFavorite}
                  onSelect={(ch) => {
                    onSelectChannel(ch);
                    onClose();
                  }}
                  onToggleFavorite={onToggleFavorite}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </FocusContextProvider>
  );
}

function CategoryShelf({
  title,
  channels,
  activeChannelId,
  isFavorite,
  onSelect,
  onToggleFavorite,
}: {
  title: string;
  channels: PublicLiveChannel[];
  activeChannelId: string;
  isFavorite: (id: string) => boolean;
  onSelect: (channel: PublicLiveChannel) => void;
  onToggleFavorite: (channelId: string) => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-semibold tracking-tight text-white">
          {title}
        </h2>
        <span className="text-xs text-white/45 tabular-nums">
          {channels.length} canales
        </span>
      </div>
      <div className="flex items-start gap-4 overflow-x-auto no-scrollbar py-2 -my-2 px-1 -mx-1">
        {channels.map((channel) => (
          <LiveChannelCard
            key={channel.id}
            channel={channel}
            isActive={channel.id === activeChannelId}
            isFavorite={isFavorite(channel.id)}
            onSelect={onSelect}
            onToggleFavorite={onToggleFavorite}
            compact
          />
        ))}
      </div>
    </section>
  );
}
