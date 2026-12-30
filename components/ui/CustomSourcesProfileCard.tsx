"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Link2 } from "lucide-react";
import { canManageCustomSourcesAction } from "@/app/actions/custom-sources";
import FocusElementProvider from "@/components/providers/FocusElementProvider";

const FOCUS_STYLE: React.CSSProperties = {
  outline: "2px solid #e50914",
  outlineOffset: "2px",
  borderRadius: "12px",
};

export function CustomSourcesProfileCard() {
  const router = useRouter();
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void canManageCustomSourcesAction()
      .then((res) => {
        if (!cancelled && res.allowed) {
          setAllowed(true);
        }
      })
      .catch(() => {
        // Ignore auth check failures silently
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!allowed) {
    return null;
  }

  return (
    <div className="bg-[#131519] border border-white/10 rounded-2xl p-5 sm:p-7 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-[#e50914]/15 border border-[#e50914]/30 text-[#e50914] shrink-0">
            <Link2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-poppins text-base sm:text-lg font-bold text-white">
              Mis fuentes personalizadas
            </h2>
            <p className="text-xs sm:text-sm text-gray-400 mt-0.5">
              Administra tus enlaces de OK.ru, hosters y streams directos, previsualiza calidad real y gestiona episodios de series.
            </p>
          </div>
        </div>

        <FocusElementProvider
          className="rounded-xl shrink-0"
          strokeSize={0}
          styleFocus={FOCUS_STYLE}
          onEnterPress={() => router.push("/fuentes")}
        >
          <Link
            href="/fuentes"
            className="inline-flex items-center justify-center gap-2 w-full sm:w-auto px-5 py-2.5 rounded-xl bg-[#e50914] hover:bg-[#b80710] text-white text-sm font-bold transition active:scale-95"
          >
            <span>Abrir panel</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </FocusElementProvider>
      </div>
    </div>
  );
}
