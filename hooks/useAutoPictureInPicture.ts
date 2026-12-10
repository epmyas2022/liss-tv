import { useEffect, type RefObject } from "react";
import { type MediaPlayerInstance } from "@vidstack/react";
import { registerAutoPictureInPicture } from "@/utils/auto-picture-in-picture";

export function useAutoPictureInPicture(
  playerRef: RefObject<MediaPlayerInstance | null>,
) {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }

    return registerAutoPictureInPicture(navigator.mediaSession, () => {
      const player = playerRef.current;
      if (!player?.state.canPictureInPicture) return;

      player.enterPictureInPicture().catch((error: unknown) => {
        console.warn("No se pudo abrir picture-in-picture automático", error);
      });
    });
  }, [playerRef]);
}
