"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Radio } from "lucide-react";
import FocusContextProvider from "@/components/providers/FocusContextProvider";
import { LiveVideoPlayer } from "@/components/live-tv/LiveVideoPlayer";
import { LiveTopBar } from "@/components/live-tv/LiveTopBar";
import {
  CATEGORY_ALL,
  CATEGORY_FAVORITES,
  LiveChannelShelf,
} from "@/components/live-tv/LiveChannelShelf";
import { LiveGuideDrawer } from "@/components/live-tv/LiveGuideDrawer";
import { useLiveFavorites } from "@/components/live-tv/useLiveFavorites";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

const HUD_HIDE_DELAY_MS = 4_500;
const ZAP_TOAST_DURATION_MS = 2_400;

interface LiveTvWorkspaceProps {
  initialChannels: PublicLiveChannel[];
  partialErrorCount: number;
}

export function LiveTvWorkspace({
  initialChannels,
  partialErrorCount,
}: LiveTvWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { favoriteIds, isFavorite, toggleFavorite } = useLiveFavorites();

  const [activeChannelId, setActiveChannelId] = useState<string>(
    initialChannels[0]?.id ?? "",
  );
  const [selectedCategory, setSelectedCategory] = useState<string>(CATEGORY_ALL);
  const [hudVisible, setHudVisible] = useState<boolean>(true);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [focusSearchOnOpen, setFocusSearchOnOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [muted, setMuted] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [hasPlayerError, setHasPlayerError] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [zapToastChannel, setZapToastChannel] = useState<PublicLiveChannel | null>(null);

  const categories = useMemo(() => {
    const unique = new Set<string>();
    for (const ch of initialChannels) {
      unique.add(ch.group);
    }
    return [...unique].sort((a, b) => a.localeCompare(b, "es"));
  }, [initialChannels]);

  const filteredChannels = useMemo(() => {
    if (selectedCategory === CATEGORY_ALL) {
      return initialChannels;
    }
    if (selectedCategory === CATEGORY_FAVORITES) {
      return initialChannels.filter((ch) => favoriteIds.has(ch.id));
    }
    return initialChannels.filter((ch) => ch.group === selectedCategory);
  }, [favoriteIds, initialChannels, selectedCategory]);

  const activeChannel = useMemo(() => {
    return (
      initialChannels.find((ch) => ch.id === activeChannelId) ??
      initialChannels[0] ??
      null
    );
  }, [activeChannelId, initialChannels]);

  const shouldKeepHudOpen = !isPlaying || hasPlayerError || guideOpen;
  const effectiveHudVisible = hudVisible || shouldKeepHudOpen;

  const scheduleHudHide = useCallback(() => {
    if (hudTimerRef.current) {
      clearTimeout(hudTimerRef.current);
      hudTimerRef.current = null;
    }
    if (shouldKeepHudOpen) return;
    hudTimerRef.current = setTimeout(() => {
      setHudVisible(false);
    }, HUD_HIDE_DELAY_MS);
  }, [shouldKeepHudOpen]);

  const revealHud = useCallback(() => {
    setHudVisible(true);
    scheduleHudHide();
  }, [scheduleHudHide]);

  useEffect(() => {
    if (!shouldKeepHudOpen && hudVisible) {
      scheduleHudHide();
    }
    return () => {
      if (hudTimerRef.current) {
        clearTimeout(hudTimerRef.current);
      }
    };
  }, [hudVisible, scheduleHudHide, shouldKeepHudOpen]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  const flashZapToast = useCallback((channel: PublicLiveChannel) => {
    setZapToastChannel(channel);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setZapToastChannel(null);
    }, ZAP_TOAST_DURATION_MS);
  }, []);

  const handleSelectChannel = useCallback(
    (channel: PublicLiveChannel, silentHud = false) => {
      setActiveChannelId(channel.id);
      setHasPlayerError(false);
      if (silentHud) {
        flashZapToast(channel);
      } else {
        revealHud();
      }
    },
    [flashZapToast, revealHud],
  );

  const zapByOffset = useCallback(
    (offset: number, silentHud = false) => {
      const pool =
        filteredChannels.length > 0 ? filteredChannels : initialChannels;
      if (pool.length === 0 || !activeChannel) return;

      const currentIdx = pool.findIndex((ch) => ch.id === activeChannel.id);
      const baseIdx = currentIdx >= 0 ? currentIdx : 0;
      const nextIdx = (baseIdx + offset + pool.length) % pool.length;
      handleSelectChannel(pool[nextIdx], silentHud);
    },
    [activeChannel, filteredChannels, handleSelectChannel, initialChannels],
  );

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      containerRef.current?.requestFullscreen?.().catch(() => undefined);
    }
  }, []);

  const openGuide = useCallback((withSearchFocus: boolean) => {
    setFocusSearchOnOpen(withSearchFocus);
    setGuideOpen(true);
    setHudVisible(true);
  }, []);

  const closeGuide = useCallback(() => {
    setGuideOpen(false);
    setFocusSearchOnOpen(false);
    scheduleHudHide();
  }, [scheduleHudHide]);

  // HUD-aware keyboard & Smart TV remote shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";

      if (event.key === "Escape") {
        if (guideOpen) {
          event.preventDefault();
          closeGuide();
        } else if (hudVisible && !shouldKeepHudOpen) {
          setHudVisible(false);
        }
        return;
      }

      if (isTyping) return;

      // Dedicated TV / page channel rocker always zaps regardless of HUD state
      if (event.key === "PageUp" || event.key === "ChannelUp") {
        event.preventDefault();
        event.stopPropagation();
        zapByOffset(-1, !effectiveHudVisible);
        return;
      }
      if (event.key === "PageDown" || event.key === "ChannelDown") {
        event.preventDefault();
        event.stopPropagation();
        zapByOffset(1, !effectiveHudVisible);
        return;
      }

      // HUD-aware ArrowUp / ArrowDown: zap when HUD hidden, yield to Smart TV D-Pad when visible
      if (!effectiveHudVisible && !guideOpen) {
        if (event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          zapByOffset(-1, true);
          return;
        }
        if (event.key === "ArrowDown") {
          event.preventDefault();
          event.stopPropagation();
          zapByOffset(1, true);
          return;
        }
        if (
          event.key === "Enter" ||
          event.key === "ArrowLeft" ||
          event.key === "ArrowRight"
        ) {
          event.preventDefault();
          event.stopPropagation();
          revealHud();
          return;
        }
      }

      if (event.key === "/") {
        event.preventDefault();
        openGuide(true);
        return;
      }
      if (event.key === "g" || event.key === "G") {
        event.preventDefault();
        if (guideOpen) {
          closeGuide();
        } else {
          openGuide(false);
        }
        return;
      }
      if (event.key === "f" || event.key === "F") {
        event.preventDefault();
        toggleFullscreen();
        return;
      }
      if (event.key === "m" || event.key === "M") {
        event.preventDefault();
        setMuted((prev) => !prev);
        revealHud();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    closeGuide,
    effectiveHudVisible,
    guideOpen,
    hudVisible,
    openGuide,
    revealHud,
    shouldKeepHudOpen,
    toggleFullscreen,
    zapByOffset,
  ]);

  if (!activeChannel) {
    return (
      <div className="min-h-dvh bg-[#070709] text-white flex flex-col">
        <LiveTopBar
          visible={true}
          totalChannels={0}
          onOpenSearch={() => undefined}
        />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-lg w-full rounded-3xl bg-[#16171d]/80 backdrop-blur-2xl border border-white/12 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.2),0_30px_80px_rgba(0,0,0,0.75)] p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-white/[0.08] border border-white/12 flex items-center justify-center mx-auto mb-5">
              <Radio className="w-6 h-6 text-[#ff2d38]" />
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Sin canales en vivo configurados
            </h1>
            <p className="text-sm text-white/60 mt-2.5 leading-relaxed">
              Agregá una o más listas M3U/M3U8 en la variable de entorno{" "}
              <code className="px-1.5 py-0.5 rounded bg-white/10 text-white/90 text-xs">
                LIVE_PLAYLISTS
              </code>{" "}
              para habilitar el módulo En Vivo.
            </p>
            {partialErrorCount > 0 && (
              <p className="text-xs text-[#ff6b74] mt-3">
                No se pudo cargar alguna lista configurada. Revisá los logs del servidor.
              </p>
            )}
            <Link
              href="/"
              className="inline-flex items-center justify-center mt-6 px-5 py-2.5 rounded-full bg-white text-[#0a0a0c] text-xs font-semibold hover:bg-white/90 transition-colors"
            >
              Volver al inicio
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <FocusContextProvider condition={true} trackChildren={true}>
      <div
        ref={containerRef}
        onMouseMove={revealHud}
        onClick={() => {
          if (!guideOpen) {
            revealHud();
          }
        }}
        className="fixed inset-0 bg-black text-white overflow-hidden select-none"
      >
        {/* Full-bleed Live Player Canvas (keyed on activeChannel.id to reset state on switch) */}
        <LiveVideoPlayer
          key={activeChannel.id}
          channel={activeChannel}
          muted={muted}
          onMutedChange={setMuted}
          onPlayingStateChange={setIsPlaying}
          onErrorStateChange={setHasPlayerError}
          onNextChannel={() => zapByOffset(1)}
        />

        {/* Subtle non-blocking partial-error indicator */}
        {partialErrorCount > 0 && effectiveHudVisible && (
          <div className="fixed top-20 left-4 sm:left-8 z-30 px-3.5 py-1.5 rounded-full bg-[#1c1c20]/70 backdrop-blur-xl border border-white/15 text-[11px] text-white/75">
            Algunas listas configuradas no respondieron ({partialErrorCount})
          </div>
        )}

        {/* Brief Channel Toast on Blind Zapping */}
        {zapToastChannel && !effectiveHudVisible && (
          <div className="pointer-events-none fixed top-8 left-8 z-40 flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#1c1c20]/75 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.6)]">
            <span className="w-2 h-2 rounded-full bg-[#ff2d38] shadow-[0_0_8px_rgba(255,45,56,0.9)]" />
            <span className="text-xs font-semibold text-white/70 tabular-nums">
              {String(zapToastChannel.number).padStart(2, "0")}
            </span>
            <span className="text-sm font-semibold text-white">
              {zapToastChannel.name}
            </span>
            <span className="text-xs text-white/50">{zapToastChannel.group}</span>
          </div>
        )}

        {/* Apple TV Frosted Top Bar */}
        <LiveTopBar
          visible={effectiveHudVisible && !guideOpen}
          totalChannels={initialChannels.length}
          onOpenSearch={() => openGuide(true)}
        />

        {/* Apple TV Frosted Bottom Zapping Shelf */}
        <LiveChannelShelf
          visible={effectiveHudVisible && !guideOpen}
          activeChannel={activeChannel}
          filteredChannels={filteredChannels}
          categories={categories}
          selectedCategory={selectedCategory}
          favoritesCount={favoriteIds.size}
          isActiveFavorite={isFavorite(activeChannel.id)}
          muted={muted}
          isFullscreen={isFullscreen}
          isFavorite={isFavorite}
          onSelectCategory={setSelectedCategory}
          onSelectChannel={(ch) => handleSelectChannel(ch, false)}
          onToggleFavorite={toggleFavorite}
          onPrevChannel={() => zapByOffset(-1)}
          onNextChannel={() => zapByOffset(1)}
          onToggleMute={() => {
            setMuted((prev) => !prev);
            revealHud();
          }}
          onToggleFullscreen={toggleFullscreen}
          onOpenGuide={() => openGuide(false)}
        />

        {/* Fullscreen Frosted Complete Guide & Instant Search */}
        <LiveGuideDrawer
          open={guideOpen}
          focusSearchOnOpen={focusSearchOnOpen}
          searchQuery={searchQuery}
          channels={initialChannels}
          activeChannelId={activeChannel.id}
          isFavorite={isFavorite}
          onSearchChange={setSearchQuery}
          onSelectChannel={(ch) => handleSelectChannel(ch, false)}
          onToggleFavorite={toggleFavorite}
          onClose={closeGuide}
        />
      </div>
    </FocusContextProvider>
  );
}
