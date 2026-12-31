"use client";

import {
  MediaPlayer,
  MediaProvider,
  Poster,
  Track,
  type HLSProvider,
} from "@vidstack/react";

import { useState, useRef, useEffect } from "react";

import { ArrowLeftRight, Layers, Maximize2, Minimize2 } from "lucide-react";
import {
  DefaultVideoLayout,
  defaultLayoutIcons,
} from "@vidstack/react/player/layouts/default";
import "@vidstack/react/player/styles/default/theme.css";
import "@vidstack/react/player/styles/default/layouts/video.css";
import FocusContextProvider from "@/components/providers/FocusContextProvider";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { type VideoPlayerProps } from "@/components/player/types";
import BufferCushionOverlay from "@/components/player/BufferCushionOverlay";
import PictureInPictureButton from "@/components/player/PictureInPictureButton";
import { useAutoPictureInPicture } from "@/hooks/useAutoPictureInPicture";
import { useBufferCushion } from "@/hooks/useBufferCushion";
import {
  configureHlsInstance,
  createConcurrentFragmentLoader,
  isOkRuProxiedUrl,
  OKRU_ABR_HLS_CONFIG,
} from "@/utils/hls-concurrent-loader";

export default function MobileAndDeskPlayer({
  src,
  ref,
  children,
  title,
  poster,
  thumbnails,
  startTime = 0,
  textTracks = [],
  handleTimeUpdate,
  handlePause,
  onErrorCapture,
  canSwitchToFallback,
  onSwitchToFallback,
  onOpenProviders,
  hasAlternateProviderActive,
}: VideoPlayerProps) {
  const [isFullScreenIOS, setIsFullScreenIOS] = useState(false);
  const initialSeekDoneRef = useRef(startTime <= 0);

  useAutoPictureInPicture(ref);

  const {
    isCushioning,
    cushionMessage,
    handlePlayerWaiting,
    handlePlayerPlaying,
    handlePlayerPlay,
    handlePlayerPause,
  } = useBufferCushion({
    src,
    startTime,
    playerRef: ref,
  });

  useEffect(() => {
    initialSeekDoneRef.current = startTime <= 0;
  }, [src, startTime]);

  const performSeek = (dur?: number) => {
    if (initialSeekDoneRef.current || startTime <= 0) return;
    if (ref && "current" in ref && ref.current) {
      const player = ref.current;
      const duration = dur ?? player.duration ?? 0;
      if (duration > 0 || player.state?.canSeek) {
        player.currentTime = startTime;
      }
    }
  };

  const onTimeUpdateWrapper: typeof handleTimeUpdate = (detail, nativeEvent) => {
    if (startTime > 0 && !initialSeekDoneRef.current) {
      if (detail.currentTime >= Math.max(0, startTime - 3)) {
        initialSeekDoneRef.current = true;
      } else {
        // Discard 0:00 tick during initial buffering before seek takes effect and trigger seek
        performSeek();
        return;
      }
    }
    handleTimeUpdate?.(detail, nativeEvent);
  };

  const canFullscreen =
    typeof document !== "undefined" && !!document.fullscreenEnabled;

  const fallbackButton =
    canSwitchToFallback && onSwitchToFallback ? (
      <button
        type="button"
        onClick={onSwitchToFallback}
        className="vds-button"
        aria-label="Cambiar a fuente alternativa"
        title="Cambiar a fuente alternativa"
      >
        <ArrowLeftRight size={19} />
      </button>
    ) : null;

  const providersButton = onOpenProviders ? (
    <button
      type="button"
      onClick={onOpenProviders}
      className="vds-button relative"
      aria-label="Cambiar fuente de video"
      title="Cambiar fuente de video"
    >
      <Layers size={20} strokeWidth={1.9} />
      {hasAlternateProviderActive && (
        <span className="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-[#e50914]" />
      )}
    </button>
  ) : null;

  const extraControls =
    fallbackButton || providersButton ? (
      <>
        {providersButton}
        {fallbackButton}
      </>
    ) : null;

  return (
    <FocusContextProvider
      condition={true}
      trackChildren={true}
      isFocusBoundary={true}
    >
      <div
        className={`relative md:h-dvh ${
          isCushioning
            ? "[&_.vds-buffering-indicator]:!hidden [&_.vds-buffering-spinner]:!hidden"
            : ""
        }`}
        style={
          {
            "--media-brand": "#e50914",
            "--media-focus-ring": "#e50914",
            "--media-slider-track-bg": "rgba(255,255,255,0.2)",
            "--media-slider-track-fill-bg": "#e50914",
            "--media-tooltip-bg": "rgba(20,20,20,0.95)",
            "--media-tooltip-color": "#fff",
            "--media-controls-bg":
              "linear-gradient(to top, rgba(0,0,0,0.85) 0%, transparent 100%)",
            "--media-menu-bg": "#141414",
            "--media-menu-color": "#fff",
            borderRadius: "4px",
            overflow: "hidden",
            background: "#000",
            width: "100%",
            aspectRatio: "16/9",

            ...(isFullScreenIOS
              ? {
                  position: "fixed",
                  inset: 0,
                  zIndex: 9999,
                  width: "100vw",
                  height: "100dvh",
                  aspectRatio: "unset",
                  borderRadius: 0,
                }
              : {}),
          } as React.CSSProperties
        }
      >
        <MediaPlayer
          key={src}
          load="eager"
          src={{
            src,
            type: src.includes("m3u8") ? "application/x-mpegurl" : "video/mp4",
          }}
          ref={ref}
          viewType="video"
          streamType="on-demand"
          logLevel="warn"
          playsInline
          title={title}
          poster={poster}
          onProviderChange={(provider) => {
            if (provider?.type === "hls") {
              const hls = provider as HLSProvider;
              const fLoader = createConcurrentFragmentLoader();
              const isOkRuStream = isOkRuProxiedUrl(src);

              hls.config = {
                maxBufferLength: 180,
                maxMaxBufferLength: 300,
                maxBufferSize: 200 * 1000 * 1000,
                backBufferLength: 60,
                lowLatencyMode: false,
                abrBandWidthFactor: 0.9,
                abrMaxWithRealBitrate: false,
                capLevelToPlayerSize: false,
                fragLoadingRetryDelay: 1000,
                fragLoadingMaxRetry: 2,
                fragLoadingTimeOut: 35000,
                manifestLoadingTimeOut: 12000,
                manifestLoadingMaxRetry: 1,
                startFragPrefetch: true,
                maxFragLookUpTolerance: 0.25,
                ...(isOkRuStream ? OKRU_ABR_HLS_CONFIG : {}),
                fLoader: fLoader as any,
              };

              configureHlsInstance(hls as any, {
                fastStart: isOkRuStream,
                onDegradedStream: canSwitchToFallback
                  ? () => {
                      void onSwitchToFallback?.();
                    }
                  : undefined,
              });
            }
          }}
          onDurationChange={(dur) => performSeek(dur)}
          onCanPlay={() => performSeek()}
          onLoadedMetadata={() => performSeek()}
          onStarted={() => performSeek()}
          onTimeUpdate={onTimeUpdateWrapper}
          onWaiting={handlePlayerWaiting}
          onPlaying={handlePlayerPlaying}
          onPlay={handlePlayerPlay}
          onPause={(e) => {
            if (handlePlayerPause()) {
              handlePause?.(e);
            }
          }}
          onError={onErrorCapture as any}
          onErrorCapture={onErrorCapture}
          className="w-full h-full"
        >
          <MediaProvider>
            {poster && <Poster className="vds-poster" />}
            {textTracks.map((track) => (
              <Track
                key={track.src}
                kind={track.kind}
                src={track.src}
                label={track.label}
                language={track.language}
                default={track.default}
              />
            ))}
          </MediaProvider>

          <FocusElementProvider>
            <DefaultVideoLayout
              thumbnails={thumbnails}
              icons={defaultLayoutIcons}
              slots={{
                beforeFullscreenButton: extraControls,
                fullscreenButton: !canFullscreen ? (
                  <button
                    onClick={() => setIsFullScreenIOS(!isFullScreenIOS)}
                    className="vds-button"
                    aria-label="Pantalla completa"
                  >
                    {isFullScreenIOS ? (
                      <Minimize2 size={19} />
                    ) : (
                      <Maximize2 size={19} />
                    )}
                  </button>
                ) : undefined,
                smallLayout: {
                  beforeFullscreenButton: (
                    <>
                      {extraControls}
                      <PictureInPictureButton />
                    </>
                  ),
                },
              }}
            />
          </FocusElementProvider>

          {children}
        </MediaPlayer>
        <BufferCushionOverlay
          visible={isCushioning}
          message={cushionMessage}
        />
      </div>
    </FocusContextProvider>
  );
}
