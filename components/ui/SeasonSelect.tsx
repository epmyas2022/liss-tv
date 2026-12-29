"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, Check, Layers } from "lucide-react";
import {
  FocusContext,
  useFocusable,
} from "@noriginmedia/norigin-spatial-navigation-react";
import FocusContextProvider from "../providers/FocusContextProvider";
import FocusElementProvider from "../providers/FocusElementProvider";
import type { Season } from "@/types/movie";
import { formatSeasonLabel } from "@/utils/episode-format";

interface SeasonSelectProps {
  seasons: Season[];
  activeSeason: string;
  onChange: (season: string) => void;
}

const MAX_INLINE_PILLS = 6;

export default function SeasonSelect({
  seasons,
  activeSeason,
  onChange,
}: SeasonSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const {
    ref: focusContainerRef,
    focusKey: containerFocusKey,
    focusSelf: focusContainer,
    hasFocusedChild,
  } = useFocusable({ trackChildren: true });
  const wasOpenRef = useRef(false);
  const hasFocusedChildRef = useRef(false);

  useEffect(() => {
    hasFocusedChildRef.current = hasFocusedChild;
  }, [hasFocusedChild]);

  useEffect(() => {
    if (wasOpenRef.current && !isOpen && hasFocusedChildRef.current) {
      focusContainer();
    }
    wasOpenRef.current = isOpen;
  }, [isOpen, focusContainer]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setIsOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isOpen]);

  const handleSelect = (season: string) => {
    onChange(season);
    setIsOpen(false);
  };

  if (seasons.length <= MAX_INLINE_PILLS) {
    return (
      <div className="w-full sm:w-auto max-w-full" ref={containerRef}>
        <FocusContext.Provider value={containerFocusKey}>
          <div
            ref={focusContainerRef}
            role="tablist"
            aria-label="Seleccionar temporada"
            className="inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.04] backdrop-blur-md border border-white/[0.09] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] max-w-full overflow-x-auto no-scrollbar"
          >
            {seasons.map((s, idx) => {
              const isSelected = s.season === activeSeason;
              const label = formatSeasonLabel(s.season, idx);
              const epCount = s.episodes?.length ?? 0;

              return (
                <FocusElementProvider
                  key={s.season}
                  className="rounded-full shrink-0"
                  strokeSize={0}
                  onEnterPress={() => handleSelect(s.season)}
                  styleFocus={{
                    outline: "2px solid #e50914",
                    outlineOffset: "2px",
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(s.season)}
                    className={`flex items-center gap-2 px-4 py-2 rounded-full text-sm transition-all duration-200 cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? "bg-white text-[#090a0c] font-bold shadow-[0_6px_20px_rgba(255,255,255,0.18)]"
                        : "text-gray-300 hover:text-white hover:bg-white/[0.07] font-medium"
                    }`}
                  >
                    <span className="font-poppins tracking-tight">{label}</span>
                    {epCount > 0 && (
                      <span
                        className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full leading-none ${
                          isSelected
                            ? "bg-black/10 text-black/70"
                            : "bg-white/[0.06] text-gray-400"
                        }`}
                      >
                        {epCount}
                      </span>
                    )}
                  </button>
                </FocusElementProvider>
              );
            })}
          </div>
        </FocusContext.Provider>
      </div>
    );
  }

  const activeIndex = Math.max(
    0,
    seasons.findIndex((s) => s.season === activeSeason),
  );
  const activeSeasonObj = seasons[activeIndex];
  const activeLabel = formatSeasonLabel(activeSeason, activeIndex);
  const activeEpCount = activeSeasonObj?.episodes?.length ?? 0;
  const useTwoColumns = seasons.length > 10;

  return (
    <div
      className="relative inline-block w-full sm:w-auto"
      ref={containerRef}
    >
      <FocusContext.Provider value={containerFocusKey}>
        <div ref={focusContainerRef}>
          {/* Premium Glass Trigger Pill */}
          <FocusElementProvider
            className="rounded-full w-full sm:w-auto"
            onEnterPress={() => setIsOpen((prev) => !prev)}
            strokeSize={0}
            styleFocus={{
              outline: "2px solid #e50914",
              outlineOffset: "2px",
            }}
          >
            <button
              type="button"
              onClick={() => setIsOpen((prev) => !prev)}
              className={`w-full sm:w-auto flex items-center justify-between gap-3 px-5 py-2.5 rounded-full backdrop-blur-xl border transition-all duration-200 cursor-pointer shadow-[0_8px_28px_rgba(0,0,0,0.45)] ${
                isOpen
                  ? "bg-white/[0.12] border-white/25 text-white"
                  : "bg-white/[0.06] hover:bg-white/[0.1] border-white/[0.12] hover:border-white/20 text-white"
              }`}
              aria-haspopup="listbox"
              aria-expanded={isOpen}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Layers size={16} className="text-[#e50914] shrink-0" />
                <span className="font-poppins text-sm sm:text-base font-semibold tracking-tight truncate">
                  {activeLabel}
                </span>
                {activeEpCount > 0 && (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-white/[0.08] text-gray-300 shrink-0">
                    {activeEpCount} eps
                  </span>
                )}
              </span>
              <ChevronDown
                className={`text-gray-400 transition-transform duration-200 shrink-0 ${
                  isOpen ? "rotate-180 text-white" : ""
                }`}
                size={18}
              />
            </button>
          </FocusElementProvider>

          {/* Floating Glass Popover */}
          {isOpen && (
            <div
              className={`absolute top-full right-0 mt-2.5 z-50 bg-[#101218]/95 backdrop-blur-2xl border border-white/[0.12] rounded-2xl shadow-[0_24px_64px_rgba(0,0,0,0.92)] p-2.5 animate-in fade-in zoom-in-95 duration-150 ${
                useTwoColumns
                  ? "w-full sm:w-[380px]"
                  : "w-full sm:w-[260px]"
              }`}
            >
              <div className="flex items-center justify-between px-2.5 pb-2 mb-1.5 border-b border-white/[0.08]">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">
                  Temporadas
                </span>
                <span className="text-[11px] font-medium text-gray-500">
                  {seasons.length} en total
                </span>
              </div>

              <FocusContextProvider
                condition={isOpen}
                trackChildren
                isFocusBoundary
              >
                <div
                  role="listbox"
                  className={`max-h-72 overflow-y-auto custom-scrollbar pr-0.5 ${
                    useTwoColumns
                      ? "grid grid-cols-2 gap-1.5"
                      : "flex flex-col gap-1"
                  }`}
                >
                  {seasons.map((s, idx) => {
                    const isSelected = s.season === activeSeason;
                    const label = formatSeasonLabel(s.season, idx);
                    const epCount = s.episodes?.length ?? 0;

                    return (
                      <FocusElementProvider
                        key={s.season}
                        className="rounded-xl"
                        strokeSize={0}
                        onEnterPress={() => handleSelect(s.season)}
                        styleFocus={{
                          outline: isSelected
                            ? "2px solid #ffffff"
                            : "2px solid #e50914",
                          outlineOffset: "-2px",
                          background: isSelected
                            ? undefined
                            : "rgba(255, 255, 255, 0.08)",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelect(s.season)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm transition-all text-left cursor-pointer ${
                            isSelected
                              ? "bg-white text-[#090a0c] font-bold shadow-[0_4px_16px_rgba(255,255,255,0.16)]"
                              : "text-gray-300 hover:bg-white/[0.07] hover:text-white font-medium"
                          }`}
                          role="option"
                          aria-selected={isSelected}
                        >
                          <span className="truncate">{label}</span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {epCount > 0 && (
                              <span
                                className={`text-[11px] font-semibold ${
                                  isSelected ? "text-black/60" : "text-gray-500"
                                }`}
                              >
                                {epCount}
                              </span>
                            )}
                            {isSelected && (
                              <Check size={14} strokeWidth={2.75} />
                            )}
                          </span>
                        </button>
                      </FocusElementProvider>
                    );
                  })}
                </div>
              </FocusContextProvider>
            </div>
          )}
        </div>
      </FocusContext.Provider>
    </div>
  );
}
