"use client";

import { useEffect, useRef } from "react";
import type HlsType from "hls.js";
import { PlaybackStallTracker } from "@/components/live-tv/stall-monitor";

const MAX_RECOVERY_ATTEMPTS = 4;
const STALL_CHECK_INTERVAL_MS = 1_000;

interface LiveHlsPlayerProps {
  src: string;
  title: string;
  muted: boolean;
  onBufferingChange: (buffering: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
  onAutoplayMuted: () => void;
  onError: () => void;
  onStallFailover?: () => void;
}

export function LiveHlsPlayer({
  src,
  title,
  muted,
  onBufferingChange,
  onPlayingChange,
  onAutoplayMuted,
  onError,
  onStallFailover,
}: LiveHlsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mutedRef = useRef(muted);
  const callbacksRef = useRef({
    onBufferingChange,
    onPlayingChange,
    onAutoplayMuted,
    onError,
    onStallFailover,
  });

  useEffect(() => {
    callbacksRef.current = {
      onBufferingChange,
      onPlayingChange,
      onAutoplayMuted,
      onError,
      onStallFailover,
    };
  }, [
    onAutoplayMuted,
    onBufferingChange,
    onError,
    onPlayingChange,
    onStallFailover,
  ]);

  useEffect(() => {
    mutedRef.current = muted;
    const video = videoRef.current;
    if (video) {
      video.muted = muted;
    }
  }, [muted]);

  useEffect(() => {
    let disposed = false;
    let hls: HlsType | null = null;
    let mediaRecoveryAttempts = 0;
    let networkRecoveryAttempts = 0;
    let swappedAudioCodec = false;
    const stallTracker = new PlaybackStallTracker();
    let stallTimer: ReturnType<typeof setInterval> | null = null;

    const video = videoRef.current;
    if (!video) return;

    const clearStallTimer = () => {
      if (stallTimer !== null) {
        clearInterval(stallTimer);
        stallTimer = null;
      }
    };

    const triggerStallFailover = () => {
      clearStallTimer();
      stallTracker.reset();
      if (!disposed) {
        callbacksRef.current.onStallFailover?.();
      }
    };

    const startBufferingTracking = () => {
      if (disposed) return;
      const result = stallTracker.recordBufferingStart(Date.now());
      if (result.shouldFailover) {
        triggerStallFailover();
        return;
      }
      if (stallTimer === null) {
        stallTimer = setInterval(() => {
          if (disposed) {
            clearStallTimer();
            return;
          }
          if (stallTracker.checkProlongedStall(Date.now())) {
            triggerStallFailover();
          }
        }, STALL_CHECK_INTERVAL_MS);
      }
    };

    const destroyHls = () => {
      clearStallTimer();
      if (!hls) return;
      try {
        hls.destroy();
      } catch {
        // Ignore teardown errors during rapid channel zapping
      }
      hls = null;
    };

    const tryAutoplay = () => {
      if (disposed || !video) return;
      video.muted = mutedRef.current;
      video.play().catch(() => {
        if (disposed) return;
        video.muted = true;
        callbacksRef.current.onAutoplayMuted();
        video.play().catch(() => {
          if (!disposed) {
            callbacksRef.current.onPlayingChange(false);
          }
        });
      });
    };

    const handleWaiting = () => {
      callbacksRef.current.onBufferingChange(true);
      startBufferingTracking();
    };
    const handlePlaying = () => {
      mediaRecoveryAttempts = 0;
      networkRecoveryAttempts = 0;
      clearStallTimer();
      stallTracker.recordPlaying(Date.now());
      callbacksRef.current.onBufferingChange(false);
      callbacksRef.current.onPlayingChange(true);
    };
    const handlePause = () => {
      clearStallTimer();
      callbacksRef.current.onPlayingChange(false);
    };
    const handleCanPlay = () => {
      callbacksRef.current.onBufferingChange(false);
      tryAutoplay();
    };
    const handleNativeError = () => {
      if (disposed || hls) return;
      clearStallTimer();
      callbacksRef.current.onBufferingChange(false);
      callbacksRef.current.onPlayingChange(false);
      callbacksRef.current.onError();
    };

    video.addEventListener("waiting", handleWaiting);
    video.addEventListener("playing", handlePlaying);
    video.addEventListener("pause", handlePause);
    video.addEventListener("canplay", handleCanPlay);
    video.addEventListener("error", handleNativeError);

    const start = async () => {
      try {
        const hlsModule = await import("hls.js");
        if (disposed) return;

        const Hls = hlsModule.default;
        if (!Hls.isSupported()) {
          if (video.canPlayType("application/vnd.apple.mpegurl")) {
            video.src = src;
            tryAutoplay();
            return;
          }
          callbacksRef.current.onError();
          return;
        }

        const instance = new Hls({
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
          manifestLoadingMaxRetry: 3,
          manifestLoadingTimeOut: 22_000,
          levelLoadingMaxRetry: 4,
          fragLoadingMaxRetry: 3,
          fragLoadingRetryDelay: 400,
          fragLoadingTimeOut: 12_000,
        });
        hls = instance;

        instance.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!disposed) {
            tryAutoplay();
          }
        });

        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (disposed) return;

          const isExpiredSegment =
            data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR &&
            data.response?.code === 404;

          if (!data.fatal && !isExpiredSegment) {
            return;
          }

          if (isExpiredSegment || data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (networkRecoveryAttempts < MAX_RECOVERY_ATTEMPTS) {
              networkRecoveryAttempts += 1;
              callbacksRef.current.onBufferingChange(true);
              instance.startLoad(-1);
              return;
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            if (mediaRecoveryAttempts < MAX_RECOVERY_ATTEMPTS) {
              mediaRecoveryAttempts += 1;
              callbacksRef.current.onBufferingChange(true);
              if (mediaRecoveryAttempts === 2 && !swappedAudioCodec) {
                swappedAudioCodec = true;
                instance.swapAudioCodec();
              }
              instance.recoverMediaError();
              return;
            }
          }

          destroyHls();
          callbacksRef.current.onBufferingChange(false);
          callbacksRef.current.onPlayingChange(false);
          callbacksRef.current.onError();
        });

        instance.loadSource(src);
        instance.attachMedia(video);
      } catch {
        if (!disposed) {
          destroyHls();
          callbacksRef.current.onError();
        }
      }
    };

    startBufferingTracking();
    void start();

    return () => {
      disposed = true;
      clearStallTimer();
      stallTracker.reset();
      video.removeEventListener("waiting", handleWaiting);
      video.removeEventListener("playing", handlePlaying);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("canplay", handleCanPlay);
      video.removeEventListener("error", handleNativeError);
      destroyHls();
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);

  return (
    <video
      ref={videoRef}
      aria-label={title}
      playsInline
      autoPlay
      muted={muted}
      className="w-full h-full object-contain bg-[#050507]"
    />
  );
}
