"use client";

import { useState } from "react";
import { Heart } from "lucide-react";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import type { PublicLiveChannel } from "@/lib/live-tv/types";

const FALLBACK_LOGO = "/logo-with-background.png";

interface LiveChannelCardProps {
  channel: PublicLiveChannel;
  isActive: boolean;
  isFavorite: boolean;
  onSelect: (channel: PublicLiveChannel) => void;
  onToggleFavorite?: (channelId: string) => void;
  compact?: boolean;
}

export function LiveChannelCard({
  channel,
  isActive,
  isFavorite,
  onSelect,
  onToggleFavorite,
  compact = false,
}: LiveChannelCardProps) {
  const [logoFailedFor, setLogoFailedFor] = useState<string | null>(null);

  const logoSrc =
    channel.logo && logoFailedFor !== channel.logo ? channel.logo : FALLBACK_LOGO;
  const formattedNumber = String(channel.number).padStart(2, "0");

  return (
    <FocusElementProvider
      strokeSize={0}
      className="group/card rounded-[14px] shrink-0 focus:outline-none"
      styleFocus={{
        transform: "scale(1.05) translateY(-2px)",
        transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      onEnterPress={() => onSelect(channel)}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(channel)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(channel);
          }
        }}
        aria-label={`Ver canal ${formattedNumber} ${channel.name}`}
        className={`flex flex-col gap-2 text-left cursor-pointer select-none outline-none ${
          compact ? "w-[172px] sm:w-[196px]" : "w-full"
        }`}
      >
        {/* 16:9 Apple TV Superellipse Thumbnail */}
        <div
          className={`relative aspect-video w-full rounded-[14px] overflow-hidden bg-gradient-to-br from-[#2a2c36]/90 to-[#14151a]/95 border transition-all duration-200 flex items-center justify-center p-4 ${
            isActive
              ? "border-white/90 ring-2 ring-white/85 shadow-[0_18px_38px_rgba(0,0,0,0.72)]"
              : "border-white/12 group-hover/card:border-white/60 group-hover/card:scale-[1.03] group-[.focus-active]/card:border-white/95 group-[.focus-active]/card:ring-2 group-[.focus-active]/card:ring-white/90 shadow-[0_10px_24px_rgba(0,0,0,0.45)]"
          }`}
        >
          {/* Specular top highlight */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/12 via-transparent to-transparent"
          />

          {/* Channel Number Badge */}
          <span className="absolute top-2 left-2.5 px-2 py-0.5 rounded-full bg-black/45 backdrop-blur-md text-[10px] font-semibold tracking-wide text-white/80 tabular-nums">
            {formattedNumber}
          </span>

          {/* Active Live Signal Dot or Favorite Toggle */}
          <div className="absolute top-2 right-2.5 flex items-center gap-1.5">
            {onToggleFavorite && (
              <button
                type="button"
                aria-label={
                  isFavorite ? "Quitar de favoritos" : "Agregar a favoritos"
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleFavorite(channel.id);
                }}
                className={`p-1 rounded-full bg-black/45 backdrop-blur-md transition-opacity ${
                  isFavorite
                    ? "text-[#ff2d38] opacity-100"
                    : "text-white/75 opacity-80 md:opacity-0 md:group-hover/card:opacity-100 hover:text-white"
                }`}
              >
                <Heart
                  className="w-3 h-3"
                  fill={isFavorite ? "currentColor" : "none"}
                />
              </button>
            )}
            {isActive && (
              <span
                aria-label="En vivo ahora"
                className="w-2 h-2 rounded-full bg-[#ff2d38] shadow-[0_0_10px_rgba(255,45,56,0.95)] animate-pulse"
              />
            )}
          </div>

          {/* Logo Plate */}
          <div className="w-[74%] h-[64%] rounded-lg bg-white/95 px-2.5 py-1.5 flex items-center justify-center shadow-[0_6px_18px_rgba(0,0,0,0.32)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={logoSrc}
              alt={channel.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => {
                if (channel.logo) {
                  setLogoFailedFor(channel.logo);
                }
              }}
              className="max-w-full max-h-full object-contain"
            />
          </div>
        </div>

        {/* Clean Typography Below Card (Apple TV signature) */}
        <div className="px-0.5 min-w-0">
          <div
            className={`text-[13px] font-semibold leading-tight truncate transition-colors ${
              isActive
                ? "text-white"
                : "text-white/90 group-hover/card:text-white group-[.focus-active]/card:text-white"
            }`}
          >
            {channel.name}
          </div>
          <div className="text-[11px] text-white/50 truncate mt-0.5">
            {isActive ? `Viendo ahora · ${channel.group}` : channel.group}
          </div>
        </div>
      </div>
    </FocusElementProvider>
  );
}
