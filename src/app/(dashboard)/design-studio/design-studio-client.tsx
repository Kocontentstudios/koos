"use client";

import { Clapperboard, Wand2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { DesignCard } from "@/components/design/design-card";
import { DesignPreviewModal } from "@/components/design/design-preview-modal";
import { DesignDirectionsDialog } from "@/components/design/directions/design-directions-dialog";
import { useMultiFrameOffered } from "@/components/design/directions/multi-frame-context";
import {
  SetBuildingCard,
  SetCard,
} from "@/components/design/sequence/set-card";
import {
  type GalleryItem,
  groupGallery,
  markStalled,
} from "@/components/design/sequence/set-model";
import { SetViewerDialog } from "@/components/design/sequence/set-viewer-dialog";
import {
  placeholderJobs,
  useSetWatch,
} from "@/components/design/sequence/use-set-watch";
import { useDesignGeneration } from "@/components/design/use-design-generation";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useKoVideo } from "@/components/video/flag-context";
import { MakeVideoDialog } from "@/components/video/make-video-dialog";
import { TurnIntoVideo } from "@/components/video/turn-into-video";
import { VideoGallery } from "@/components/video/video-gallery";
import { SUPPORTED_ASPECT_RATIOS } from "@/lib/ai/image/types";
import { primaryDesignType } from "@/lib/design/attachments";
import type { ContextOption } from "@/lib/design/context-search";
import type { SerializedGeneration } from "@/lib/design/serialize";
import { cn } from "@/lib/utils";
import { ContextPicker, toAttachmentRefs } from "./context-picker";

const RATIO_LABELS: Record<string, string> = {
  "1:1": "Square",
  "4:5": "Portrait",
  "9:16": "Story",
  "16:9": "Landscape",
};

/* A product video reads one brief; the first one attached is the one the
   owner put there for this. */
function briefOf(context: ContextOption[]) {
  const brief = context.find((option) => option.type === "brief");
  return brief ? { id: brief.id, label: brief.label } : null;
}

interface DesignStudioClientProps {
  brandId: string | null;
  brandName: string | null;
  initialGenerations: SerializedGeneration[];
}

export function DesignStudioClient({
  brandId,
  brandName,
  initialGenerations,
}: DesignStudioClientProps) {
  const router = useRouter();
  const promptId = useId();
  const [prompt, setPrompt] = useState("");
  const [context, setContext] = useState<ContextOption[]>([]);
  const [aspectRatio, setAspectRatio] = useState<string>("4:5");
  const [directionsOpen, setDirectionsOpen] = useState(false);
  /* A card from the history opens the design preview with just that design,
     so saving always happens behind a preview of what is being saved. */
  const [viewing, setViewing] = useState<SerializedGeneration | null>(null);
  /* By id, not a snapshot: the grid's read of the set moves on as frames
     land, and the open viewer follows it. */
  const [viewingSetId, setViewingSetId] = useState<string | null>(null);
  /* Recorded when a run starts, not inferred from state at close: a second
     generation that fails clears the first one's results, so reading
     `generations` on the way out would skip the refresh and leave the designs
     that DID succeed missing from the grid. */
  const [ranThisSession, setRanThisSession] = useState(false);
  const design = useDesignGeneration();
  const video = useKoVideo().enabled;
  /* Open with no id is a new video; with one, that video's wait or result. */
  const [videoDialog, setVideoDialog] = useState<{
    follow: string | null;
  } | null>(null);

  const history = useMemo(
    () =>
      design.generations.length
        ? [...design.generations, ...initialGenerations]
        : initialGenerations,
    [design.generations, initialGenerations],
  );
  const multiFrame = useMultiFrameOffered();
  const watch = useSetWatch(brandId, history, { listServerJobs: multiFrame });

  /* Flag off, the button is exactly what it was; on, it shares a row with
     "Make a video" and grows with it on a phone. */
  function generateButton(className?: string) {
    return (
      <Button
        onClick={handleGenerate}
        loading={design.pending}
        loadingText="Generating…"
        className={className}
      >
        <Wand2 className="size-4" />
        Generate Design
      </Button>
    );
  }

  /* Nothing is generated yet: the image choice comes first, and the run starts
     from inside the dialog once the user has picked one. */
  function handleGenerate() {
    if (!brandId) return;
    setDirectionsOpen(true);
  }

  if (!brandId) {
    return (
      <div className="mx-auto w-full max-w-[720px] rounded-xl border border-[var(--border)] p-8 text-center">
        <h2 className="font-display text-[20px] font-bold text-foreground">
          Add a brand first
        </h2>
        <p className="mt-2 text-[15px] text-[var(--text-secondary)]">
          Design Studio uses your brand colours, logo and tone to generate
          on-brand designs.
        </p>
        <Link href="/brand/create" className="mt-4 inline-block">
          <Button>Create a brand</Button>
        </Link>
      </div>
    );
  }

  /* A carousel's frames fold into one card; single designs are untouched. A
     set whose missing frames are not coming shows them as stopped, with a
     retry, instead of as rendering forever. */
  const items = groupGallery(brandId, watch.rows).map((item) =>
    item.type === "set" && watch.stalled.has(item.set.setId)
      ? { ...item, set: markStalled(item.set) }
      : item,
  );
  const viewingSet =
    items.find(
      (item): item is Extract<GalleryItem, { type: "set" }> =>
        item.type === "set" && item.set.setId === viewingSetId,
    )?.set ?? null;
  /* A set job whose set has no row yet has no card of its own; it would
     otherwise be invisible until its first frame landed. */
  const building = placeholderJobs(
    watch.live,
    items.flatMap((item) => (item.type === "set" ? [item.set] : [])),
  );

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-8">
      <section className="flex flex-col gap-4 rounded-xl border border-[var(--border)] p-5">
        <div>
          <label
            htmlFor={promptId}
            className="mb-1 block text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
          >
            What do you need?
          </label>
          <Textarea
            id={promptId}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder={`e.g. A launch announcement for ${brandName ?? "your brand"}`}
          />
          <p className="mt-1 text-[12px] text-[var(--text-muted)]">
            Leave blank to generate from your brand profile alone.
          </p>
        </div>

        {/* Attached context saves retyping a brief or calendar post the user
            has already written elsewhere in KOOS. */}
        {brandId && (
          <ContextPicker
            brandId={brandId}
            selected={context}
            onChange={setContext}
            disabled={design.pending}
          />
        )}

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex gap-2">
            {SUPPORTED_ASPECT_RATIOS.map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => setAspectRatio(ratio)}
                aria-pressed={aspectRatio === ratio}
                className={cn(
                  "rounded-lg border px-3 py-2 text-[13px] transition-colors",
                  aspectRatio === ratio
                    ? "border-[var(--border-accent)] text-foreground"
                    : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--border-accent)]",
                )}
              >
                {RATIO_LABELS[ratio] ?? ratio}
              </button>
            ))}
          </div>
          {video ? (
            <div className="flex flex-wrap gap-2 max-sm:w-full">
              <Button
                variant="secondary"
                onClick={() => setVideoDialog({ follow: null })}
                className="max-sm:h-11 max-sm:flex-1"
              >
                <Clapperboard className="size-4" />
                Make a video
              </Button>
              {generateButton("max-sm:h-11 max-sm:flex-1")}
            </div>
          ) : (
            generateButton()
          )}
        </div>
      </section>

      {video ? (
        <VideoGallery
          brandId={brandId}
          onMakeVideo={() => setVideoDialog({ follow: null })}
          onFollow={(videoId) => setVideoDialog({ follow: videoId })}
          onTryAgain={() => setVideoDialog({ follow: null })}
        />
      ) : null}

      <section>
        <h2 className="mb-3 font-display text-[18px] font-bold text-foreground">
          Your designs
        </h2>
        {items.length === 0 && building.length === 0 ? (
          <p className="text-[14px] text-[var(--text-muted)]">
            Nothing yet. Generate your first design above, or start one from a
            chat brief or a calendar item.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {building.map((job) => (
              <SetBuildingCard key={job.jobId} job={job} />
            ))}
            {items.map((item) =>
              item.type === "set" ? (
                <SetCard
                  key={item.set.setId}
                  set={item.set}
                  canRetry={multiFrame}
                  onOpen={(set) => setViewingSetId(set.setId)}
                  footer={
                    video ? (
                      <TurnIntoVideo set={item.set} variant="card" />
                    ) : null
                  }
                />
              ) : (
                <DesignCard
                  key={item.generation.id}
                  generation={item.generation}
                  onOpen={setViewing}
                />
              ),
            )}
          </div>
        )}
      </section>

      <DesignDirectionsDialog
        open={directionsOpen}
        onOpenChange={(next) => {
          setDirectionsOpen(next);
          if (!next) {
            /* reset() clears the run's generations, and the grid is now the
               only route back to a design, so without a refresh the ones just
               made are missing from it until a reload. Only once a run has
               finished: closing mid-generation would refetch before the job
               has written anything. */
            const hadRun = ranThisSession && !design.pending;
            setRanThisSession(false);
            design.reset();
            if (hadRun) router.refresh();
          }
        }}
        entry="studio"
        designType={primaryDesignType(context)}
        onRunStart={() => setRanThisSession(true)}
        args={{
          brandId,
          freeform: prompt.trim() || null,
          attachments: toAttachmentRefs(context),
          aspectRatio,
        }}
        design={design}
      />

      {video ? (
        <MakeVideoDialog
          brandId={brandId}
          open={videoDialog !== null}
          onOpenChange={(next) => {
            if (!next) setVideoDialog(null);
          }}
          follow={videoDialog?.follow ?? null}
          initialPrompt={prompt.trim()}
          brief={briefOf(context)}
        />
      ) : null}

      <SetViewerDialog
        set={viewingSet}
        onClose={(changed) => {
          setViewingSetId(null);
          if (changed) router.refresh();
        }}
      />

      <DesignPreviewModal
        open={viewing !== null}
        onOpenChange={(next) => {
          if (!next) setViewing(null);
        }}
        brandId={brandId}
        generations={viewing ? [viewing] : []}
        pending={false}
        progressLabel={null}
        error={null}
      />
    </div>
  );
}
