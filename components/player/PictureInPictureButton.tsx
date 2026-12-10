"use client";

import { PIPButton } from "@vidstack/react";
import { defaultLayoutIcons } from "@vidstack/react/player/layouts/default";

const PICTURE_IN_PICTURE_LABEL = "Ver en miniatura (picture-in-picture)";

const { Enter: EnterIcon, Exit: ExitIcon } = defaultLayoutIcons.PIPButton;

// Vidstack's small (mobile) layout ships without a PiP button; this mirrors the
// desktop one. PIPButton hides itself (aria-hidden) where PiP is unsupported.
export default function PictureInPictureButton() {
  return (
    <PIPButton
      className="vds-pip-button vds-button"
      aria-label={PICTURE_IN_PICTURE_LABEL}
      title={PICTURE_IN_PICTURE_LABEL}
    >
      <EnterIcon className="vds-pip-enter-icon vds-icon" />
      <ExitIcon className="vds-pip-exit-icon vds-icon" />
    </PIPButton>
  );
}
