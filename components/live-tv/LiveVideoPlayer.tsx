"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  MediaPlayer,
  MediaProvider,
  type HLSProvider,
  type MediaPlayerInstance,
} from "@vidstack/react";
import { Loader2, RefreshCw, SkipForward, Volume2, VolumeX } from "lucide-react";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { LiveMpegTsPlayer } from "@/components/live-tv/LiveMpegTsPlayer";
import type { LiveStreamFormat, PublicLiveChannel } from "@/lib/live-tv/types";

interface LiveVideoPlayerProps {
  channel: PublicLiveChannel;
  muted: boolean;
  onMutedChange: (muted: boolean) => void;
  onPlayingStateChange: (isPlaying: boolean) => void;
  onErrorStateChange: (hasError: boolean) => void;
  onNextChannel: () => void;
}

export function LiveVideoPlayer({
  channel,
  muted,
  onMutedChange,
  onPlayingStateChange,
  onErrorStateChange,
  onNextChannel,
}: LiveVideoPlayerProps) {
  const playerRef = useRef<MediaPlayerInstance | null>(null);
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
                liveMaxLatencyDurationCount: 8,
                maxBufferLength: 20,
                maxMaxBufferLength: 35,
                backBufferLength: 10,
                manifestLoadingMaxRetry: 3,
                manifestLoadingTimeOut: 10000,
                levelLoadingMaxRetry: 3,
                fragLoadingMaxRetry: 3,
                fragLoadingTimeOut: 12000,
              };
            }
          }}
          onWaiting={() => setIsBuffering(true)}
          onPlaying={() => {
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

      {/* Subtle Apple TV top & bottom vignette for control legibility */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(0,0,0,0.58)_0%,rgba(0,0,0,0.04)_24%,rgba(0,0,0,0.04)_55%,rgba(0,0,0,0.82)_84%,rgba(0,0,0,0.96)_100%)]"
      />

      {/* Buffering indicator */}
      {isBuffering && !hasError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-10">
          <div className="flex items-center gap-3 px-5 py-3 rounded-full bg-[#1c1c20]/70 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_16px_40px_rgba(0,0,0,0.6)]">
            <Loader2 className="w-4 h-4 text-white animate-spin" />
            <span className="text-xs font-medium tracking-wide text-white/90">
              Sintonizando {channel.name}
            </span>
          </div>
        </div>
      )}

      {/* Autoplay muted pill */}
      {showAutoplayUnmutePill && (
        <div className="absolute top-20 right-6 z-30">
          <FocusElementProvider
            strokeSize={0}
            className="rounded-full"
            styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
            onEnterPress={handleUnmute}
          >
            <button
              type="button"
              onClick={handleUnmute}
              className="flex items-center gap-2 px-4 py-2 rounded-full bg-[#1c1c20]/75 backdrop-blur-2xl border border-white/20 text-white text-xs font-medium shadow-[inset_0_0.5px_0_rgba(255,255,255,0.24),0_10px_28px_rgba(0,0,0,0.55)] hover:bg-white/20 transition-colors cursor-pointer"
            >
              <VolumeX className="w-3.5 h-3.5" />
              <span>Activar sonido</span>
              <Volume2 className="w-3.5 h-3.5 opacity-70" />
            </button>
          </FocusElementProvider>
        </div>
      )}

      {/* Offline / Stream Error overlay (positioned above LiveChannelShelf so actions are never obscured) */}
      {hasError && (
        <div className="absolute inset-0 z-[35] flex items-center justify-center p-6 pt-20 pb-64 sm:pb-72 bg-black/75 backdrop-blur-md">
          <div className="max-w-md w-full rounded-2xl bg-[#1a1b20]/85 backdrop-blur-3xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_28px_70px_rgba(0,0,0,0.75)] p-7 text-center">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.08] border border-white/10 text-[11px] font-medium text-white/75 mb-4">
              <span className="w-2 h-2 rounded-full bg-[#ff2d38]" />
              Canal {String(channel.number).padStart(2, "0")} · {channel.group}
            </div>
            <h2 className="text-xl font-semibold tracking-tight text-white">
              Señal temporalmente no disponible
            </h2>
            <p className="text-sm text-white/60 mt-2 leading-relaxed">
              No se pudo conectar con la transmisión en vivo de{" "}
              <span className="text-white/90 font-medium">{channel.name}</span>.
            </p>
            <div className="flex items-center justify-center gap-3 mt-6">
              <FocusElementProvider
                strokeSize={0}
                className="rounded-full"
                styleFocus={{ outline: "2px solid rgba(255,255,255,0.92)", outlineOffset: "2px" }}
                onEnterPress={handleRetry}
              >
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white text-[#0a0a0c] text-xs font-semibold hover:bg-white/90 transition-colors cursor-pointer"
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
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-white/12 border border-white/15 text-white text-xs font-medium hover:bg-white/20 transition-colors cursor-pointer"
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
