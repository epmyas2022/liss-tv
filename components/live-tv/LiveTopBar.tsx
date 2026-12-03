"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { BrandLogo } from "@/components/layout/BrandLogo";
import FocusElementProvider from "@/components/providers/FocusElementProvider";
import { useAuthentication } from "@/components/providers/context/AuthContext";

const UserAvatar = dynamic(() => import("@/components/ui/UserAvatar"), {
  ssr: false,
});

const LIVE_NAV_LINKS = [
  { label: "Inicio", href: "/" },
  { label: "Películas", href: "/?filter=peliculas" },
  { label: "Series", href: "/?filter=series" },
  { label: "En Vivo", href: "/en-vivo", active: true },
  { label: "Mi Lista", href: "/my-list" },
];

interface LiveTopBarProps {
  visible: boolean;
  totalChannels: number;
  onOpenSearch: () => void;
}

export function LiveTopBar({
  visible,
  totalChannels,
  onOpenSearch,
}: LiveTopBarProps) {
  const router = useRouter();
  const { user } = useAuthentication();

  return (
    <header
      className={`fixed top-0 left-0 right-0 z-30 px-4 sm:px-8 pt-4 sm:pt-5 transition-all duration-300 ease-out ${
        visible
          ? "opacity-100 translate-y-0 pointer-events-auto"
          : "opacity-0 -translate-y-4 pointer-events-none"
      }`}
    >
      <div className="max-w-[1800px] mx-auto flex items-center justify-between gap-4">
        {/* Left: Brand */}
        <FocusElementProvider
          strokeSize={0}
          className="rounded-lg shrink-0"
          styleFocus={{ transform: "scale(1.04)" }}
          onEnterPress={() => router.push("/")}
        >
          <BrandLogo className="text-xl sm:text-2xl lg:text-[26px]" />
        </FocusElementProvider>

        {/* Center: Apple TV Floating Segmented Nav Pill */}
        <nav
          aria-label="Navegación principal"
          className="hidden md:inline-flex items-center gap-1 p-1 rounded-full bg-[#1c1c20]/60 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_12px_32px_rgba(0,0,0,0.45)]"
        >
          {LIVE_NAV_LINKS.map((item) => (
            <FocusElementProvider
              key={item.label}
              strokeSize={0}
              className="rounded-full"
              styleFocus={{
                outline: "2px solid rgba(255,255,255,0.92)",
                outlineOffset: "1px",
              }}
              onEnterPress={() => router.push(item.href)}
            >
              <Link
                href={item.href}
                className={`inline-flex items-center px-4 py-1.5 rounded-full text-[13px] transition-all duration-200 select-none ${
                  item.active
                    ? "bg-white/95 text-[#0a0a0c] font-semibold shadow-[0_2px_10px_rgba(0,0,0,0.28)]"
                    : "text-white/70 font-medium hover:text-white hover:bg-white/10"
                }`}
              >
                {item.label}
              </Link>
            </FocusElementProvider>
          ))}
        </nav>

        {/* Right: Channel Count, Instant Live Search & Profile */}
        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <span className="hidden lg:inline-flex items-center h-9 px-3.5 rounded-full bg-[#1c1c20]/55 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.2)] text-xs font-medium text-white/75 tabular-nums">
            {totalChannels} canales
          </span>

          <FocusElementProvider
            strokeSize={0}
            className="rounded-full"
            styleFocus={{
              outline: "2px solid rgba(255,255,255,0.92)",
              outlineOffset: "2px",
            }}
            onEnterPress={onOpenSearch}
          >
            <button
              type="button"
              onClick={onOpenSearch}
              aria-label="Buscar canal en vivo"
              className="inline-flex items-center gap-2 h-9 px-3.5 rounded-full bg-[#1c1c20]/60 backdrop-blur-2xl border border-white/15 shadow-[inset_0_0.5px_0_rgba(255,255,255,0.22),0_10px_28px_rgba(0,0,0,0.45)] text-white/90 hover:bg-white/18 transition-colors cursor-pointer"
            >
              <Search className="w-4 h-4" />
              <span className="hidden sm:inline text-xs font-medium">Buscar</span>
            </button>
          </FocusElementProvider>

          <FocusElementProvider
            strokeSize={0}
            className="rounded-full w-9 h-9 shrink-0"
            styleFocus={{
              outline: "2px solid rgba(255,255,255,0.92)",
              outlineOffset: "2px",
            }}
            onEnterPress={() => router.push("/profile")}
          >
            <Link
              href="/profile"
              aria-label="Perfil de usuario"
              className="flex items-center justify-center w-9 h-9 rounded-full bg-[#1c1c20]/60 backdrop-blur-2xl border border-white/15 overflow-hidden hover:border-white/40 transition-colors"
            >
              <UserAvatar user={user} size={34} />
            </Link>
          </FocusElementProvider>
        </div>
      </div>
    </header>
  );
}
