"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Link2 } from "lucide-react";
import { canManageCustomSourcesAction } from "@/app/actions/custom-sources";
import type { MediaType } from "@/types/movie";
import FocusElementProvider from "@/components/providers/FocusElementProvider";

export interface CustomSourcesButtonProps {
  mediaType: MediaType;
  tmdbId: number;
  title?: string;
  year?: string;
  runtimeMinutes?: number;
  initialSeason?: number;
  initialEpisode?: number;
}

export function CustomSourcesButton({
  mediaType,
  tmdbId,
  initialSeason,
  initialEpisode,
}: CustomSourcesButtonProps) {
  const router = useRouter();
  const [allowed, setAllowed] = useState(false);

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

  const params = new URLSearchParams({
    type: mediaType,
    tmdbId: String(tmdbId),
    tab: "editor",
  });
  if (mediaType === "serie" && initialSeason && initialSeason > 0) {
    params.set("season", String(initialSeason));
  }
  if (mediaType === "serie" && initialEpisode && initialEpisode > 0) {
    params.set("episode", String(initialEpisode));
  }
  const href = `/fuentes?${params.toString()}`;

  return (
    <FocusElementProvider
      className="rounded-xl w-full sm:w-auto"
      onEnterPress={() => router.push(href)}
    >
      <Link
        href={href}
        className="cursor-pointer w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 text-white font-semibold text-sm transition active:scale-95"
      >
        <Link2 className="w-4 h-4 text-[#e50914]" />
        <span>Mis fuentes</span>
      </Link>
    </FocusElementProvider>
  );
}
