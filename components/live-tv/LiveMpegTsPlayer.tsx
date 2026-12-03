"use client";

import { useEffect, useRef } from "react";
import type Mpegts from "mpegts.js";

interface LiveMpegTsPlayerProps {
  src: string;
  title: string;
  muted: boolean;
  onBufferingChange: (buffering: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
  onAutoplayMuted: () => void;
  onError: () => void;
}

export function LiveMpegTsPlayer({
  src,
  title,
  muted,
  onBufferingChange,
  onPlayingChange,
  onAutoplayMuted,
  onError,
}: LiveMpegTsPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mutedRef = useRef(muted);
  const callbacksRef = useRef({
    onBufferingChange,
    onPlayingChange,
    onAutoplayMuted,
    onError,
  });

  useEffect(() => {
    callbacksRef.current = {
      onBufferingChange,
      onPlayingChange,
      onAutoplayMuted,
      onError,
    };
  }, [onAutoplayMuted, onBufferingChange, onError, onPlayingChange]);

  useEffect(() => {
    mutedRef.current = muted;
    const video = videoRef.current;
    if (video) {
      video.muted = muted;
    }
  }, [muted]);

  useEffect(() => {
    let disposed = false;
    let player: Mpegts.Player | null = null;
    const video = videoRef.current;
    if (!video) return;

    const destroyPlayer = () => {
      if (!player) return;
      try {
        player.pause();
        player.unload();
        player.detachMediaElement();
        player.destroy();
      } catch {
        // Ignore teardown errors during rapid channel zapping
      }
      player = null;
    };

    const handleWaiting = () => callbacksRef.current.onBufferingChange(true);
    const handlePlaying = () => {
      callbacksRef.current.onBufferingChange(false);
      callbacksRef.current.onPlayingChange(true);
    };
    const handlePause = () => callbacksRef.current.onPlayingChange(false);
    const handleVideoError = () => {
      if (disposed) return;
      destroyPlayer();
      callbacksRef.current.onError();
    };

    video.addEventListener("waiting", handleWaiting);
    video.addEventListener("playing", handlePlaying);
    video.addEventListener("pause", handlePause);
    video.addEventListener("error", handleVideoError);

    const start = async () => {
      try {
        const mpegtsModule = await import("mpegts.js");
        const mpegts = mpegtsModule.default;

        if (disposed || !videoRef.current) return;

        if (!mpegts.isSupported()) {
          callbacksRef.current.onError();
          return;
        }

        // Resolve absolute URL because mpegts.js DedicatedWorker runs in a blob origin
        const absoluteUrl = new URL(src, window.location.origin).href;

        player = mpegts.createPlayer(
          {
            type: "mpegts",
            isLive: true,
            url: absoluteUrl,
            withCredentials: true,
          },
          {
            enableWorker: true,
            isLive: true,
            enableStashBuffer: true,
            stashInitialSize: 256 * 1024,
            liveBufferLatencyChasing: true,
            liveBufferLatencyMaxLatency: 4.5,
            liveBufferLatencyMinRemain: 1.0,
          },
        );

        player.on(mpegts.Events.ERROR, () => {
          if (!disposed) {
            destroyPlayer();
            callbacksRef.current.onError();
          }
        });

        player.attachMediaElement(video);
        player.load();
        video.muted = mutedRef.current;

        const playPromise = video.play();
        if (playPromise) {
          playPromise.catch(() => {
            if (disposed || !videoRef.current) return;
            videoRef.current.muted = true;
            callbacksRef.current.onAutoplayMuted();
            videoRef.current.play().catch(() => {
              if (!disposed) {
                callbacksRef.current.onPlayingChange(false);
              }
            });
          });
        }
      } catch {
        if (!disposed) {
          callbacksRef.current.onError();
        }
      }
    };

    void start();

    return () => {
      disposed = true;
      video.removeEventListener("waiting", handleWaiting);
      video.removeEventListener("playing", handlePlaying);
      video.removeEventListener("pause", handlePause);
      video.removeEventListener("error", handleVideoError);
      destroyPlayer();
    };
  }, [src]);

  return (
    <video
      ref={videoRef}
      title={title}
      playsInline
      autoPlay
      muted={muted}
      className="w-full h-full object-contain bg-[#050507]"
    />
  );
}
