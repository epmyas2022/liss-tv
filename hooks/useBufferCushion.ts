"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MediaPlayerInstance } from "@vidstack/react";
import {
  computeBufferedAheadSeconds,
  createBufferCushionController,
  isBufferCushionSatisfied,
  REBUFFER_CUSHION_MAX_WAIT_MS,
  REBUFFER_CUSHION_MIN_SECONDS,
  resolveCushionAnchorTime,
  STARTUP_CUSHION_MAX_WAIT_MS,
  STARTUP_CUSHION_MIN_SECONDS,
  type BufferedTimeRangesLike,
} from "@/utils/buffer-cushion-policy";

const STARTUP_MESSAGE = "Preparando reproducción fluida...";
const REBUFFER_MESSAGE = "Cargando buffer...";
const CUSHION_POLL_MS = 200;
const HYSTERESIS_SAMPLE_MS = 500;

interface UseBufferCushionParams {
  src: string;
  startTime: number;
  playerRef: React.RefObject<MediaPlayerInstance | null>;
  onResumePlayback?: () => void;
}

export interface UseBufferCushionResult {
  isCushioning: boolean;
  cushionMessage: string | null;
  handlePlayerWaiting: () => void;
  handlePlayerPlaying: () => void;
  handlePlayerPlay: () => void;
  handlePlayerPause: () => boolean;
}

function readBufferedRanges(
  player: MediaPlayerInstance | null,
): BufferedTimeRangesLike | null {
  if (!player) return null;
  return player.state?.buffered ?? null;
}

export function useBufferCushion({
  src,
  startTime,
  playerRef,
  onResumePlayback,
}: UseBufferCushionParams): UseBufferCushionResult {
  const [cushionState, setCushionState] = useState<{
    srcKey: string;
    active: boolean;
    message: string | null;
  }>({
    srcKey: src,
    active: Boolean(src),
    message: src ? STARTUP_MESSAGE : null,
  });

  const isCurrentSrc = cushionState.srcKey === src;
  const effectiveActive = isCurrentSrc ? cushionState.active : Boolean(src);
  const effectiveMessage = isCurrentSrc
    ? cushionState.message
    : src
      ? STARTUP_MESSAGE
      : null;

  const policyRef = useRef(createBufferCushionController());
  const isCushioningRef = useRef(Boolean(src));
  const userPausedRef = useRef(false);
  const isWaitingRef = useRef(false);
  const programmaticPauseRef = useRef(false);
  const cushionPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hysteresisTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onResumeRef = useRef(onResumePlayback);

  useEffect(() => {
    onResumeRef.current = onResumePlayback;
  }, [onResumePlayback]);

  const clearTimers = useCallback(() => {
    if (cushionPollRef.current !== null) {
      clearInterval(cushionPollRef.current);
      cushionPollRef.current = null;
    }
    if (hysteresisTimerRef.current !== null) {
      clearInterval(hysteresisTimerRef.current);
      hysteresisTimerRef.current = null;
    }
  }, []);

  const resumePlayback = useCallback(() => {
    if (userPausedRef.current) return;
    if (onResumeRef.current) {
      onResumeRef.current();
      return;
    }
    const player = playerRef.current;
    if (!player) return;
    void player.play().catch(() => {
      // Autoplay may require a user gesture when navigating directly to /player.
    });
  }, [playerRef]);

  const finishCushion = useCallback(
    (
      srcKey: string,
      kind: "startup" | "rebuffer",
      shouldResume: boolean,
    ) => {
      if (cushionPollRef.current !== null) {
        clearInterval(cushionPollRef.current);
        cushionPollRef.current = null;
      }
      if (kind === "rebuffer") {
        policyRef.current.markRebufferCompleted(Date.now());
      }
      isCushioningRef.current = false;
      programmaticPauseRef.current = false;
      setCushionState({ srcKey, active: false, message: null });
      if (shouldResume) {
        resumePlayback();
      }
    },
    [resumePlayback],
  );

  const startRebufferCushion = useCallback(() => {
    if (isCushioningRef.current || userPausedRef.current) return;
    const player = playerRef.current;
    if (!player) return;

    if (hysteresisTimerRef.current !== null) {
      clearInterval(hysteresisTimerRef.current);
      hysteresisTimerRef.current = null;
    }

    isCushioningRef.current = true;
    programmaticPauseRef.current = true;
    setCushionState({ srcKey: src, active: true, message: REBUFFER_MESSAGE });
    void player.pause().catch(() => {
      // Ignore transient pause rejections while media element resets.
    });

    const deadlineMs = Date.now() + REBUFFER_CUSHION_MAX_WAIT_MS;

    cushionPollRef.current = setInterval(() => {
      const currentPlayer = playerRef.current;
      if (!currentPlayer || userPausedRef.current) {
        finishCushion(src, "rebuffer", false);
        return;
      }

      const currentTime = currentPlayer.currentTime ?? 0;
      const duration = currentPlayer.duration ?? 0;
      const bufferedAhead = computeBufferedAheadSeconds(
        readBufferedRanges(currentPlayer),
        currentTime,
      );

      if (
        Date.now() >= deadlineMs ||
        isBufferCushionSatisfied({
          bufferedAheadSeconds: bufferedAhead,
          currentTime,
          duration,
          targetSeconds: REBUFFER_CUSHION_MIN_SECONDS,
        })
      ) {
        finishCushion(src, "rebuffer", true);
      }
    }, CUSHION_POLL_MS);
  }, [finishCushion, playerRef, src]);

  useEffect(() => {
    clearTimers();
    policyRef.current.reset();
    userPausedRef.current = false;
    isWaitingRef.current = false;
    programmaticPauseRef.current = false;

    if (!src) {
      isCushioningRef.current = false;
      return;
    }

    isCushioningRef.current = true;
    const deadlineMs = Date.now() + STARTUP_CUSHION_MAX_WAIT_MS;

    cushionPollRef.current = setInterval(() => {
      const currentPlayer = playerRef.current;
      if (Date.now() >= deadlineMs) {
        finishCushion(src, "startup", true);
        return;
      }
      if (!currentPlayer) return;

      const duration = currentPlayer.duration ?? 0;
      if (!Number.isFinite(duration) || duration <= 0) return;

      const currentTime = currentPlayer.currentTime ?? 0;
      const anchorTime = resolveCushionAnchorTime(currentTime, startTime);
      const bufferedAhead = computeBufferedAheadSeconds(
        readBufferedRanges(currentPlayer),
        anchorTime,
      );

      if (
        isBufferCushionSatisfied({
          bufferedAheadSeconds: bufferedAhead,
          currentTime: anchorTime,
          duration,
          targetSeconds: STARTUP_CUSHION_MIN_SECONDS,
        })
      ) {
        finishCushion(src, "startup", true);
      }
    }, CUSHION_POLL_MS);

    return () => {
      clearTimers();
    };
  }, [src, startTime, playerRef, clearTimers, finishCushion]);

  const evaluateRebuffer = useCallback(() => {
    const player = playerRef.current;
    if (!player || isCushioningRef.current || userPausedRef.current) {
      if (hysteresisTimerRef.current !== null) {
        clearInterval(hysteresisTimerRef.current);
        hysteresisTimerRef.current = null;
      }
      return;
    }

    const currentTime = player.currentTime ?? 0;
    const bufferedAhead = computeBufferedAheadSeconds(
      readBufferedRanges(player),
      currentTime,
    );

    const shouldTrigger = policyRef.current.evaluateTick({
      isBuffering: isWaitingRef.current,
      userPaused: userPausedRef.current,
      isCushioning: isCushioningRef.current,
      bufferedAheadSeconds: bufferedAhead,
      nowMs: Date.now(),
    });

    if (shouldTrigger) {
      startRebufferCushion();
      return;
    }

    if (!isWaitingRef.current && hysteresisTimerRef.current !== null) {
      clearInterval(hysteresisTimerRef.current);
      hysteresisTimerRef.current = null;
    }
  }, [playerRef, startRebufferCushion]);

  const handlePlayerWaiting = useCallback(() => {
    if (isCushioningRef.current || userPausedRef.current) return;
    isWaitingRef.current = true;
    evaluateRebuffer();
    if (hysteresisTimerRef.current === null) {
      hysteresisTimerRef.current = setInterval(
        evaluateRebuffer,
        HYSTERESIS_SAMPLE_MS,
      );
    }
  }, [evaluateRebuffer]);

  const handlePlayerPlaying = useCallback(() => {
    isWaitingRef.current = false;
    userPausedRef.current = false;
    programmaticPauseRef.current = false;
    if (hysteresisTimerRef.current !== null) {
      clearInterval(hysteresisTimerRef.current);
      hysteresisTimerRef.current = null;
    }
    policyRef.current.evaluateTick({
      isBuffering: false,
      userPaused: false,
      isCushioning: isCushioningRef.current,
      bufferedAheadSeconds: STARTUP_CUSHION_MIN_SECONDS,
      nowMs: Date.now(),
    });
  }, []);

  const handlePlayerPlay = useCallback(() => {
    userPausedRef.current = false;
    if (isCushioningRef.current) {
      // User manually pressed Play while cushioning: release immediately.
      finishCushion(src, "startup", false);
    }
  }, [finishCushion, src]);

  const handlePlayerPause = useCallback((): boolean => {
    if (programmaticPauseRef.current) {
      programmaticPauseRef.current = false;
      return false;
    }
    userPausedRef.current = true;
    isWaitingRef.current = false;
    if (hysteresisTimerRef.current !== null) {
      clearInterval(hysteresisTimerRef.current);
      hysteresisTimerRef.current = null;
    }
    return true;
  }, []);

  return {
    isCushioning: effectiveActive,
    cushionMessage: effectiveMessage,
    handlePlayerWaiting,
    handlePlayerPlaying,
    handlePlayerPlay,
    handlePlayerPause,
  };
}
