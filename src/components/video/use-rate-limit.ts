"use client";

import { useEffect, useState } from "react";
import type { VideoKind } from "@/lib/video/contract";
import { useVideoJobs } from "./jobs-context";

/* Often enough that "about 2 minutes" turns into "about a minute" on time,
   rarely enough to cost nothing. */
export const RATE_LIMIT_TICK_MS = 15_000;

/** Seconds until this kind's hourly limit lifts, or null when it is not
 *  in force. Re-renders on a slow tick while it counts down, and once
 *  more when it lifts so the button comes back by itself. */
export function useRateLimit(kind: VideoKind): number | null {
  const until = useVideoJobs().rateLimitedUntil[kind] ?? 0;
  const [now, setNow] = useState(() => Date.now());
  const active = until > now;

  useEffect(() => {
    if (until <= Date.now()) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= until) clearInterval(timer);
    }, RATE_LIMIT_TICK_MS);
    const lift = setTimeout(() => setNow(Date.now()), until - Date.now());
    return () => {
      clearInterval(timer);
      clearTimeout(lift);
    };
  }, [until]);

  return active ? Math.ceil((until - now) / 1000) : null;
}
