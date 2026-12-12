import {
  MediaTimeUpdateEvent,
  MediaTimeUpdateEventDetail,
  type MediaPlayerInstance,
} from "@vidstack/react";
import { ReactEventHandler } from "react";

export interface TextTrack {
  src: string;
  label: string;
  language: string;
  kind: "subtitles" | "captions" | "chapters" | "metadata";
  default?: boolean;
}

export interface VideoPlayerProps {
  ref: React.RefObject<MediaPlayerInstance | null>;
  src: string;
  children?: React.ReactNode;
  handleTimeUpdate?: (
    detail: MediaTimeUpdateEventDetail,
    nativeEvent: MediaTimeUpdateEvent,
  ) => void;
  handlePause?: (nativeEvent: Event) => void;
  title: string;
  startTime: number;
  poster?: string;
  thumbnails?: string;
  textTracks?: TextTrack[];
  fallback?: () => Promise<string | null>;
  fallbackUrl?: string | null;
  canSwitchToFallback?: boolean;
  onSwitchToFallback?: () => void;
  onOpenProviders?: () => void;
  hasAlternateProviderActive?: boolean;
  onFatalError?: (message: string) => void;
  onErrorCapture?: ReactEventHandler<HTMLElement> | undefined;
}
