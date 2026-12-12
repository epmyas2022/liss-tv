"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Radio } from "lucide-react";
import { Navbar } from "@/components/layout/Navbar";
import FocusContextProvider from "@/components/providers/FocusContextProvider";
import { LiveVideoPlayer } from "@/components/live-tv/LiveVideoPlayer";
import {
  CATEGORY_ALL,
  CATEGORY_FAVORITES,
  LiveChannelShelf,
} from "@/components/live-tv/LiveChannelShelf";
import { LiveGuideDrawer } from "@/components/live-tv/LiveGuideDrawer";
import { LiveMobileChannelPanel } from "@/components/live-tv/LiveMobileChannelPanel";
import { useLiveFavorites } from "@/components/live-tv/useLiveFavorites";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

const HUD_HIDE_DELAY_MS = 4_500;
const ZAP_TOAST_DURATION_MS = 2_400;
const CATALOG_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const SPORTS_EVENTS_GROUP = "Eventos en Vivo";

const subscribeNoop = () => () => {};
const getClientMounted = () => true;
const getServerMounted = () => false;

function formatLocalKickoffTime(startsAt: string): string | null {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

interface LiveTvWorkspaceProps {
  initialChannels: PublicLiveChannel[];
  partialErrorCount: number;
}

export function LiveTvWorkspace({
  initialChannels,
  partialErrorCount,
}: LiveTvWorkspaceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerBoxRef = useRef<HTMLDivElement | null>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { favoriteIds, isFavorite, toggleFavorite } = useLiveFavorites();

  const [channels, setChannels] = useState<PublicLiveChannel[]>(initialChannels);
  const isClient = useSyncExternalStore(
    subscribeNoop,
    getClientMounted,
    getServerMounted,
  );
  const [activeChannelId, setActiveChannelId] = useState<string>(
    () =>
      initialChannels.find((ch) => !ch.isDynamic)?.id ??
      initialChannels[0]?.id ??
      "",
  );
  const [activeSourceIndex, setActiveSourceIndex] = useState<number>(0);
  const [selectedCategory, setSelectedCategory] = useState<string>(CATEGORY_ALL);
  const [hudVisible, setHudVisible] = useState<boolean>(true);
  const [guideOpen, setGuideOpen] = useState<boolean>(false);
  const [focusSearchOnOpen, setFocusSearchOnOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [muted, setMuted] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [hasPlayerError, setHasPlayerError] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isMobileExpanded, setIsMobileExpanded] = useState<boolean>(false);
  const [zapToastChannel, setZapToastChannel] = useState<PublicLiveChannel | null>(null);

  useEffect(() => {
    let active = true;

    const refreshCatalog = async () => {
      try {
        const res = await fetch("/api/live/channels", {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!res.ok || !active) return;
        const data: unknown = await res.json();
        if (
          !active ||
          !data ||
          typeof data !== "object" ||
          !Array.isArray((data as { channels?: unknown }).channels)
        ) {
          return;
        }
        const nextChannels = (data as { channels: PublicLiveChannel[] }).channels;
        if (nextChannels.length > 0) {
          setChannels(nextChannels);
        }
      } catch {
        // Silent background refresh failure: keep current channels intact
      }
    };

    const intervalId = setInterval(() => {
      void refreshCatalog();
    }, CATALOG_REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(intervalId);
    };
  }, []);

  const displayChannels = useMemo(() => {
    if (!isClient) {
      return channels;
    }
    return channels.map((ch) => {
      if (!ch.startsAt) {
        return ch;
      }
      const localTime = formatLocalKickoffTime(ch.startsAt);
      if (!localTime) {
        return ch;
      }
      return {
        ...ch,
        name: `${ch.name} · ${localTime}`,
      };
    });
  }, [channels, isClient]);

  const categories = useMemo(() => {
    const unique = new Set<string>();
    for (const ch of displayChannels) {
      unique.add(ch.group);
    }
    return [...unique].sort((a, b) => {
      if (a === SPORTS_EVENTS_GROUP) return -1;
      if (b === SPORTS_EVENTS_GROUP) return 1;
      return a.localeCompare(b, "es");
    });
  }, [displayChannels]);

  const filteredChannels = useMemo(() => {
    if (selectedCategory === CATEGORY_ALL) {
      return displayChannels;
    }
    if (selectedCategory === CATEGORY_FAVORITES) {
      return displayChannels.filter((ch) => favoriteIds.has(ch.id));
    }
    return displayChannels.filter((ch) => ch.group === selectedCategory);
  }, [displayChannels, favoriteIds, selectedCategory]);

  const activeChannel = useMemo(() => {
    return (
      displayChannels.find((ch) => ch.id === activeChannelId) ??
      displayChannels.find((ch) => !ch.isDynamic) ??
      displayChannels[0] ??
      null
    );
  }, [activeChannelId, displayChannels]);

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
      setActiveSourceIndex(0);
      setHasPlayerError(false);
      if (silentHud) {
        flashZapToast(channel);
      } else {
        revealHud();
      }
    },
    [flashZapToast, revealHud],
  );

  const handleSelectSourceIndex = useCallback(
    (index: number) => {
      setActiveSourceIndex(index);
      setHasPlayerError(false);
      revealHud();
    },
    [revealHud],
  );

  const zapByOffset = useCallback(
    (offset: number, silentHud = false) => {
      const pool =
        filteredChannels.length > 0 ? filteredChannels : displayChannels;
      if (pool.length === 0 || !activeChannel) return;

      const currentIdx = pool.findIndex((ch) => ch.id === activeChannel.id);
      const baseIdx = currentIdx >= 0 ? currentIdx : 0;
      const nextIdx = (baseIdx + offset + pool.length) % pool.length;
      handleSelectChannel(pool[nextIdx], silentHud);
    },
    [activeChannel, displayChannels, filteredChannels, handleSelectChannel],
  );

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    const isSmallViewport =
      typeof window !== "undefined" && window.innerWidth < 768;

    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
      setIsMobileExpanded(false);
      return;
    }

    if (isMobileExpanded) {
      setIsMobileExpanded(false);
      return;
    }

    const target = isSmallViewport ? playerBoxRef.current : containerRef.current;
    if (target?.requestFullscreen) {
      target.requestFullscreen().catch(() => {
        if (isSmallViewport) {
          setIsMobileExpanded(true);
        }
      });
    } else if (isSmallViewport) {
      setIsMobileExpanded(true);
    }
  }, [isMobileExpanded]);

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
        if (isMobileExpanded) {
          event.preventDefault();
          setIsMobileExpanded(false);
        } else if (guideOpen) {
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
        return;
      }
      if (
        (event.key === "s" || event.key === "S") &&
        activeChannel &&
        activeChannel.sources.length > 1
      ) {
        event.preventDefault();
        setActiveSourceIndex((prev) => (prev + 1) % activeChannel.sources.length);
        setHasPlayerError(false);
        revealHud();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    activeChannel,
    closeGuide,
    effectiveHudVisible,
    guideOpen,
    hudVisible,
    isMobileExpanded,
    openGuide,
    revealHud,
    shouldKeepHudOpen,
    toggleFullscreen,
    zapByOffset,
  ]);

  if (!activeChannel) {
    return (
      <FocusContextProvider condition={true} trackChildren={true}>
        <div className="min-h-dvh bg-[#090a0c] text-white flex flex-col">
          <Suspense fallback={null}>
            <Navbar />
          </Suspense>
          <main className="flex-1 flex items-center justify-center px-6 pt-24 pb-24">
            <div className="max-w-md w-full rounded-2xl bg-[#13151a]/80 backdrop-blur-2xl border border-white/[0.08] shadow-[0_24px_70px_rgba(0,0,0,0.75)] px-8 py-12 text-center">
              <div className="w-12 h-12 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center mx-auto mb-5">
                <Radio className="w-5 h-5 text-[#e50914]" />
              </div>
              <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-white">
                Sin canales en vivo configurados
              </h1>
            </div>
          </main>
        </div>
      </FocusContextProvider>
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
        className="min-h-dvh bg-[#090a0c] text-white flex flex-col pt-[64px] pb-[76px] md:fixed md:inset-0 md:bg-black md:overflow-hidden md:pt-0 md:pb-0 select-none"
      >
        {/* Existing Liss TV AppBar (always visible on mobile unless expanded; fades with HUD on desktop/TV) */}
        <div
          className={`transition-opacity duration-300 ease-out ${
            isMobileExpanded || guideOpen
              ? "opacity-0 pointer-events-none"
              : effectiveHudVisible
                ? "opacity-100 pointer-events-auto"
                : "opacity-100 pointer-events-auto md:opacity-0 md:pointer-events-none"
          }`}
        >
          <Suspense fallback={null}>
            <Navbar />
          </Suspense>
        </div>

        {/* Live Player Stage: sticky 16:9 on mobile, full-bleed 100% canvas on desktop/TV */}
        <div
          ref={playerBoxRef}
          className={
            isMobileExpanded
              ? "fixed inset-0 z-50 w-full h-dvh bg-black"
              : "sticky top-[64px] z-20 w-full aspect-video bg-black shrink-0 shadow-[0_14px_38px_rgba(0,0,0,0.85)] md:static md:w-full md:h-full md:aspect-auto md:shadow-none"
          }
        >
          <LiveVideoPlayer
            key={activeChannel.id}
            channel={activeChannel}
            activeSourceIndex={activeSourceIndex}
            onSelectSourceIndex={setActiveSourceIndex}
            muted={muted}
            isFullscreen={isFullscreen || isMobileExpanded}
            onMutedChange={setMuted}
            onToggleFullscreen={toggleFullscreen}
            onPlayingStateChange={setIsPlaying}
            onErrorStateChange={setHasPlayerError}
            onNextChannel={() => zapByOffset(1)}
          />
        </div>

        {/* Subtle non-blocking partial-error indicator (desktop/TV) */}
        {partialErrorCount > 0 && effectiveHudVisible && (
          <div className="hidden md:block fixed top-20 left-8 z-30 px-3.5 py-1.5 rounded-full bg-[#1c1c20]/70 backdrop-blur-xl border border-white/15 text-[11px] text-white/75">
            Algunas listas configuradas no respondieron ({partialErrorCount})
          </div>
        )}

        {/* Brief Channel Toast on Blind Zapping (desktop/TV) */}
        {zapToastChannel && !effectiveHudVisible && (
          <div className="hidden md:flex pointer-events-none fixed top-8 left-8 z-40 items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#1c1c20]/75 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.6)]">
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

        {/* Mobile Channel Browser (scrolls cleanly below sticky 16:9 player) */}
        <LiveMobileChannelPanel
          activeChannel={activeChannel}
          activeSourceIndex={activeSourceIndex}
          filteredChannels={filteredChannels}
          categories={categories}
          selectedCategory={selectedCategory}
          favoritesCount={favoriteIds.size}
          isActiveFavorite={isFavorite(activeChannel.id)}
          isFavorite={isFavorite}
          onSelectCategory={setSelectedCategory}
          onSelectChannel={(ch) => handleSelectChannel(ch, false)}
          onSelectSourceIndex={handleSelectSourceIndex}
          onToggleFavorite={toggleFavorite}
          onPrevChannel={() => zapByOffset(-1)}
          onNextChannel={() => zapByOffset(1)}
          onOpenSearch={() => openGuide(true)}
          onOpenGuide={() => openGuide(false)}
        />

        {/* Desktop / Smart TV Apple TV Frosted Bottom Zapping Shelf */}
        <LiveChannelShelf
          visible={effectiveHudVisible && !guideOpen}
          activeChannel={activeChannel}
          activeSourceIndex={activeSourceIndex}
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
          onSelectSourceIndex={handleSelectSourceIndex}
          onToggleFavorite={toggleFavorite}
          onPrevChannel={() => zapByOffset(-1)}
          onNextChannel={() => zapByOffset(1)}
          onToggleMute={() => {
            setMuted((prev) => !prev);
            revealHud();
          }}
          onToggleFullscreen={toggleFullscreen}
          onOpenGuide={() => openGuide(false)}
          onOpenSearch={() => openGuide(true)}
        />

        {/* Fullscreen Frosted Complete Guide & Instant Search */}
        <LiveGuideDrawer
          open={guideOpen}
          focusSearchOnOpen={focusSearchOnOpen}
          searchQuery={searchQuery}
          channels={displayChannels}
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
