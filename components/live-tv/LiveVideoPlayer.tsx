"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  Maximize2,
  Minimize2,
  Volume2,
  VolumeX,
} from "lucide-react";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { LiveHlsPlayer } from "@/components/live-tv/LiveHlsPlayer";
import { LiveMpegTsPlayer } from "@/components/live-tv/LiveMpegTsPlayer";
import {
  DEFAULT_SOURCE_COOLDOWN_MS,
  pickNextHealthySourceIndex,
} from "@/components/live-tv/stall-monitor";
import type {
  LiveStreamFormat,
  PublicLiveChannel,
  PublicLiveChannelSource,
} from "@/lib/live-tv/types";

interface LiveVideoPlayerProps {
  channel: PublicLiveChannel;
  activeSourceIndex: number;
  onSelectSourceIndex: (index: number) => void;
  muted: boolean;
  isFullscreen?: boolean;
  onMutedChange: (muted: boolean) => void;
  onToggleFullscreen?: () => void;
  onPlayingStateChange: (isPlaying: boolean) => void;
  onErrorStateChange: (hasError: boolean) => void;
  onNextChannel?: () => void;
}

export function LiveVideoPlayer({
  channel,
  activeSourceIndex,
  onSelectSourceIndex,
  muted,
  isFullscreen = false,
  onMutedChange,
  onToggleFullscreen,
  onPlayingStateChange,
  onErrorStateChange,
}: LiveVideoPlayerProps) {
  const sources = useMemo<PublicLiveChannelSource[]>(() => {
    if (channel.sources && channel.sources.length > 0) {
      return channel.sources;
    }
    return [
      {
        id: channel.id,
        playbackUrl: channel.playbackUrl,
        streamHint: channel.streamHint,
      },
    ];
  }, [channel.id, channel.playbackUrl, channel.sources, channel.streamHint]);

  const safeSourceIndex =
    activeSourceIndex >= 0 && activeSourceIndex < sources.length
      ? activeSourceIndex
      : 0;
  const activeSource = sources[safeSourceIndex];

  const [resolvedFormat, setResolvedFormat] = useState<LiveStreamFormat | null>(
    activeSource.streamHint === "auto" ? null : activeSource.streamHint,
  );
  const [isBuffering, setIsBuffering] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);
  const [failoverNotice, setFailoverNotice] = useState<string | null>(null);
  const [prevMuted, setPrevMuted] = useState(muted);
  const [prevChannelId, setPrevChannelId] = useState(channel.id);
  const [prevSourceId, setPrevSourceId] = useState(activeSource.id);
  const cooledDownUntilRef = useRef<Map<string, number>>(new Map());

  if (channel.id !== prevChannelId) {
    setPrevChannelId(channel.id);
    setFailoverNotice(null);
  }

  if (activeSource.id !== prevSourceId) {
    setPrevSourceId(activeSource.id);
    setResolvedFormat(
      activeSource.streamHint === "auto" ? null : activeSource.streamHint,
    );
    setIsBuffering(true);
    setHasError(false);
  }

  useEffect(() => {
    cooledDownUntilRef.current.clear();
  }, [channel.id]);

  if (muted !== prevMuted) {
    setPrevMuted(muted);
    if (!muted && autoplayMuted) {
      setAutoplayMuted(false);
    }
  }

  const playerKey = activeSource.id;
  const showAutoplayUnmutePill = autoplayMuted && muted && !hasError;

  const handleError = useCallback(() => {
    const nowMs = Date.now();
    cooledDownUntilRef.current.set(
      activeSource.id,
      nowMs + DEFAULT_SOURCE_COOLDOWN_MS,
    );

    const nextIdx = pickNextHealthySourceIndex(
      sources,
      safeSourceIndex,
      cooledDownUntilRef.current,
      nowMs,
    );

    if (nextIdx !== null) {
      setFailoverNotice(null);
      setIsBuffering(true);
      setHasError(false);
      onSelectSourceIndex(nextIdx);
      return;
    }

    setFailoverNotice(null);
    setIsBuffering(false);
    setHasError(true);
    onErrorStateChange(true);
    onPlayingStateChange(false);
  }, [
    activeSource.id,
    onErrorStateChange,
    onPlayingStateChange,
    onSelectSourceIndex,
    safeSourceIndex,
    sources,
  ]);

  const handleStallFailover = useCallback(() => {
    const nowMs = Date.now();
    const nextIdx = pickNextHealthySourceIndex(
      sources,
      safeSourceIndex,
      cooledDownUntilRef.current,
      nowMs,
    );

    if (nextIdx === null) {
      return;
    }

    cooledDownUntilRef.current.set(
      activeSource.id,
      nowMs + DEFAULT_SOURCE_COOLDOWN_MS,
    );
    setFailoverNotice(`Señal lenta, cambiando a Señal ${nextIdx + 1}...`);
    setIsBuffering(true);
    setHasError(false);
    onSelectSourceIndex(nextIdx);
  }, [activeSource.id, onSelectSourceIndex, safeSourceIndex, sources]);

  // Probe unknown/extensionless channels once to route cleanly to HLS vs MPEG-TS
  useEffect(() => {
    if (activeSource.streamHint !== "auto") {
      return;
    }

    const controller = new AbortController();

    const detectFormat = async () => {
      try {
        const probeUrl = `${activeSource.playbackUrl}${
          activeSource.playbackUrl.includes("?") ? "&" : "?"
        }probe=1`;
        const res = await fetch(probeUrl, {
          signal: controller.signal,
          cache: "no-store",
        });

        if (!res.ok) {
          if (!controller.signal.aborted) {
            handleError();
          }
          return;
        }

        const data = (await res.json()) as { format?: LiveStreamFormat };
        if (!controller.signal.aborted) {
          setResolvedFormat(data.format === "mpegts" ? "mpegts" : "hls");
        }
      } catch {
        if (!controller.signal.aborted) {
          handleError();
        }
      }
    };

    void detectFormat();

    return () => controller.abort();
  }, [activeSource.playbackUrl, activeSource.streamHint, handleError]);

  const handleUnmute = useCallback(() => {
    onMutedChange(false);
    setAutoplayMuted(false);
  }, [onMutedChange]);

  const handleAutoplayMuted = useCallback(() => {
    onMutedChange(true);
    setAutoplayMuted(true);
  }, [onMutedChange]);

  const handlePlayingChange = useCallback(
    (playing: boolean) => {
      if (playing) {
        cooledDownUntilRef.current.delete(activeSource.id);
        setFailoverNotice(null);
        setHasError(false);
        onErrorStateChange(false);
      }
      onPlayingStateChange(playing);
    },
    [activeSource.id, onErrorStateChange, onPlayingStateChange],
  );

  return (
    <div className="relative w-full h-full bg-[#050507] overflow-hidden">
      {resolvedFormat === "hls" && (
        <LiveHlsPlayer
          key={playerKey}
          src={activeSource.playbackUrl}
          title={channel.name}
          muted={muted}
          onBufferingChange={setIsBuffering}
          onPlayingChange={handlePlayingChange}
          onAutoplayMuted={handleAutoplayMuted}
          onError={handleError}
          onStallFailover={handleStallFailover}
        />
      )}

      {resolvedFormat === "mpegts" && (
        <LiveMpegTsPlayer
          key={playerKey}
          src={activeSource.playbackUrl}
          title={channel.name}
          muted={muted}
          onBufferingChange={setIsBuffering}
          onPlayingChange={handlePlayingChange}
          onAutoplayMuted={handleAutoplayMuted}
          onError={handleError}
          onStallFailover={handleStallFailover}
        />
      )}

      {/* Subtle Apple TV top & bottom vignette (desktop full-bleed HUD; minimal on mobile 16:9) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(0,0,0,0.22)_0%,transparent_28%,transparent_72%,rgba(0,0,0,0.52)_100%)] md:bg-[linear-gradient(180deg,rgba(0,0,0,0.58)_0%,rgba(0,0,0,0.04)_24%,rgba(0,0,0,0.04)_55%,rgba(0,0,0,0.82)_84%,rgba(0,0,0,0.96)_100%)]"
      />

      {/* Mobile-only minimal bottom-right quick controls (mute + fullscreen) */}
      {!hasError && (
        <div className="md:hidden absolute bottom-2.5 right-2.5 z-20 flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onMutedChange(!muted);
            }}
            aria-label={muted ? "Activar sonido" : "Silenciar"}
            className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white active:scale-95 transition-transform cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-3.5 h-3.5" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          {onToggleFullscreen && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleFullscreen();
              }}
              aria-label={
                isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"
              }
              className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white active:scale-95 transition-transform cursor-pointer"
            >
              {isFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}
        </div>
      )}

      {/* Buffering indicator */}
      {isBuffering && !hasError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10 px-4">
          <div className="flex items-center gap-2.5 px-4 py-2 md:px-5 md:py-3 rounded-full bg-[#1c1c20]/75 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.6)]">
            <Loader2 className="w-3.5 h-3.5 md:w-4 md:h-4 text-white animate-spin shrink-0" />
            <span className="text-[11px] md:text-xs font-medium tracking-wide text-white/90 truncate max-w-[200px] md:max-w-none">
              {failoverNotice ?? (
                <>
                  Sintonizando {channel.name}
                  {sources.length > 1 ? ` · Señal ${safeSourceIndex + 1}` : ""}
                </>
              )}
            </span>
          </div>
        </div>
      )}

      {/* Autoplay muted pill */}
      {showAutoplayUnmutePill && (
        <div className="absolute top-3 right-3 md:top-20 md:right-6 z-30">
          <FocusElementProvider
            strokeSize={0}
            className="rounded-full"
            styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
            onEnterPress={handleUnmute}
          >
            <button
              type="button"
              onClick={handleUnmute}
              className="flex items-center gap-1.5 md:gap-2 px-3 py-1.5 md:px-4 md:py-2 rounded-full bg-[#1c1c20]/80 backdrop-blur-2xl border border-white/20 text-white text-[11px] md:text-xs font-medium shadow-[inset_0_0.5px_0_rgba(255,255,255,0.24),0_10px_28px_rgba(0,0,0,0.55)] hover:bg-white/20 transition-colors cursor-pointer"
            >
              <VolumeX className="w-3.5 h-3.5" />
              <span>Activar sonido</span>
              <Volume2 className="w-3.5 h-3.5 opacity-70" />
            </button>
          </FocusElementProvider>
        </div>
      )}

      {/* Offline / Stream Error pill matching buffering style */}
      {hasError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20 px-4">
          <div className="flex items-center gap-2.5 px-4 py-2 md:px-5 md:py-3 rounded-full bg-[#1c1c20]/75 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.6)]">
            <span className="w-2 h-2 rounded-full bg-[#ff2d38] shrink-0" />
            <span className="text-[11px] md:text-xs font-medium tracking-wide text-white/90 truncate max-w-[240px] md:max-w-none">
              {channel.name} no disponible temporalmente
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
