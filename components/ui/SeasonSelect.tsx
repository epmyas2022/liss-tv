"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, Check, X } from "lucide-react";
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

  useEffect(() => {
    if (!isOpen) return;
    const isMobileViewport = window.matchMedia("(max-width: 639px)").matches;
    if (!isMobileViewport) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen]);

  const handleSelect = (season: string) => {
    onChange(season);
    setIsOpen(false);
  };

  const activeIndex = Math.max(
    0,
    seasons.findIndex((s) => s.season === activeSeason),
  );
  const activeSeasonObj = seasons[activeIndex];
  const activeLabel = formatSeasonLabel(activeSeason, activeIndex);
  const activeEpCount = activeSeasonObj?.episodes?.length ?? 0;

  return (
    <div
      className="relative w-full sm:w-auto shrink-0"
      ref={containerRef}
    >
      <FocusContext.Provider value={containerFocusKey}>
        <div ref={focusContainerRef}>
          {/* Sleek Glass Trigger */}
          <FocusElementProvider
            className="rounded-xl w-full sm:w-auto"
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
              className={`w-full sm:w-auto sm:min-w-[220px] sm:max-w-[280px] h-11 flex items-center justify-between gap-3 px-4 rounded-xl backdrop-blur-md border transition-all duration-200 cursor-pointer ${
                isOpen
                  ? "bg-white/[0.1] border-white/25 text-white shadow-[0_8px_24px_rgba(0,0,0,0.5)]"
                  : "bg-white/[0.05] hover:bg-white/[0.09] border-white/[0.1] hover:border-white/20 text-white"
              }`}
              aria-haspopup="listbox"
              aria-expanded={isOpen}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[#e50914] shrink-0" />
                <span className="font-poppins text-sm font-semibold tracking-tight truncate">
                  {activeLabel}
                </span>
                {activeEpCount > 0 && (
                  <span className="text-xs font-medium text-gray-400 shrink-0">
                    · {activeEpCount} {activeEpCount === 1 ? "ep" : "eps"}
                  </span>
                )}
              </span>
              <ChevronDown
                className={`text-gray-400 transition-transform duration-200 shrink-0 ${
                  isOpen ? "rotate-180 text-white" : ""
                }`}
                size={17}
              />
            </button>
          </FocusElementProvider>

          {isOpen && (
            <>
              {/* Mobile Backdrop */}
              <div
                className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm sm:hidden"
                onClick={() => setIsOpen(false)}
                aria-hidden="true"
              />

              {/* Mobile Bottom Sheet / Desktop Floating Popover */}
              <div
                className="fixed inset-x-0 bottom-0 z-50 rounded-t-3xl bg-[#111319] border-t border-white/[0.12] px-4 pt-3 pb-6 max-h-[70vh] flex flex-col shadow-[0_-20px_60px_rgba(0,0,0,0.92)] sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:right-0 sm:mt-2 sm:w-[272px] sm:max-w-[calc(100vw-2rem)] sm:rounded-2xl sm:border sm:border-white/[0.12] sm:bg-[#111319]/95 sm:backdrop-blur-2xl sm:p-2 sm:max-h-80 sm:shadow-[0_24px_64px_rgba(0,0,0,0.92)]"
              >
                {/* Mobile Drag Handle */}
                <div className="w-10 h-1 rounded-full bg-white/20 mx-auto mb-3 sm:hidden" />

                {/* Header */}
                <div className="flex items-center justify-between px-2 pb-2.5 mb-1.5 border-b border-white/[0.08] shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="font-poppins text-sm sm:text-xs font-semibold sm:uppercase sm:tracking-wider text-white sm:text-gray-400">
                      Temporadas
                    </span>
                    <span className="text-xs sm:text-[11px] text-gray-500">
                      ({seasons.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    aria-label="Cerrar selector de temporadas"
                    className="sm:hidden p-1.5 rounded-full bg-white/[0.07] text-gray-300 hover:text-white cursor-pointer"
                  >
                    <X size={16} />
                  </button>
                </div>

                {/* Season Options */}
                <FocusContextProvider
                  condition={isOpen}
                  trackChildren
                  isFocusBoundary
                >
                  <div
                    role="listbox"
                    className="flex flex-col gap-1 overflow-y-auto custom-scrollbar pr-0.5"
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
                            outline: "2px solid #e50914",
                            outlineOffset: "-2px",
                            background: "rgba(255, 255, 255, 0.08)",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelect(s.season)}
                            className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 sm:py-2.5 rounded-xl text-sm transition-colors text-left cursor-pointer ${
                              isSelected
                                ? "bg-white/[0.1] text-white font-semibold border border-white/[0.1]"
                                : "text-gray-300 hover:bg-white/[0.06] hover:text-white font-medium border border-transparent"
                            }`}
                            role="option"
                            aria-selected={isSelected}
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-1 h-4 rounded-full shrink-0 transition-opacity ${
                                  isSelected
                                    ? "bg-[#e50914] opacity-100"
                                    : "bg-transparent opacity-0"
                                }`}
                              />
                              <span className="truncate">{label}</span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              {epCount > 0 && (
                                <span
                                  className={`text-xs ${
                                    isSelected ? "text-gray-300" : "text-gray-500"
                                  }`}
                                >
                                  {epCount} {epCount === 1 ? "ep" : "eps"}
                                </span>
                              )}
                              {isSelected && (
                                <Check
                                  size={15}
                                  strokeWidth={2.5}
                                  className="text-[#e50914]"
                                />
                              )}
                            </span>
                          </button>
                        </FocusElementProvider>
                      );
                    })}
                  </div>
                </FocusContextProvider>
              </div>
            </>
          )}
        </div>
      </FocusContext.Provider>
    </div>
  );
}
