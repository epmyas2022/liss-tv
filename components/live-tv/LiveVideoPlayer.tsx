"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MediaPlayer,
  MediaProvider,
  type HLSProvider,
  type MediaPlayerInstance,
} from "@vidstack/react";
import {
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { LiveMpegTsPlayer } from "@/components/live-tv/LiveMpegTsPlayer";
import type { LiveStreamFormat, PublicLiveChannel } from "@/lib/live-tv/types";

const MAX_LIVE_RECOVERIES = 4;

interface HlsErrorPayload {
  fatal?: boolean;
  type?: string;
  details?: string;
  response?: {
    code?: number;
  };
}

interface LiveVideoPlayerProps {
  channel: PublicLiveChannel;
  muted: boolean;
  isFullscreen?: boolean;
  onMutedChange: (muted: boolean) => void;
  onToggleFullscreen?: () => void;
  onPlayingStateChange: (isPlaying: boolean) => void;
  onErrorStateChange: (hasError: boolean) => void;
  onNextChannel: () => void;
}

export function LiveVideoPlayer({
  channel,
  muted,
  isFullscreen = false,
  onMutedChange,
  onToggleFullscreen,
  onPlayingStateChange,
  onErrorStateChange,
  onNextChannel,
}: LiveVideoPlayerProps) {
  const playerRef = useRef<MediaPlayerInstance | null>(null);
  const recoveryAttemptsRef = useRef(0);
  const recoveringRef = useRef(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [resolvedFormat, setResolvedFormat] = useState<LiveStreamFormat | null>(
    channel.streamHint === "auto" ? null : channel.streamHint,
  );
  const [isBuffering, setIsBuffering] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [autoplayMuted, setAutoplayMuted] = useState(false);
  const [prevMuted, setPrevMuted] = useState(muted);

  if (muted !== prevMuted) {
    setPrevMuted(muted);
    if (!muted && autoplayMuted) {
      setAutoplayMuted(false);
    }
  }

  const playerKey = `${channel.id}-${retryNonce}`;
  const showAutoplayUnmutePill = autoplayMuted && muted && !hasError;

  // Probe unknown/extensionless channels once to route cleanly to HLS vs MPEG-TS
  useEffect(() => {
    if (channel.streamHint !== "auto") {
      return;
    }

    const controller = new AbortController();

    const detectFormat = async () => {
      try {
        const probeUrl = `${channel.playbackUrl}${
          channel.playbackUrl.includes("?") ? "&" : "?"
        }probe=1`;
        const res = await fetch(probeUrl, {
          signal: controller.signal,
          cache: "no-store",
        });

        if (!res.ok) {
          if (!controller.signal.aborted) {
            setIsBuffering(false);
            setHasError(true);
            onErrorStateChange(true);
            onPlayingStateChange(false);
          }
          return;
        }

        const data = (await res.json()) as { format?: LiveStreamFormat };
        if (!controller.signal.aborted) {
          setResolvedFormat(data.format === "mpegts" ? "mpegts" : "hls");
        }
      } catch {
        if (!controller.signal.aborted) {
          setIsBuffering(false);
          setHasError(true);
          onErrorStateChange(true);
          onPlayingStateChange(false);
        }
      }
    };

    void detectFormat();

    return () => controller.abort();
  }, [
    channel.playbackUrl,
    channel.streamHint,
    onErrorStateChange,
    onPlayingStateChange,
    retryNonce,
  ]);

  useEffect(() => {
    recoveryAttemptsRef.current = 0;
    recoveringRef.current = false;
  }, [channel.id, retryNonce]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    player.muted = muted;
  }, [muted]);

  const handleCanPlay = useCallback(() => {
    setIsBuffering(false);
    setHasError(false);
    onErrorStateChange(false);

    const player = playerRef.current;
    if (!player) return;

    player.play().catch(() => {
      player.muted = true;
      onMutedChange(true);
      setAutoplayMuted(true);
      player.play().catch(() => {
        onPlayingStateChange(false);
      });
    });
  }, [onErrorStateChange, onMutedChange, onPlayingStateChange]);

  const handleError = useCallback(() => {
    if (recoveringRef.current) {
      recoveringRef.current = false;
      setIsBuffering(true);
      return;
    }
    setIsBuffering(false);
    setHasError(true);
    onErrorStateChange(true);
    onPlayingStateChange(false);
  }, [onErrorStateChange, onPlayingStateChange]);

  const handleRetry = useCallback(() => {
    setHasError(false);
    setIsBuffering(true);
    onErrorStateChange(false);
    if (channel.streamHint === "auto") {
      setResolvedFormat(null);
    }
    setRetryNonce((prev) => prev + 1);
  }, [channel.streamHint, onErrorStateChange]);

  const handleUnmute = useCallback(() => {
    const player = playerRef.current;
    if (player) {
      player.muted = false;
    }
    onMutedChange(false);
    setAutoplayMuted(false);
  }, [onMutedChange]);

  const handleMpegTsAutoplayMuted = useCallback(() => {
    onMutedChange(true);
    setAutoplayMuted(true);
  }, [onMutedChange]);

  return (
    <div className="relative w-full h-full bg-[#050507] overflow-hidden">
      {resolvedFormat === "hls" && (
        <MediaPlayer
          key={playerKey}
          ref={playerRef}
          src={{
            src: channel.playbackUrl,
            type: "application/x-mpegurl",
          }}
          title={channel.name}
          viewType="video"
          streamType="live"
          load="eager"
          playsInline
          autoPlay
          muted={muted}
          logLevel="warn"
          className="w-full h-full [&_video]:w-full [&_video]:h-full [&_video]:object-contain"
          onProviderChange={(provider) => {
            if (provider?.type === "hls") {
              const hls = provider as HLSProvider;
              hls.config = {
                enableWorker: true,
                lowLatencyMode: false,
                liveSyncDurationCount: 3,
                liveMaxLatencyDurationCount: 10,
                liveDurationInfinity: true,
                maxBufferLength: 24,
                maxMaxBufferLength: 40,
                backBufferLength: 10,
                maxBufferHole: 1.5,
                nudgeMaxRetry: 8,
                manifestLoadingMaxRetry: 4,
                manifestLoadingTimeOut: 10000,
                levelLoadingMaxRetry: 4,
                fragLoadingMaxRetry: 2,
                fragLoadingRetryDelay: 400,
                fragLoadingTimeOut: 12000,
              };
              hls.onInstance((instance) => {
                const hlsEvents = hls.ctor?.Events;
                const hlsErrorTypes = hls.ctor?.ErrorTypes;
                if (!hlsEvents || !hlsErrorTypes) return;

                instance.on(
                  hlsEvents.ERROR,
                  (_event: string, data: HlsErrorPayload) => {
                  const isExpiredSegment =
                    data.details === "fragLoadError" &&
                    data.response?.code === 404;

                  if (!data.fatal && !isExpiredSegment) {
                    return;
                  }

                  if (recoveryAttemptsRef.current >= MAX_LIVE_RECOVERIES) {
                    recoveringRef.current = false;
                    return;
                  }

                  if (
                    isExpiredSegment ||
                    data.type === hlsErrorTypes.NETWORK_ERROR
                  ) {
                    recoveryAttemptsRef.current += 1;
                    recoveringRef.current = true;
                    setIsBuffering(true);
                    instance.startLoad(-1);
                    return;
                  }

                  if (data.type === hlsErrorTypes.MEDIA_ERROR) {
                    recoveryAttemptsRef.current += 1;
                    recoveringRef.current = true;
                    setIsBuffering(true);
                    instance.recoverMediaError();
                  }
                });
              });
            }
          }}
          onWaiting={() => setIsBuffering(true)}
          onPlaying={() => {
            recoveryAttemptsRef.current = 0;
            recoveringRef.current = false;
            setIsBuffering(false);
            setHasError(false);
            onErrorStateChange(false);
            onPlayingStateChange(true);
          }}
          onPause={() => onPlayingStateChange(false)}
          onCanPlay={handleCanPlay}
          onError={handleError}
        >
          <MediaProvider />
        </MediaPlayer>
      )}

      {resolvedFormat === "mpegts" && (
        <LiveMpegTsPlayer
          key={playerKey}
          src={channel.playbackUrl}
          title={channel.name}
          muted={muted}
          onBufferingChange={setIsBuffering}
          onPlayingChange={(playing) => {
            if (playing) {
              setHasError(false);
              onErrorStateChange(false);
            }
            onPlayingStateChange(playing);
          }}
          onAutoplayMuted={handleMpegTsAutoplayMuted}
          onError={handleError}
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
              Sintonizando {channel.name}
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

      {/* Offline / Stream Error overlay (compact inside 16:9 on mobile, elevated above shelf on desktop) */}
      {hasError && (
        <div className="absolute inset-0 z-[35] flex items-center justify-center p-3 md:p-6 md:pt-20 md:pb-72 bg-black/80 backdrop-blur-md">
          <div className="max-w-md w-full rounded-xl md:rounded-2xl bg-[#1a1b20]/90 backdrop-blur-3xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_28px_70px_rgba(0,0,0,0.75)] px-4 py-4 md:p-7 text-center">
            <div className="hidden md:inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.08] border border-white/10 text-[11px] font-medium text-white/75 mb-4">
              <span className="w-2 h-2 rounded-full bg-[#ff2d38]" />
              Canal {String(channel.number).padStart(2, "0")} · {channel.group}
            </div>
            <h2 className="text-sm sm:text-base md:text-xl font-semibold tracking-tight text-white">
              Señal temporalmente no disponible
            </h2>
            <p className="hidden sm:block text-xs md:text-sm text-white/60 mt-1.5 md:mt-2 leading-relaxed">
              No se pudo conectar con la transmisión en vivo de{" "}
              <span className="text-white/90 font-medium">{channel.name}</span>.
            </p>
            <div className="flex items-center justify-center gap-2 md:gap-3 mt-3 md:mt-6">
              <FocusElementProvider
                strokeSize={0}
                className="rounded-full"
                styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
                onEnterPress={handleRetry}
              >
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex items-center gap-1.5 md:gap-2 px-3.5 py-2 md:px-5 md:py-2.5 rounded-full bg-white text-[#0a0a0c] text-[11px] md:text-xs font-semibold hover:bg-white/90 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Reintentar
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
                  className="inline-flex items-center gap-1.5 md:gap-2 px-3.5 py-2 md:px-5 md:py-2.5 rounded-full bg-white/12 border border-white/15 text-white text-[11px] md:text-xs font-medium hover:bg-white/20 transition-colors cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  Siguiente canal
                </button>
              </FocusElementProvider>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
