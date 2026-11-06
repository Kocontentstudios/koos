"use client";

import { useId } from "react";
import { VIDEO_ASPECTS, type VideoAspect } from "@/lib/ai/video/types";
import { cn } from "@/lib/utils";
import { VIDEO_ASPECT_LABELS } from "@/lib/video/contract";

const ASPECT_HINTS: Record<VideoAspect, string> = {
  "9:16": "Tall, fills a phone",
  "1:1": "Square, for the grid",
  "16:9": "Wide, for screens",
};

/* The glyph is the frame's real shape at a fixed height, so the choice is
   seen as well as read. Width over a 28px-tall box. */
const GLYPH_WIDTH: Record<VideoAspect, number> = {
  "9:16": 16,
  "1:1": 28,
  "16:9": 50,
};

/**
 * Where the video will be posted, in the owner's words (rubric H16). Native
 * radios: arrow keys move the choice, and the group is one Tab stop.
 */
export function AspectChoice({
  value,
  onChange,
  disabled = false,
}: {
  value: VideoAspect;
  onChange: (aspect: VideoAspect) => void;
  disabled?: boolean;
}) {
  const name = useId();
  const legendId = useId();
  return (
    <fieldset
      aria-labelledby={legendId}
      disabled={disabled}
      className="min-w-0"
    >
      <legend
        id={legendId}
        className="mb-2 text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
      >
        Where will you post it?
      </legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {VIDEO_ASPECTS.map((aspect) => {
          const checked = aspect === value;
          return (
            <label
              key={aspect}
              data-aspect-option={aspect}
              className={cn(
                "relative flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-[160ms] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--primary)] sm:flex-col sm:items-start sm:gap-2",
                checked
                  ? "bg-[var(--status-progress-bg)]"
                  : "hover:bg-[var(--hover)]",
                disabled && "cursor-not-allowed opacity-60",
              )}
              /* Inline: globals.css sets `* { border-color }` unlayered, so a
                 border utility here would lose. */
              style={{
                borderColor: checked
                  ? "var(--primary)"
                  : "var(--border-control)",
                boxShadow: checked
                  ? "inset 0 0 0 1px var(--primary)"
                  : undefined,
              }}
            >
              <input
                type="radio"
                name={name}
                value={aspect}
                checked={checked}
                onChange={() => onChange(aspect)}
                className="sr-only"
              />
              <span
                aria-hidden="true"
                className="flex h-7 w-[50px] shrink-0 items-center sm:justify-start"
              >
                <span
                  className="block h-7 rounded-[3px] border-2"
                  style={{
                    width: GLYPH_WIDTH[aspect],
                    borderColor: checked
                      ? "var(--primary)"
                      : "var(--text-muted)",
                  }}
                />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-[14px] font-semibold text-foreground">
                  {VIDEO_ASPECT_LABELS[aspect]}
                </span>
                <span className="text-[12px] text-[var(--text-secondary)]">
                  {aspect} · {ASPECT_HINTS[aspect]}
                </span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
