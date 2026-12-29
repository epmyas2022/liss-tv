import type { Database as DatabaseType } from "better-sqlite3";
import {
  StremioAddonError,
  fetchAndValidateAddonManifest,
  type StremioAddonManifestSummary,
} from "./stremio-addon.service";
import {
  deleteStremioAddon,
  getEffectiveStremioAddons,
  listStoredStremioAddons,
  setStremioAddonEnabled,
  upsertStremioAddon,
  validatePublicAddonUrl,
  type StremioAddonRecord,
} from "./stremio-addon.store";

const UNAUTHENTICATED_ERROR = "Debes iniciar sesión para administrar addons.";

export interface StremioAddonManagerDeps {
  isAuthenticated?: () => Promise<boolean>;
  db?: DatabaseType;
  envUrls?: string;
  fetchManifest?: (manifestUrl: string) => Promise<StremioAddonManifestSummary>;
}

export async function listStremioAddonsCore(
  deps: Pick<StremioAddonManagerDeps, "isAuthenticated" | "db" | "envUrls"> = {},
): Promise<StremioAddonRecord[]> {
  if (deps.isAuthenticated && !(await deps.isAuthenticated())) {
    return [];
  }

  const stored = listStoredStremioAddons({ db: deps.db });
  const effective = getEffectiveStremioAddons({
    db: deps.db,
    envUrls: deps.envUrls,
  });

  const envOnly = effective
    .filter((addon) => addon.source === "env")
    .map((addon) => ({
      ...addon,
      manifestUrl: "",
      baseUrl: "",
    }));
  return [...stored, ...envOnly];
}

export async function addStremioAddonCore(
  rawUrl: string,
  deps: StremioAddonManagerDeps = {},
): Promise<{ addon: StremioAddonRecord } | { error: string }> {
  if (deps.isAuthenticated && !(await deps.isAuthenticated())) {
    return { error: UNAUTHENTICATED_ERROR };
  }

  const validation = validatePublicAddonUrl(rawUrl);
  if (!validation.ok) {
    return { error: validation.error };
  }

  try {
    const fetchManifest =
      deps.fetchManifest ??
      ((url: string) => fetchAndValidateAddonManifest(url));
    const manifest = await fetchManifest(validation.manifestUrl);

    const saved = upsertStremioAddon(
      {
        id: manifest.id,
        name: manifest.name,
        description: manifest.description,
        manifestUrl: manifest.manifestUrl,
        baseUrl: manifest.baseUrl,
        types: manifest.types,
        enabled: true,
      },
      { db: deps.db },
    );
    return { addon: saved };
  } catch (err) {
    if (err instanceof StremioAddonError) {
      return { error: err.message };
    }
    return {
      error:
        err instanceof Error
          ? err.message
          : "No se pudo validar el manifest del addon.",
    };
  }
}

export async function toggleStremioAddonCore(
  id: string,
  enabled: boolean,
  deps: StremioAddonManagerDeps = {},
): Promise<{ ok: true } | { error: string }> {
  if (deps.isAuthenticated && !(await deps.isAuthenticated())) {
    return { error: UNAUTHENTICATED_ERROR };
  }

  const updated = setStremioAddonEnabled(id, enabled, { db: deps.db });
  if (!updated) {
    return { error: "Addon no encontrado." };
  }
  return { ok: true };
}

export async function removeStremioAddonCore(
  id: string,
  deps: StremioAddonManagerDeps = {},
): Promise<{ ok: true } | { error: string }> {
  if (deps.isAuthenticated && !(await deps.isAuthenticated())) {
    return { error: UNAUTHENTICATED_ERROR };
  }

  const deleted = deleteStremioAddon(id, { db: deps.db });
  if (!deleted) {
    return { error: "Addon no encontrado." };
  }
  return { ok: true };
}
