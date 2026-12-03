import type { Metadata } from "next";
import { liveCatalogService } from "@/lib/live-tv/catalog.service";
import { LiveTvWorkspace } from "@/components/live-tv/LiveTvWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "En Vivo | Liss TV",
  description: "Canales de televisión en vivo en Liss TV.",
};

export default async function LiveTvPage() {
  const { channels, partialErrors } = await liveCatalogService.getPublicCatalog();

  if (partialErrors.length > 0) {
    console.warn("[live-tv] Some playlists failed to load:", partialErrors);
  }

  return (
    <LiveTvWorkspace
      initialChannels={channels}
      partialErrorCount={partialErrors.length}
    />
  );
}
