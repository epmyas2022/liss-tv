"use client";

import { useEffect, useState } from "react";
import { Link2 } from "lucide-react";
import { canManageCustomSourcesAction } from "@/app/actions/custom-sources";
import type { MediaType } from "@/types/movie";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { CustomSourcesModal } from "./CustomSourcesModal";

export interface CustomSourcesButtonProps {
  mediaType: MediaType;
  tmdbId: number;
  title: string;
  year?: string;
  runtimeMinutes?: number;
  initialSeason?: number;
  initialEpisode?: number;
  onChanged?: () => void;
}

export function CustomSourcesButton({
  mediaType,
  tmdbId,
  title,
  year,
  runtimeMinutes,
  initialSeason,
  initialEpisode,
  onChanged,
}: CustomSourcesButtonProps) {
  const [allowed, setAllowed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void canManageCustomSourcesAction()
      .then((res) => {
        if (!cancelled && res.allowed) {
          setAllowed(true);
        }
      })
      .catch(() => {
        // Ignore auth check failures silently
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!allowed || tmdbId <= 0) {
    return null;
  }

  return (
    <>
      <FocusElementProvider
        className="rounded-xl w-full sm:w-auto"
        onEnterPress={() => setOpen(true)}
      >
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="cursor-pointer w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 text-white font-semibold text-sm transition active:scale-95"
        >
          <Link2 className="w-4 h-4 text-[#e50914]" />
          <span>Mis fuentes</span>
        </button>
      </FocusElementProvider>

      <CustomSourcesModal
        open={open}
        onClose={() => setOpen(false)}
        mediaType={mediaType}
        tmdbId={tmdbId}
        title={title}
        year={year}
        runtimeMinutes={runtimeMinutes}
        initialSeason={initialSeason}
        initialEpisode={initialEpisode}
        onChanged={onChanged}
      />
    </>
  );
}
