// Chromium opens the PiP window automatically (tab switch / app minimized) only for
// pages that register this Media Session action. It is not part of lib.dom yet.
export const ENTER_PICTURE_IN_PICTURE_ACTION =
  "enterpictureinpicture" as MediaSessionAction;

export type ActionHandlerTarget = Pick<MediaSession, "setActionHandler">;

const noop = () => {};

function trySetActionHandler(
  mediaSession: ActionHandlerTarget,
  handler: MediaSessionActionHandler | null,
): boolean {
  try {
    mediaSession.setActionHandler(ENTER_PICTURE_IN_PICTURE_ACTION, handler);
    return true;
  } catch (error) {
    // Browsers without automatic PiP reject unknown actions with a TypeError.
    if (error instanceof TypeError) return false;
    throw error;
  }
}

export function registerAutoPictureInPicture(
  mediaSession: ActionHandlerTarget,
  onEnterPictureInPicture: () => void,
): () => void {
  const isRegistered = trySetActionHandler(mediaSession, onEnterPictureInPicture);
  if (!isRegistered) return noop;

  return () => {
    trySetActionHandler(mediaSession, null);
  };
}
