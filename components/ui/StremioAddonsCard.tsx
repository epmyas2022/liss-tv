"use client";

import { useEffect, useState } from "react";
import {
  ChevronDown,
  HelpCircle,
  Loader2,
  Plus,
  Puzzle,
  Trash2,
} from "lucide-react";
import {
  addStremioAddonAction,
  listStremioAddonsAction,
  removeStremioAddonAction,
  toggleStremioAddonAction,
} from "@/app/actions/stremio-addons";
import type { StremioAddonRecord } from "@/services/stremio-addon.store";
import { Alert } from "./Alert";

export function StremioAddonsCard() {
  const [addons, setAddons] = useState<StremioAddonRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [manifestUrl, setManifestUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "";
    text: string;
  }>({ type: "", text: "" });

  const refreshAddons = async () => {
    try {
      const list = await listStremioAddonsAction();
      setAddons(list);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void refreshAddons();
  }, []);

  const handleAdd = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manifestUrl.trim()) return;
    setSubmitting(true);
    setFeedback({ type: "", text: "" });

    try {
      const res = await addStremioAddonAction(manifestUrl.trim());
      if ("error" in res) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setManifestUrl("");
      setFeedback({
        type: "success",
        text: `Addon "${res.addon.name}" validado y agregado.`,
      });
      await refreshAddons();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (addon: StremioAddonRecord) => {
    setBusyId(addon.id);
    setFeedback({ type: "", text: "" });
    try {
      const res = await toggleStremioAddonAction(addon.id, !addon.enabled);
      if ("error" in res) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      await refreshAddons();
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (addon: StremioAddonRecord) => {
    setBusyId(addon.id);
    setFeedback({ type: "", text: "" });
    try {
      const res = await removeStremioAddonAction(addon.id);
      if ("error" in res) {
        setFeedback({ type: "error", text: res.error });
        return;
      }
      setFeedback({
        type: "success",
        text: `Addon "${addon.name}" eliminado.`,
      });
      await refreshAddons();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-[#131519] border border-white/10 rounded-2xl p-6 sm:p-8 shadow-xl mt-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-[#e50914]/10 rounded-xl text-[#e50914]">
            <Puzzle size={22} />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold font-poppins text-white">
              Addons de fuentes (Stremio HTTP)
            </h2>
            <p className="text-xs sm:text-sm text-gray-400">
              Conecta addons compatibles con Stremio para resolver más enlaces por IMDb ID.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setShowGuide((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/10 text-gray-300 hover:text-white transition-colors cursor-pointer self-start sm:self-auto"
        >
          <HelpCircle size={15} className="text-[#e50914]" />
          <span>¿Cómo funcionan?</span>
          <ChevronDown
            size={14}
            className={`transition-transform duration-200 ${showGuide ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {showGuide && (
        <div className="mb-6 rounded-xl bg-[#090a0c] border border-white/10 p-4 text-xs sm:text-sm text-gray-300 space-y-2.5 leading-relaxed">
          <p className="font-semibold text-white">
            Guía rápida en 3 pasos (100% gratis, sin cuentas externas):
          </p>
          <ol className="list-decimal list-inside space-y-1.5 text-gray-400">
            <li>
              <strong className="text-gray-200">Qué es un addon:</strong> es una URL terminada en{" "}
              <code className="px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-200">
                manifest.json
              </code>{" "}
              que responde enlaces HTTP/HLS directos al recibir el IMDb ID de una película o serie.
            </li>
            <li>
              <strong className="text-gray-200">Dónde buscar addons gratuitos:</strong> en{" "}
              <code className="px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-200">
                stremio-addons.net
              </code>{" "}
              (busca etiquetas <em>HTTP</em>, <em>Direct</em>, <em>Spanish</em> o <em>Latino</em>).
              Copia el enlace del manifest (HTTPS) y pégalo abajo.
            </li>
            <li>
              <strong className="text-gray-200">Addons propios en tu servidor:</strong> si despliegas
              un addon open-source en Docker (como <em>NuvioStreamsAddon</em> o <em>MediaFusion</em>),
              agrégalo en la variable de entorno{" "}
              <code className="px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-200">
                STREMIO_ADDON_URLS
              </code>
              .
            </li>
          </ol>
        </div>
      )}

      {feedback.text && (
        <Alert
          type={feedback.type === "error" ? "error" : "success"}
          message={feedback.text}
          className="mb-5"
        />
      )}

      <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-3 mb-6">
        <input
          type="url"
          value={manifestUrl}
          onChange={(e) => setManifestUrl(e.target.value)}
          placeholder="https://tu-addon.ejemplo.com/manifest.json"
          className="flex-1 px-4 py-2.5 sm:py-3 bg-[#090a0c] border border-white/15 rounded-xl focus:outline-none focus:border-[#e50914] focus:ring-1 focus:ring-[#e50914] text-white text-sm transition-colors placeholder:text-gray-600"
          required
        />
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 sm:py-3 bg-[#e50914] hover:bg-[#b80710] disabled:opacity-50 text-white font-bold rounded-xl transition-colors text-sm cursor-pointer shrink-0"
        >
          {submitting ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <>
              <Plus size={16} />
              <span>Validar y agregar</span>
            </>
          )}
        </button>
      </form>

      {loadingList ? (
        <div className="flex justify-center py-6">
          <Loader2 className="animate-spin text-gray-400" size={22} />
        </div>
      ) : addons.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] p-5 text-center text-xs sm:text-sm text-gray-500">
          No hay addons Stremio configurados todavía. Tus proveedores integrados siguen funcionando normalmente.
        </div>
      ) : (
        <ul className="space-y-2.5">
          {addons.map((addon) => {
            const isBusy = busyId === addon.id;
            return (
              <li
                key={addon.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl bg-[#090a0c] border border-white/10"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-sm text-white truncate">
                      {addon.name}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        addon.source === "env"
                          ? "bg-blue-500/15 text-blue-300 border border-blue-500/25"
                          : addon.enabled
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                            : "bg-white/5 text-gray-400 border border-white/10"
                      }`}
                    >
                      {addon.source === "env"
                        ? "Servidor (.env)"
                        : addon.enabled
                          ? "Activo"
                          : "Pausado"}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 truncate mt-0.5">
                    {addon.description || addon.manifestUrl}
                  </p>
                </div>

                {addon.source === "db" && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleToggle(addon)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-gray-200 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {addon.enabled ? "Pausar" : "Activar"}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRemove(addon)}
                      aria-label={`Eliminar ${addon.name}`}
                      className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/20 text-red-400 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 size={15} />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
