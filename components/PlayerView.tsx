"use client";

import Image from "next/image";
import { useRouter, usePathname } from "next/navigation";
import { ArrowLeft, RefreshCw } from "lucide-react";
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
  const [retryCount, setRetryCount] = useState(0);
  const [altState, setAltState] = useState<{
    linkKey: string;
    alternatives: AlternateProviderMatch[];
    loading: boolean;
    hasSearched: boolean;
    searchError: string | null;
    isOpen: boolean;
    resolvingProvider: string | null;
    activeProvider: string | null;
    activeProviderName: string | null;
    itemErrors: Record<string, string>;
    overrideStartTime: number | null;
  }>({
    linkKey: "",
    alternatives: [],
    loading: false,
    hasSearched: false,
    searchError: null,
    isOpen: false,
    resolvingProvider: null,
    activeProvider: null,
    activeProviderName: null,
    itemErrors: {},
    overrideStartTime: null,
  });
  const searchRequestIdRef = useRef(0);
  const { moviePreview } = store;
  const currentLinkKey = moviePreview?.link ?? "";
  const isCurrentAltState = altState.linkKey === currentLinkKey;
  const alternatives = isCurrentAltState ? altState.alternatives : [];
  const loadingAlternatives = isCurrentAltState ? altState.loading : false;
  const hasSearchedAlternatives = isCurrentAltState ? altState.hasSearched : false;
  const alternativesError = isCurrentAltState ? altState.searchError : null;
  const isProvidersPanelOpen = isCurrentAltState ? altState.isOpen : false;
  const resolvingProvider = isCurrentAltState ? altState.resolvingProvider : null;
  const activeStreamProvider = isCurrentAltState ? altState.activeProvider : null;
  const itemErrors = isCurrentAltState ? altState.itemErrors : {};
  const overrideStartTime = isCurrentAltState ? altState.overrideStartTime : null;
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

  const loadAlternativesForPreview = useCallback(
    async (preview: MoviePreview, force = false) => {
      if (!preview.title) return;
      const linkKey = preview.link;
      if (
        !force &&
        altState.linkKey === linkKey &&
        (altState.loading || altState.hasSearched)
      ) {
        return;
      }

      const requestId = ++searchRequestIdRef.current;
      setAltState((prev) => ({
        ...(prev.linkKey === linkKey
          ? prev
          : {
              linkKey,
              alternatives: [],
              hasSearched: false,
              isOpen: false,
              resolvingProvider: null,
              activeProvider: null,
              activeProviderName: null,
              itemErrors: {},
              overrideStartTime: null,
            }),
        linkKey,
        loading: true,
        searchError: null,
      }));

      try {
        const { season, episode } = extractPlaybackCoords(preview);
        const currentProvider =
          preview.provider ||
          (preview.context?.provider as string | undefined) ||
          inferProviderFromLink(preview.link, preview.context);

        const inferredType =
          season !== undefined || episode !== undefined || preview.link.includes("/serie/")
            ? "serie"
            : "movie";

        const result = await findAlternateProvidersAction({
          title: preview.title,
          type: inferredType,
          excludeProvider: currentProvider,
          season,
          episode,
        });

        if (searchRequestIdRef.current !== requestId) return;

        if ("error" in result) {
          setAltState((prev) => ({
            ...prev,
            linkKey,
            loading: false,
            hasSearched: true,
            searchError: result.error,
            alternatives: [],
          }));
        } else {
          setAltState((prev) => ({
            ...prev,
            linkKey,
            loading: false,
            hasSearched: true,
            searchError: null,
            alternatives: result.alternatives,
          }));
        }
      } catch {
        if (searchRequestIdRef.current !== requestId) return;
        setAltState((prev) => ({
          ...prev,
          linkKey,
          loading: false,
          hasSearched: true,
          searchError: "No se pudieron consultar otros proveedores.",
          alternatives: [],
        }));
      }
    },
    [altState.hasSearched, altState.linkKey, altState.loading],
  );

  const handleSelectAlternateProvider = useCallback(
    async (match: AlternateProviderMatch) => {
      if (!moviePreview) return;

      const linkKey = moviePreview.link;
      const currentTime = player.current?.currentTime;
      setAltState((prev) => {
        const nextErrors = prev.linkKey === linkKey ? { ...prev.itemErrors } : {};
        delete nextErrors[match.provider];
        return {
          ...prev,
          linkKey,
          resolvingProvider: match.provider,
          itemErrors: nextErrors,
        };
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
          setAltState((prev) => ({
            ...prev,
            linkKey,
            resolvingProvider: null,
            itemErrors: { ...prev.itemErrors, [match.provider]: result.error },
          }));
          return;
        }

        const resolvedPrimary = result.url || result.fallbackUrl;
        if (!resolvedPrimary) {
          setAltState((prev) => ({
            ...prev,
            linkKey,
            resolvingProvider: null,
            itemErrors: {
              ...prev.itemErrors,
              [match.provider]: "No devolvió ninguna URL reproducible.",
            },
          }));
          return;
        }

        const preservedTime =
          typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime > 0
            ? currentTime
            : null;
        setMovieUrl(result);
        setErrorMessage(null);
        setAltState((prev) => ({
          ...prev,
          linkKey,
          resolvingProvider: null,
          activeProvider: match.provider,
          activeProviderName: match.providerName,
          isOpen: false,
          overrideStartTime: preservedTime ?? prev.overrideStartTime,
        }));
      } catch {
        setAltState((prev) => ({
          ...prev,
          linkKey,
          resolvingProvider: null,
          itemErrors: {
            ...prev.itemErrors,
            [match.provider]: "Error al resolver el video en este proveedor.",
          },
        }));
      }
    },
    [moviePreview],
  );

  const handleToggleProvidersPanel = useCallback(() => {
    if (!moviePreview) return;
    const nextOpen = !isProvidersPanelOpen;
    setAltState((prev) => ({
      ...(prev.linkKey === currentLinkKey
        ? prev
        : {
            linkKey: currentLinkKey,
            alternatives: [],
            loading: false,
            hasSearched: false,
            searchError: null,
            resolvingProvider: null,
            activeProvider: null,
            activeProviderName: null,
            itemErrors: {},
            overrideStartTime: null,
          }),
      linkKey: currentLinkKey,
      isOpen: nextOpen,
    }));
    if (nextOpen && !hasSearchedAlternatives && !loadingAlternatives) {
      void loadAlternativesForPreview(moviePreview, false);
    }
  }, [
    currentLinkKey,
    hasSearchedAlternatives,
    isProvidersPanelOpen,
    loadAlternativesForPreview,
    loadingAlternatives,
    moviePreview,
  ]);

  useEffect(() => {
    if (!isProvidersPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setAltState((prev) => ({ ...prev, isOpen: false }));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isProvidersPanelOpen]);

  const handleRetryCurrentProvider = useCallback(() => {
    setErrorMessage(null);
    setMovieUrl(null);
    setLoading(true);
    setRetryCount((prev) => prev + 1);
  }, []);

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
            void loadAlternativesForPreview(preview, false);
            return;
          }
          const resolvedUrl = content as Url;
          setMovieUrl(resolvedUrl);
          if (!resolvedUrl?.url && !resolvedUrl?.fallbackUrl) {
            void loadAlternativesForPreview(preview, false);
          }
        }
      } catch (error) {
        if (!isCancelled) {
          console.error("[PlayerView] Error al cargar la URL del video:", error);
          setErrorMessage("No se pudo cargar el video.");
          void loadAlternativesForPreview(preview, false);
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
  }, [moviePreview, pathname, retryCount]);

  if (loading)
    return (
      <div className="flex items-center justify-center h-screen text-white bg-black">
        <Spinner size="lg"></Spinner>
      </div>
    );

  const primaryUrl = movieUrl?.url || movieUrl?.fallbackUrl;

  if (errorMessage || (!loading && moviePreview && (!movieUrl || !primaryUrl))) {
    const posterSrc =
      moviePreview?.image && moviePreview.image !== "/logo.png"
        ? moviePreview.image
        : "/logo-with-background.png";
    const backdropSrc = moviePreview?.backgroundImage || posterSrc;

    return (
      <div className="relative min-h-dvh w-full bg-[#090a0c] text-white overflow-x-hidden">
        {/* Same immersive backdrop treatment as HeroBackdrop */}
        <div className="pointer-events-none fixed inset-0 z-0">
          <Image
            src={backdropSrc}
            alt={moviePreview?.title || "Fondo"}
            fill
            sizes="100vw"
            unoptimized
            className="object-cover object-top sm:object-center opacity-45 select-none"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#090a0c] via-[#090a0c]/75 to-transparent" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#090a0c]/95 via-[#090a0c]/65 to-transparent md:w-3/4" />
          <div className="absolute top-0 left-0 right-0 h-32 bg-gradient-to-b from-[#090a0c]/85 to-transparent" />
        </div>

        <FocusContextProvider condition={true}>
          <div className="relative z-10 max-w-6xl mx-auto px-4 sm:px-8 pt-6 pb-12 flex flex-col gap-10">
            {/* Back button */}
            <div>
              <FocusElementProvider
                className="inline-flex rounded-full"
                strokeSize={0}
                styleFocus={{ outline: "2px solid #e50914" }}
                onEnterPress={() => router.back()}
              >
                <button
                  type="button"
                  onClick={() => router.back()}
                  className="inline-flex items-center gap-2 text-sm font-medium text-gray-300 hover:text-white transition cursor-pointer py-1.5 pr-3"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Volver</span>
                </button>
              </FocusElementProvider>
            </div>

            {/* Hero section matching HeroBackdrop (floating 2:3 poster + Poppins title + red WatchButton CTA) */}
            <div className="flex flex-col md:flex-row items-center md:items-end gap-6 md:gap-10 pt-2">
              {moviePreview && (
                <div className="w-32 sm:w-40 md:w-44 aspect-[2/3] shrink-0 rounded-xl overflow-hidden shadow-[0_20px_50px_rgba(0,0,0,0.9)] border border-white/10">
                  <Image
                    src={posterSrc}
                    alt={moviePreview.title || "Poster"}
                    width={176}
                    height={264}
                    unoptimized
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <div className="flex flex-col gap-3.5 text-center md:text-left flex-1">
                {moviePreview?.title && (
                  <h1 className="font-poppins text-2xl sm:text-4xl md:text-5xl font-extrabold text-white leading-tight tracking-tight drop-shadow-[0_2px_16px_rgba(0,0,0,0.9)]">
                    {moviePreview.title}
                  </h1>
                )}

                <p className="text-gray-300/90 text-sm sm:text-base leading-relaxed max-w-2xl drop-shadow">
                  No se pudo iniciar la reproducción desde este proveedor. Puedes reintentar o elegir otra opción disponible abajo.
                </p>

                <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center justify-center md:justify-start gap-3">
                  <FocusElementProvider
                    className="rounded-xl"
                    strokeSize={0}
                    styleFocus={{
                      outline: "3px solid #ffffff",
                      outlineOffset: "2px",
                      transform: "scale(1.02)",
                    }}
                    onEnterPress={handleRetryCurrentProvider}
                  >
                    <button
                      type="button"
                      onClick={handleRetryCurrentProvider}
                      className="cursor-pointer flex items-center justify-center gap-2.5 w-full sm:w-auto py-3.5 px-6 bg-[#e50914] hover:bg-[#b80710] text-white font-bold rounded-xl text-sm sm:text-base transition-all duration-200 active:scale-95 select-none"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>Reintentar</span>
                    </button>
                  </FocusElementProvider>

                  <FocusElementProvider
                    className="rounded-xl"
                    strokeSize={0}
                    styleFocus={{ outline: "2px solid #e50914" }}
                    onEnterPress={() => router.back()}
                  >
                    <button
                      type="button"
                      onClick={() => router.back()}
                      className="cursor-pointer flex items-center justify-center gap-2 w-full sm:w-auto py-3.5 px-6 bg-white/[0.08] hover:bg-white/[0.15] border border-white/[0.12] text-white font-semibold rounded-xl text-sm sm:text-base transition-all duration-200"
                    >
                      Volver
                    </button>
                  </FocusElementProvider>
                </div>
              </div>
            </div>

            {/* Alternate providers shelf matching MovieCard grid */}
            {moviePreview?.title && (
              <div className="pt-2">
                <AlternateProvidersPanel
                  mode="inline"
                  contentTitle={moviePreview.title}
                  alternatives={alternatives}
                  loading={loadingAlternatives}
                  searchError={alternativesError}
                  resolvingProvider={resolvingProvider}
                  activeProvider={activeStreamProvider}
                  itemErrors={itemErrors}
                  onSelect={handleSelectAlternateProvider}
                  onRetrySearch={() =>
                    moviePreview && void loadAlternativesForPreview(moviePreview, true)
                  }
                />
              </div>
            )}
          </div>
        </FocusContextProvider>
      </div>
    );
  }

  if (!moviePreview)
    return (
      <div className="flex flex-col items-center justify-center h-screen text-white bg-[#090a0c] gap-4 px-4 text-center">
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

  if (!movieUrl || !primaryUrl) return null;

  return (
    <div className="h-dvh bg-black flex flex-col justify-center px-2 py-2 relative">
      <FocusContextProvider condition={true}>
        <div className="absolute top-0 left-0 w-full z-20 p-5 pointer-events-none">
          <div className="pointer-events-auto inline-flex">
            <FocusElementProvider
              className="rounded-full"
              strokeSize={0}
              styleFocus={{ outline: "2px solid #e50914" }}
              onEnterPress={() => router.back()}
            >
              <button
                onClick={() => router.back()}
                className="cursor-pointer w-9 h-9 rounded-full bg-black/45 hover:bg-black/75 border border-white/15 backdrop-blur-md flex items-center justify-center text-white transition"
                aria-label="Volver"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            </FocusElementProvider>
          </div>
        </div>

        <VideoPlayer
          key={primaryUrl}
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
          onOpenProviders={handleToggleProvidersPanel}
          hasAlternateProviderActive={Boolean(activeStreamProvider)}
          onFatalError={(message) => {
            setErrorMessage(message);
            if (moviePreview) {
              void loadAlternativesForPreview(moviePreview, false);
            }
          }}
        >
          {moviePreview.next && (
            <NextEpisode
              threshold={THRESHOLD_PROGRESS_SECONDS}
              playerRef={player}
              onClick={handleNextEpisodeClick}
            />
          )}
        </VideoPlayer>

        {isProvidersPanelOpen && (
          <AlternateProvidersPanel
            mode="overlay"
            contentTitle={moviePreview.title}
            alternatives={alternatives}
            loading={loadingAlternatives}
            searchError={alternativesError}
            resolvingProvider={resolvingProvider}
            activeProvider={activeStreamProvider}
            itemErrors={itemErrors}
            onSelect={handleSelectAlternateProvider}
            onRetrySearch={() =>
              moviePreview && void loadAlternativesForPreview(moviePreview, true)
            }
            onClose={() => setAltState((prev) => ({ ...prev, isOpen: false }))}
          />
        )}
      </FocusContextProvider>
    </div>
  );
}
