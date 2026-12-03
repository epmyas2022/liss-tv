"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

const STORAGE_KEY = "liss-tv:live-favorites";
const CHANGE_EVENT = "liss-tv:live-favorites-change";

let cachedRaw: string | null = null;
let cachedIds: string[] = [];

function readStoredIds(): string[] {
  if (typeof window === "undefined") {
    return cachedIds;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) {
      return cachedIds;
    }
    cachedRaw = raw;
    if (!raw) {
      cachedIds = [];
      return cachedIds;
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cachedIds = parsed.filter((item): item is string => typeof item === "string");
      return cachedIds;
    }
    cachedIds = [];
    return cachedIds;
  } catch {
    cachedIds = [];
    return cachedIds;
  }
}

const EMPTY_SERVER_SNAPSHOT: string[] = [];

function getServerSnapshot(): string[] {
  return EMPTY_SERVER_SNAPSHOT;
}

function subscribe(callback: () => void): () => void {
  if (typeof window === "undefined") {
    return () => undefined;
  }

  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === STORAGE_KEY) {
      callback();
    }
  };
  const onCustom = () => callback();

  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onCustom);

  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onCustom);
  };
}

export function useLiveFavorites() {
  const ids = useSyncExternalStore(subscribe, readStoredIds, getServerSnapshot);

  const favoriteIds = useMemo<ReadonlySet<string>>(() => new Set(ids), [ids]);

  const isFavorite = useCallback(
    (channelId: string): boolean => favoriteIds.has(channelId),
    [favoriteIds],
  );

  const toggleFavorite = useCallback((channelId: string) => {
    if (typeof window === "undefined") return;

    const current = readStoredIds();
    const next = current.includes(channelId)
      ? current.filter((id) => id !== channelId)
      : [...current, channelId];

    try {
      const serialized = JSON.stringify(next);
      window.localStorage.setItem(STORAGE_KEY, serialized);
      cachedRaw = serialized;
      cachedIds = next;
      window.dispatchEvent(new Event(CHANGE_EVENT));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }, []);

  return { favoriteIds, isFavorite, toggleFavorite };
}
