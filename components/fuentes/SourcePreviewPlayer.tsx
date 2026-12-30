"use client";

import { useEffect, useRef, useState } from "react";
import Hls from "hls.js";
import {
  AlertTriangle,
  Clock,
  ExternalLink,
  MonitorPlay,
  Plus,
  X,
} from "lucide-react";
import type { CustomSourcePreview } from "@/services/custom-source.service";
import { Spinner } from "@/components/ui/Spinner";

export interface SourcePreviewPlayerProps {
  preview: CustomSourcePreview;
  saving?: boolean;
  onSave?: () => void;
  onClose: () => void;
}

function formatDurationMinutes(seconds: number | null): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "<1 min";
  return `${minutes} min`;
}

function getQualityBadgeClass(height: number | null): string {
  if (height === null) return "bg-white/10 text-gray-300";
  if (height >= 1080) return "bg-emerald-500/20 text-emerald-300 border border-emerald-500/35";
  if (height >= 720) return "bg-sky-500/20 text-sky-300 border border-sky-500/35";
  if (height >= 480) return "bg-amber-500/20 text-amber-300 border border-amber-500/35";
  return "bg-red-500/20 text-red-300 border border-red-500/35";
}

export function SourcePreviewPlayer({
  preview,
  saving = false,
  onSave,
  onClose,
}: SourcePreviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [mode, setMode] = useState<"video" | "iframe">("video");
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "video") return;
    const video = videoRef.current;
    if (!video) return;

    let hlsInstance: Hls | null = null;
    let active = true;

    if (preview.mediaType === "hls") {
      if (Hls.isSupported()) {
        hlsInstance = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
        });
        hlsInstance.loadSource(preview.streamUrl);
        hlsInstance.attachMedia(video);
        hlsInstance.on(Hls.Events.ERROR, (_event, data) => {
          if (!active || !data.fatal) return;
          setPlaybackError(
            "No se pudo reproducir el stream HLS en la vista previa. Prueba el iframe de OK.ru o verifica el enlace.",
          );
        });
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = preview.streamUrl;
      } else {
        queueMicrotask(() => {
          if (active) {
            setPlaybackError("Tu navegador no soporta reproducción HLS en esta vista previa.");
          }
        });
      }
    } else {
      video.src = preview.streamUrl;
    }

    return () => {
      active = false;
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [preview.streamUrl, preview.mediaType, mode]);

  const durationText = formatDurationMinutes(preview.durationSeconds);

  return (
    <div className="rounded-2xl bg-[#131519] border border-white/12 overflow-hidden shadow-xl">
      <div className="px-4 py-3 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-2 flex-1">
          <MonitorPlay className="w-4 h-4 text-[#e50914] shrink-0" />
          <div className="min-w-0">
            <p className="text-xs sm:text-sm font-bold text-white truncate">
              Vista previa · {preview.hostName}
            </p>
            {preview.videoTitle && (
              <p className="text-[11px] text-gray-400 truncate">
                {preview.videoTitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {preview.maxQualityHeight !== null && (
            <span
              className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${getQualityBadgeClass(preview.maxQualityHeight)}`}
            >
              {preview.maxQualityHeight}p
            </span>
          )}
          {durationText && (
            <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-white/[0.06] text-gray-300">
              <Clock className="w-3 h-3" />
              {durationText}
            </span>
          )}
          {preview.okRuEmbedUrl && (
            <button
              type="button"
              onClick={() => {
                setPlaybackError(null);
                setMode((prev) => (prev === "video" ? "iframe" : "video"));
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] text-xs font-medium text-gray-200 transition cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>{mode === "video" ? "Iframe OK.ru" : "Reproductor"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar vista previa"
            className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-white/[0.08] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="relative aspect-video w-full bg-black">
        {mode === "iframe" && preview.okRuEmbedUrl ? (
          <iframe
            src={preview.okRuEmbedUrl}
            title={preview.videoTitle || "Vista previa OK.ru"}
            allow="autoplay; fullscreen"
            allowFullScreen
            className="w-full h-full border-0"
          />
        ) : (
          <video
            ref={videoRef}
            controls
            playsInline
            onError={() => {
              setPlaybackError(
                "Error al reproducir el video en la vista previa.",
              );
            }}
            className="w-full h-full object-contain bg-black"
          />
        )}
      </div>

      <div className="px-4 py-3 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="min-w-0 flex flex-wrap items-center gap-1.5 text-[11px] text-gray-400">
          {preview.availableQualities.length > 0 ? (
            <>
              <span className="text-gray-500">Calidades:</span>
              {preview.availableQualities.map((q) => (
                <span
                  key={q}
                  className="px-1.5 py-0.5 rounded bg-white/[0.06] text-gray-200 font-medium"
                >
                  {q}
                </span>
              ))}
            </>
          ) : (
            <span>Calidad no reportada por el servidor</span>
          )}
        </div>

        {onSave && (
          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#e50914] hover:bg-[#b80710] disabled:opacity-50 text-white text-xs sm:text-sm font-bold transition cursor-pointer shrink-0"
          >
            {saving ? (
              <>
                <Spinner size="sm" className="!w-3.5 !h-3.5" />
                <span>Guardando...</span>
              </>
            ) : (
              <>
                <Plus className="w-4 h-4" />
                <span>Guardar esta fuente</span>
              </>
            )}
          </button>
        )}
      </div>

      {playbackError && mode === "video" && (
        <div className="px-4 pb-3">
          <div className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{playbackError}</span>
          </div>
        </div>
      )}
    </div>
  );
}
