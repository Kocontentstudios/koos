"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  VideoJobStage,
  VideoKind,
  VideoOutputAspect,
} from "@/lib/video/contract";
import { VIDEO_DIMENSIONS } from "@/lib/video/contract";
import {
  elapsedLabel,
  expectedWait,
  progressLine,
  progressSteps,
} from "./copy";

/** The current time, once a second, for the elapsed clock. Null on the
 *  server and the first client render, so the markup matches. */
function useNow(frozen?: number): number | null {
  const [now, setNow] = useState<number | null>(frozen ?? null);
  useEffect(() => {
    if (frozen !== undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [frozen]);
  return now;
}

/** Where the step strip stands. A slideshow has no "submitted" step, and a
 *  job reports "submitted" only for a product clip. */
function stepIndex(kind: VideoKind, stage: VideoJobStage | null): number {
  const steps = progressSteps(kind);
  const at = steps.findIndex((s) => s.stage === (stage ?? "planning"));
  return at === -1 ? 0 : at;
}

/**
 * The wait for one video: the frame it will fill, where the job is, and how
 * long it has been. The role=status region holds only the stage line, so a
 * screen reader hears "Filming your product…" once per stage and never the
 * clock (rubric H17).
 */
export function VideoWait({
  kind,
  aspect,
  stage,
  startedAt,
  now: frozenNow,
  compact = false,
  photoUrl = null,
}: {
  kind: VideoKind;
  aspect: VideoOutputAspect | null;
  stage: VideoJobStage | null;
  startedAt: number;
  /** Fixed time for static renders and tests. */
  now?: number;
  compact?: boolean;
  /** The product photo being filmed, shown in the frame it will fill. */
  photoUrl?: string | null;
}) {
  const now = useNow(frozenNow);
  /* The preview is a blob: URL the upload hook revokes when another photo
     is picked; a revoked one must leave the skeleton, not a broken image. */
  const [photoBroken, setPhotoBroken] = useState(false);
  const steps = progressSteps(kind);
  const current = stepIndex(kind, stage);
  const size = VIDEO_DIMENSIONS[aspect ?? "9:16"];
  const line = progressLine(kind, stage);

  return (
    <div className="flex min-w-0 flex-col items-center gap-4" data-video-wait>
      {compact ? null : (
        <div
          className="relative w-full overflow-hidden rounded-lg border"
          style={{
            borderColor: "var(--border)",
            aspectRatio: `${size.width} / ${size.height}`,
            maxHeight: 280,
            maxWidth: `calc(280px * ${size.width} / ${size.height})`,
          }}
        >
          <Skeleton className="absolute inset-0 rounded-none" />
          {photoUrl && !photoBroken ? (
            /* A blob: preview of the owner's own upload, not optimisable. */
            <img
              src={photoUrl}
              alt=""
              onError={() => setPhotoBroken(true)}
              className="absolute inset-0 h-full w-full object-contain p-4 opacity-70"
            />
          ) : null}
        </div>
      )}

      <ol className="flex items-center gap-2" aria-label="Progress">
        {steps.map((step, index) => {
          const done = index < current;
          const active = index === current;
          return (
            <li
              key={step.stage}
              aria-current={active ? "step" : undefined}
              className="flex items-center gap-2"
            >
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "h-0.5 w-6 rounded-full",
                    index <= current ? "bg-primary" : "bg-[var(--border)]",
                  )}
                />
              ) : null}
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold",
                  active
                    ? "bg-[var(--status-progress-bg)] text-[var(--status-progress-fg)]"
                    : done
                      ? "text-foreground"
                      : "text-[var(--text-muted)]",
                )}
              >
                {done ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : null}
                {step.label}
                {done ? <span className="sr-only"> (done)</span> : null}
              </span>
            </li>
          );
        })}
      </ol>

      <p
        role="status"
        className="text-center font-display text-[16px] font-bold text-foreground"
        data-video-progress
      >
        {line}
      </p>
      <p className="-mt-2 text-center text-[13px] text-[var(--text-secondary)]">
        {now !== null ? (
          <span className="tabular-nums">
            {elapsedLabel(now - startedAt)} so far.{" "}
          </span>
        ) : null}
        {expectedWait(kind)}
      </p>
    </div>
  );
}
