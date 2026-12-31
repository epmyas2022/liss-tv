"use client";

interface BufferCushionOverlayProps {
  visible: boolean;
  message: string | null;
}

export default function BufferCushionOverlay({
  visible,
  message,
}: BufferCushionOverlayProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-black/55 transition-opacity duration-200"
    >
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-[#e50914] border-t-transparent" />
        <p className="text-sm font-semibold tracking-wide text-white drop-shadow sm:text-base">
          {message ?? "Preparando reproducción fluida..."}
        </p>
      </div>
    </div>
  );
}
