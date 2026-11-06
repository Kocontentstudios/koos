"use client";

import { createContext, useContext } from "react";
import { DEFAULT_VIDEO_MONTHLY_QUOTA } from "@/lib/video/contract";

export interface KoVideoSettings {
  enabled: boolean;
  /** The workspace's monthly product videos, for the cost line. */
  monthlyLimit: number;
}

/* FEATURE_KO_VIDEO is read on the server (src/lib/video/flag.ts) and handed
   down by the dashboard layout, the way DesignFlagsProvider hands down
   FEATURE_MULTI_FRAME. Without a provider it reads off, so a surface that
   was never wired shows no entry point the routes would answer 404 to. */
const KoVideoContext = createContext<KoVideoSettings>({
  enabled: false,
  monthlyLimit: DEFAULT_VIDEO_MONTHLY_QUOTA,
});

export function KoVideoProvider({
  enabled,
  monthlyLimit,
  children,
}: KoVideoSettings & { children: React.ReactNode }) {
  return (
    <KoVideoContext.Provider value={{ enabled, monthlyLimit }}>
      {children}
    </KoVideoContext.Provider>
  );
}

export function useKoVideo(): KoVideoSettings {
  return useContext(KoVideoContext);
}
