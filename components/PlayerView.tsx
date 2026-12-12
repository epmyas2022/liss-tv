"use client";

import { useRouter, usePathname } from "next/navigation";
import { ArrowLeft, Server } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  findAlternateProvidersAction,
  getDetails,
  getMovieUrl,
  resolveAlternateStreamAction,
} from "@/app/actions/movie";
import type { AlternateProviderMatch } from "@/services/cross-provider.service";
import { type MediaPlayerInstance } from "@vidstack/react";
import NextEpisode from "./ui/NextEpisode";
import { AlternateProvidersPanel } from "./ui/AlternateProvidersPanel";
import { useMovie } from "@/hooks/useMovie";
import { useMovieStore } from "@/store/useMovieStore";
import { Spinner } from "./ui/Spinner";
import FocusElementProvider from "./providers/FocusElementProvider";
import FocusContextProvider from "./providers/FocusContextProvider";
import { MoviePreview, Url } from "@/types/movie";
import { inferProviderFromLink } from "@/utils/navigation";

function extractPlaybackCoords(preview: MoviePreview | null): {
  season?: number;
  episode?: number;
} {
  if (!preview) return {};
  const ctxSeason = preview.context?.season;
  const ctxEpisode = preview.context?.episode;
  const parseNum = (val: unknown): number | undefined => {
    if (typeof val === "number" && Number.isInteger(val) && val > 0) return val;
    if (typeof val === "string" && /^\d+$/.test(val.trim())) {
      const n = Number.parseInt(val.trim(), 10);
      return n > 0 ? n : undefined;
    }
    return undefined;
  };
  const hashMatch = preview.link?.match(/#s(\d+)-e(\d+)/i);
  const season = parseNum(ctxSeason) ?? parseNum(hashMatch?.[1]);
  const episode = parseNum(ctxEpisode) ?? parseNum(hashMatch?.[2]);
  return { season, episode };
}

const VideoPlayer = dynamic(() => import("@/components/VideoPlayer"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center h-full text-white">
      <p className="text-lg font-semibold">Cargando reproductor...</p>
    </div>
  ),
});

export function PlayerView() {
  const router = useRouter();
  const pathname = usePathname();
  const {
    syncCurrentToPocketBase,
    syncToLocal,
    syncInitEventListener,
    handleNextEpisodeClick,
    store,
  } = useMovie();

  const [movieUrl, setMovieUrl] = useState<Url | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [alternatives, setAlternatives] = useState<AlternateProviderMatch[]>([]);
  const [loadingAlternatives, setLoadingAlternatives] = useState(false);
  const [hasSearchedAlternatives, setHasSearchedAlternatives] = useState(false);
  const [alternativesError, setAlternativesError] = useState<string | null>(null);
  const [isProvidersPanelOpen, setIsProvidersPanelOpen] = useState(false);
  const [resolvingProvider, setResolvingProvider] = useState<string | null>(null);
  const [activeStreamProvider, setActiveStreamProvider] = useState<string | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [overrideStartTime, setOverrideStartTime] = useState<number | null>(null);
  const { moviePreview } = store;
  const lastSavedTimeRef = useRef<number>(moviePreview?.startTime || 0);

  useEffect(() => {
    if (moviePreview?.startTime) {
      lastSavedTimeRef.current = moviePreview.startTime;
    }
  }, [moviePreview?.startTime]);

  const THRESHOLD_PROGRESS_SECONDS = 180; //SEGUNDOS ANTES DE TERMINAR EL VIDEO

  const player = useRef<MediaPlayerInstance | null>(null);

  const saveWatchProgress = (currentTime: number, duration: number) => {
    if (moviePreview?.startTime && moviePreview.startTime > 20 && currentTime < 5) {
      return;
    }
    return syncToLocal({
      currentTime,
      duration,
      threshold: THRESHOLD_PROGRESS_SECONDS,
      lastSavedTimeRef,
    });
  };

  const fallback = async () => {
    if (!moviePreview || !movieUrl || !movieUrl.fallbackUrl) return null;

    return Promise.resolve(movieUrl.fallbackUrl);
  };

  useEffect(() => {
    setAlternatives([]);
    setHasSearchedAlternatives(false);
    setAlternativesError(null);
    setIsProvidersPanelOpen(false);
    setResolvingProvider(null);
    setActiveStreamProvider(null);
    setItemErrors({});
    setOverrideStartTime(null);
  }, [moviePreview?.link]);

  const loadAlternatives = useCallback(
    async (force = false) => {
      if (!moviePreview?.title) return;
      if (!force && (loadingAlternatives || hasSearchedAlternatives)) return;

      setLoadingAlternatives(true);
      setAlternativesError(null);

      try {
        const { season, episode } = extractPlaybackCoords(moviePreview);
        const currentProvider =
          moviePreview.provider ||
          (moviePreview.context?.provider as string | undefined) ||
          inferProviderFromLink(moviePreview.link, moviePreview.context);

        const inferredType =
          season !== undefined || episode !== undefined || moviePreview.link.includes("/serie/")
            ? "serie"
            : "movie";

        const result = await findAlternateProvidersAction({
          title: moviePreview.title,
          type: inferredType,
          excludeProvider: currentProvider,
          season,
          episode,
        });

        if ("error" in result) {
          setAlternativesError(result.error);
          setAlternatives([]);
        } else {
          setAlternatives(result.alternatives);
        }
      } catch {
        setAlternativesError("No se pudieron consultar otros proveedores.");
        setAlternatives([]);
      } finally {
        setHasSearchedAlternatives(true);
        setLoadingAlternatives(false);
      }
    },
    [moviePreview, loadingAlternatives, hasSearchedAlternatives],
  );

  const handleSelectAlternateProvider = useCallback(
    async (match: AlternateProviderMatch) => {
      if (!moviePreview) return;

      const currentTime = player.current?.currentTime;
      setResolvingProvider(match.provider);
      setItemErrors((prev) => {
        const next = { ...prev };
        delete next[match.provider];
        return next;
      });

      try {
        const { season, episode } = extractPlaybackCoords(moviePreview);
        const result = await resolveAlternateStreamAction({
          provider: match.provider,
          link: match.link,
          season,
          episode,
          detailContext: match.context ?? undefined,
        });

        if ("error" in result) {
          setItemErrors((prev) => ({
            ...prev,
            [match.provider]: result.error,
          }));
          return;
        }

        const resolvedPrimary = result.url || result.fallbackUrl;
        if (!resolvedPrimary) {
          setItemErrors((prev) => ({
            ...prev,
            [match.provider]: "No devolvió ninguna URL reproducible.",
          }));
          return;
        }

        if (typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime > 0) {
          setOverrideStartTime(currentTime);
        }
        setMovieUrl(result);
        setActiveStreamProvider(match.provider);
        setErrorMessage(null);
        setIsProvidersPanelOpen(false);
      } catch {
        setItemErrors((prev) => ({
          ...prev,
          [match.provider]: "Error al resolver el video en este proveedor.",
        }));
      } finally {
        setResolvingProvider(null);
      }
    },
    [moviePreview],
  );

  const handleToggleProvidersPanel = useCallback(() => {
    setIsProvidersPanelOpen((prev) => {
      const next = !prev;
      if (next) {
        void loadAlternatives(false);
      }
      return next;
    });
  }, [loadAlternatives]);

  useEffect(() => {
    if (!isProvidersPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsProvidersPanelOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isProvidersPanelOpen]);

  useEffect(() => {
    const hasMissingStream = !loading && (!movieUrl || !(movieUrl.url || movieUrl.fallbackUrl));
    if ((errorMessage || hasMissingStream) && moviePreview?.title && !hasSearchedAlternatives) {
      void loadAlternatives(false);
    }
  }, [errorMessage, loading, movieUrl, moviePreview, hasSearchedAlternatives, loadAlternatives]);

  useEffect(() => {
    return syncInitEventListener();
  }, [syncInitEventListener]);

  useEffect(() => {
    let isCancelled = false;

    const fetchMovieUrl = async () => {
      let preview = moviePreview;

      // Recover moviePreview if null (e.g. browser refresh on /player route)
      if (!preview && pathname) {
        const cleanLink = pathname.replace(/\/player\/?$/, "");
        if (cleanLink && cleanLink !== "/") {
          try {
            const details = await getDetails(cleanLink);
            if (details && !isCancelled) {
              let targetLink = cleanLink;
              let epContext = details.context;

              if (typeof window !== "undefined") {
                const searchParams = new URLSearchParams(window.location.search);
                const sParam = searchParams.get("season");
                const eParam = searchParams.get("episode");
                const hash = window.location.hash;
                const hashMatch = hash.match(/#s(\d+)-e(\d+)/i);
                const season = sParam || hashMatch?.[1];
                const episode = eParam || hashMatch?.[2];

                if (season && episode) {
                  targetLink = `${cleanLink}#s${season}-e${episode}`;
                  epContext = {
                    ...epContext,
                    season: parseInt(season, 10),
                    episode: parseInt(episode, 10),
                  };
                }
              }

              const existingItem = store.continueWatching.find(
                (m) => m.link === targetLink || m.link === cleanLink,
              );
              const recoveredStartTime = existingItem?.currentTime || 0;

              const recoveredPreview: MoviePreview = {
                title: details.title || "",
                link: targetLink,
                image: details.image || "",
                backgroundImage: details.backgroundImage,
                provider: details.provider,
                context: epContext,
                startTime: recoveredStartTime,
              };
              preview = recoveredPreview;
              store.setMovieData(recoveredPreview);
            }
          } catch {
            // Ignored detail recovery failure
          }
        }
      }

      if (!preview) {
        if (!isCancelled) setLoading(false);
        return;
      }

      try {
        setErrorMessage(null);
        const explicitProvider =
          preview.provider ||
          (preview.context?.provider as string | undefined) ||
          inferProviderFromLink(preview.link, preview.context);

        const content = await getMovieUrl(preview.link, {
          detailContext: {
            ...preview.context,
            provider: explicitProvider,
          },
          params: {
            ...preview.context,
            provider: explicitProvider,
          },
        });

        if (!isCancelled) {
          if (content && typeof content === "object" && "error" in content && content.error) {
            console.error("[PlayerView] Error retornado por getMovieUrl:", content.error);
            setErrorMessage(content.error);
            return;
          }
          setMovieUrl(content as Url);
        }
      } catch (error) {
        if (!isCancelled) {
          console.error("[PlayerView] Error al cargar la URL del video:", error);
          setErrorMessage("No se pudo cargar el video.");
        }
      } finally {
        if (!isCancelled) {
          setLoading(false);
        }
      }
    };

    fetchMovieUrl();
    return () => {
      isCancelled = true;
    };
  }, [moviePreview, pathname]);

  if (loading)
    return (
      <div className="flex items-center justify-center h-screen text-white bg-black">
        <Spinner size="lg"></Spinner>
      </div>
    );

  if (errorMessage)
    return (
      <div className="flex flex-col items-center justify-center min-h-screen text-white bg-black gap-4 px-4 py-8 text-center">
        <FocusContextProvider condition={true}>
          <p className="text-lg font-semibold text-red-400 max-w-md">
            {errorMessage}
          </p>
          {moviePreview?.title && (
            <AlternateProvidersPanel
              mode="inline"
              alternatives={alternatives}
              loading={loadingAlternatives}
              searchError={alternativesError}
              resolvingProvider={resolvingProvider}
              activeProvider={activeStreamProvider}
              itemErrors={itemErrors}
              onSelect={handleSelectAlternateProvider}
              onRetrySearch={() => void loadAlternatives(true)}
            />
          )}
          <FocusElementProvider
            className="rounded-lg"
            onEnterPress={() => router.back()}
          >
            <button
              onClick={() => router.back()}
              className="px-6 py-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium transition cursor-pointer"
            >
              Volver
            </button>
          </FocusElementProvider>
        </FocusContextProvider>
      </div>
    );

  if (!moviePreview)
    return (
      <div className="flex flex-col items-center justify-center h-screen text-white bg-black gap-4 px-4 text-center">
        <p className="text-lg font-semibold">
          No hay contenido seleccionado para reproducir.
        </p>
        <button
          onClick={() => router.back()}
          className="px-5 py-2.5 rounded-xl bg-[#e50914] text-white font-bold hover:bg-[#b80710] transition-colors cursor-pointer"
        >
          Volver
        </button>
      </div>
    );

  const primaryUrl = movieUrl?.url || movieUrl?.fallbackUrl;

  if (!movieUrl || !primaryUrl)
    return (
      <div className="flex flex-col items-center justify-center min-h-screen text-white bg-black gap-4 px-4 py-8 text-center">
        <FocusContextProvider condition={true}>
          <p className="text-lg font-semibold">
            No se pudo cargar el video.
          </p>
          {moviePreview?.title && (
            <AlternateProvidersPanel
              mode="inline"
              alternatives={alternatives}
              loading={loadingAlternatives}
              searchError={alternativesError}
              resolvingProvider={resolvingProvider}
              activeProvider={activeStreamProvider}
              itemErrors={itemErrors}
              onSelect={handleSelectAlternateProvider}
              onRetrySearch={() => void loadAlternatives(true)}
            />
          )}
          <FocusElementProvider
            className="rounded-xl"
            onEnterPress={() => router.back()}
          >
            <button
              onClick={() => router.back()}
              className="px-5 py-2.5 rounded-xl bg-[#e50914] text-white font-bold hover:bg-[#b80710] transition-colors cursor-pointer"
            >
              Volver
            </button>
          </FocusElementProvider>
        </FocusContextProvider>
      </div>
    );

  return (
    <div className="h-dvh bg-black flex flex-col justify-center px-2 py-2 relative">
      <FocusContextProvider condition={true}>
        <div className="absolute top-0 left-0 w-full z-20 p-5 flex items-start justify-between pointer-events-none">
          <div className="pointer-events-auto">
            <FocusElementProvider
              className="rounded-full w-7 h-7 flex items-center justify-center"
              onEnterPress={() => router.back()}
            >
              <button
                onClick={() => router.back()}
                className="cursor-pointer flex items-center gap-2 text-white font-bold"
              >
                <ArrowLeft />
              </button>
            </FocusElementProvider>
          </div>

          <div className="pointer-events-auto flex flex-col items-end gap-2">
            <FocusElementProvider
              className="rounded-xl"
              onEnterPress={handleToggleProvidersPanel}
            >
              <button
                type="button"
                onClick={handleToggleProvidersPanel}
                className="cursor-pointer flex items-center gap-2 px-3 py-1.5 rounded-xl bg-black/60 hover:bg-black/80 border border-white/20 text-white text-xs sm:text-sm font-medium backdrop-blur-sm transition"
              >
                <Server className="w-4 h-4 text-red-400" />
                <span>
                  {activeStreamProvider
                    ? `Proveedor: ${activeStreamProvider}`
                    : "Proveedores"}
                </span>
              </button>
            </FocusElementProvider>

            {isProvidersPanelOpen && (
              <AlternateProvidersPanel
                mode="overlay"
                alternatives={alternatives}
                loading={loadingAlternatives}
                searchError={alternativesError}
                resolvingProvider={resolvingProvider}
                activeProvider={activeStreamProvider}
                itemErrors={itemErrors}
                onSelect={handleSelectAlternateProvider}
                onRetrySearch={() => void loadAlternatives(true)}
                onClose={() => setIsProvidersPanelOpen(false)}
              />
            )}
          </div>
        </div>

        <VideoPlayer
          ref={player}
          handleTimeUpdate={(detail, nativeEvent) => {
            saveWatchProgress(detail.currentTime, nativeEvent.target.duration);
          }}
          handlePause={() => {
            const state = useMovieStore.getState();
            if (state.moviePreview) {
              const currentMovieData = state.continueWatching.find(
                (m) => m.link === state.moviePreview?.link,
              );
              if (currentMovieData) {
                syncCurrentToPocketBase(currentMovieData);
              }
            }
          }}
          startTime={overrideStartTime ?? moviePreview.startTime}
          src={primaryUrl}
          fallbackUrl={movieUrl.fallbackUrl}
          title={moviePreview.title}
          poster={moviePreview.backgroundImage || moviePreview.image}
          fallback={fallback}
        >
          {moviePreview.next && (
            <NextEpisode
              threshold={THRESHOLD_PROGRESS_SECONDS}
              playerRef={player}
              onClick={handleNextEpisodeClick}
            />
          )}
        </VideoPlayer>
      </FocusContextProvider>
    </div>
  );
}
