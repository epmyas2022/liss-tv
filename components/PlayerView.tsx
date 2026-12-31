"use client";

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
import {
  canManageCustomSourcesAction,
  reportPlaybackFailureAction,
} from "@/app/actions/custom-sources";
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
import { buildAlternateProvidersInputFromPreview } from "@/utils/player-alternatives";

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

function extractTmdbIdFromPreview(preview: MoviePreview | null): number | null {
  if (!preview) return null;
  const ctxId = preview.context?.tmdbId;
  if (typeof ctxId === "number" && Number.isInteger(ctxId) && ctxId > 0) {
    return ctxId;
  }
  if (typeof ctxId === "string" && /^\d+$/.test(ctxId.trim())) {
    const parsed = Number.parseInt(ctxId.trim(), 10);
    if (parsed > 0) return parsed;
  }
  const match = preview.link?.match(/tmdb--(\d+)/i);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (parsed > 0) return parsed;
  }
  return null;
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
  const [canManageCustomSources, setCanManageCustomSources] = useState(false);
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
  const skipNextFetchForLinkRef = useRef<string | null>(null);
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

  useEffect(() => {
    let cancelled = false;
    void canManageCustomSourcesAction()
      .then((res) => {
        if (!cancelled && res.allowed) {
          setCanManageCustomSources(true);
        }
      })
      .catch(() => {
        // Ignore auth check failures silently
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const previewTmdbId = extractTmdbIdFromPreview(moviePreview);
  const previewCoords = extractPlaybackCoords(moviePreview);
  const previewMediaType =
    moviePreview?.context?.type === "serie" ||
    moviePreview?.link?.includes("serie") ||
    previewCoords.season !== undefined ||
    previewCoords.episode !== undefined
      ? "serie"
      : "movie";
  const openCustomSourcesHandler =
    canManageCustomSources && previewTmdbId !== null
      ? () => {
          const params = new URLSearchParams({
            type: previewMediaType,
            tmdbId: String(previewTmdbId),
            tab: "editor",
          });
          if (previewMediaType === "serie" && previewCoords.season) {
            params.set("season", String(previewCoords.season));
          }
          if (previewMediaType === "serie" && previewCoords.episode) {
            params.set("episode", String(previewCoords.episode));
          }
          router.push(`/fuentes?${params.toString()}`);
        }
      : undefined;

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

        const result = await findAlternateProvidersAction(
          buildAlternateProvidersInputFromPreview({
            preview,
            currentProvider,
            season,
            episode,
          }),
        );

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
      let currentTime: number | undefined;
      try {
        currentTime = player.current?.currentTime;
      } catch {
        currentTime = undefined;
      }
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
        const altBaseLink = match.link.split("#")[0];
        const updatedLink =
          season !== undefined && episode !== undefined
            ? `${altBaseLink}#s${season}-e${episode}`
            : match.link;
        const prevCtx = moviePreview.context ?? {};
        const updatedContext: Record<string, unknown> = {
          ...(prevCtx.tmdbId !== undefined ? { tmdbId: prevCtx.tmdbId } : {}),
          ...(prevCtx.imdbId !== undefined ? { imdbId: prevCtx.imdbId } : {}),
          ...(prevCtx.year !== undefined ? { year: prevCtx.year } : {}),
          ...(prevCtx.type !== undefined ? { type: prevCtx.type } : {}),
          ...(prevCtx.originalTitle !== undefined ? { originalTitle: prevCtx.originalTitle } : {}),
          ...(prevCtx.alternativeTitles !== undefined
            ? { alternativeTitles: prevCtx.alternativeTitles }
            : {}),
          ...(match.context ?? {}),
          provider: match.provider,
          ...(season !== undefined ? { season } : {}),
          ...(episode !== undefined ? { episode } : {}),
        };
        const effectiveStartTime = preservedTime ?? moviePreview.startTime ?? 0;
        const nextPreview: MoviePreview = {
          ...moviePreview,
          link: updatedLink,
          provider: match.provider,
          context: updatedContext,
          startTime: effectiveStartTime,
        };

        skipNextFetchForLinkRef.current = updatedLink;
        store.setMovieData(nextPreview);

        if (updatedLink !== linkKey && effectiveStartTime > 0) {
          let currentDuration = 0;
          try {
            currentDuration = player.current?.duration || 0;
          } catch {
            currentDuration = 0;
          }
          store.removeFromContinueWatching(linkKey);
          const updatedContinueItem = {
            ...nextPreview,
            currentTime: effectiveStartTime,
            duration: currentDuration,
          };
          store.addToContinueWatching(updatedContinueItem);
          void syncCurrentToPocketBase(updatedContinueItem, linkKey);
        }

        setMovieUrl(result);
        setErrorMessage(null);
        setAltState((prev) => ({
          ...prev,
          linkKey: updatedLink,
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
    [moviePreview, store, syncCurrentToPocketBase],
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
      if (preview && skipNextFetchForLinkRef.current === preview.link) {
        skipNextFetchForLinkRef.current = null;
        return;
      }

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
    return (
      <div className="flex flex-col items-center justify-center min-h-dvh w-full bg-[#090a0c] text-white px-4 sm:px-6 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] text-center">
        <FocusContextProvider condition={true}>
          <div className="w-full max-w-lg flex flex-col items-center gap-5">
            <div className="space-y-1.5">
              <h1 className="font-poppins text-lg sm:text-2xl font-bold text-white">
                No se pudo reproducir
              </h1>
              {moviePreview?.title && (
                <p className="text-xs sm:text-sm text-gray-400 line-clamp-2">
                  {moviePreview.title}
                </p>
              )}
            </div>

            <div className="flex items-center justify-center gap-3 w-full sm:w-auto">
              <FocusElementProvider
                className="rounded-xl flex-1 sm:flex-none"
                strokeSize={0}
                styleFocus={{ outline: "2px solid #ffffff", outlineOffset: "2px" }}
                onEnterPress={handleRetryCurrentProvider}
              >
                <button
                  type="button"
                  onClick={handleRetryCurrentProvider}
                  className="cursor-pointer w-full sm:w-auto flex items-center justify-center gap-2 px-5 sm:px-6 py-3 sm:py-2.5 bg-[#e50914] hover:bg-[#b80710] text-white font-bold rounded-xl text-sm transition active:scale-95"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Reintentar</span>
                </button>
              </FocusElementProvider>

              <FocusElementProvider
                className="rounded-xl flex-1 sm:flex-none"
                strokeSize={0}
                styleFocus={{ outline: "2px solid #e50914" }}
                onEnterPress={() => router.back()}
              >
                <button
                  type="button"
                  onClick={() => router.back()}
                  className="cursor-pointer w-full sm:w-auto px-5 sm:px-6 py-3 sm:py-2.5 bg-white/10 hover:bg-white/20 text-white font-medium rounded-xl text-sm transition"
                >
                  Volver
                </button>
              </FocusElementProvider>
            </div>

            {moviePreview?.title && (
              <AlternateProvidersPanel
                mode="inline"
                contentTitle={moviePreview.title}
                fallbackImage={moviePreview.image || moviePreview.backgroundImage}
                alternatives={alternatives}
                loading={loadingAlternatives}
                searchError={alternativesError}
                resolvingProvider={resolvingProvider}
                activeProvider={activeStreamProvider}
                itemErrors={itemErrors}
                onSelect={handleSelectAlternateProvider}
                onOpenCustomSources={openCustomSourcesHandler}
                onRetrySearch={() =>
                  moviePreview && void loadAlternativesForPreview(moviePreview, true)
                }
              />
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
              const failingProvider =
                activeStreamProvider ||
                movieUrl?.provider ||
                moviePreview.provider ||
                (typeof moviePreview.context?.provider === "string"
                  ? moviePreview.context.provider
                  : undefined);
              const isAddonProvider = Boolean(
                failingProvider?.toLowerCase().startsWith("stremio:"),
              );
              const hasValidCoords =
                previewMediaType === "movie" ||
                (previewCoords.season !== undefined &&
                  previewCoords.episode !== undefined);
              if (previewTmdbId !== null && !isAddonProvider && hasValidCoords) {
                const yearRaw = moviePreview.context?.year;
                void reportPlaybackFailureAction({
                  mediaType: previewMediaType,
                  tmdbId: previewTmdbId,
                  season: previewMediaType === "serie" ? previewCoords.season : undefined,
                  episode: previewMediaType === "serie" ? previewCoords.episode : undefined,
                  mediaTitle: moviePreview.title || "",
                  mediaYear:
                    typeof yearRaw === "string" || typeof yearRaw === "number"
                      ? String(yearRaw)
                      : "",
                  posterUrl: moviePreview.image || moviePreview.backgroundImage || "",
                  errorMessage: message,
                  provider: failingProvider,
                }).catch(() => undefined);
              }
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
            fallbackImage={moviePreview.image || moviePreview.backgroundImage}
            alternatives={alternatives}
            loading={loadingAlternatives}
            searchError={alternativesError}
            resolvingProvider={resolvingProvider}
            activeProvider={activeStreamProvider}
            itemErrors={itemErrors}
            onSelect={handleSelectAlternateProvider}
            onOpenCustomSources={openCustomSourcesHandler}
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
