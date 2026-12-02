"use client";

import { Clapperboard, FileText, TriangleAlert, X } from "lucide-react";
import { type Ref, useEffect, useId, useRef } from "react";
import {
  FlowDescription,
  FlowTitle,
} from "@/components/design/directions/flow-heading";
import { ImageDropzone } from "@/components/design/directions/image-dropzone";
import { ImagePreview } from "@/components/design/directions/image-preview";
import type { DesignImageUpload } from "@/components/design/directions/use-design-image-upload";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { VideoAspect } from "@/lib/ai/video/types";
import type {
  SerializedVideo,
  VideoJobStage,
  VideoKind,
  VideoOutputAspect,
} from "@/lib/video/contract";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import { AspectChoice } from "./aspect-choice";
import {
  costLine,
  type FailureRemedy,
  failureRemedy,
  quotaExceededLine,
  rateLimitReason,
  rateLimitWhen,
} from "./copy";
import { EndCardContactField } from "./end-card-contact-field";
import type { BrandContactsState } from "./use-brand-contacts";
import { VideoResult } from "./video-player";
import { VideoWait } from "./video-wait";

export type MakeVideoPhase =
  | { phase: "compose" }
  | {
      phase: "waiting";
      kind: VideoKind;
      aspect: VideoOutputAspect | null;
      stage: VideoJobStage | null;
      startedAt: number;
    }
  | { phase: "done"; video: SerializedVideo }
  | { phase: "failed"; error: string };

export interface AttachedBrief {
  id: string;
  label: string;
}

export interface MakeVideoViewProps {
  view: MakeVideoPhase;
  upload: DesignImageUpload;
  prompt: string;
  brief: AttachedBrief | null;
  aspect: VideoAspect;
  monthlyLimit: number;
  /** Known only after the route has said so (a 429). */
  remaining: number | null;
  /** The month's videos are used up: when they come back. */
  quotaResetsAt: string | null;
  submitting: boolean;
  startError: string | null;
  /** Seconds until the hourly limit lifts; null when it is not in force. */
  rateLimitSeconds?: number | null;
  /** "Contact on the end card" (Addendum F). */
  contacts: BrandContactsState;
  contact: string;
  noContact: boolean;
  contactError: string | null;
  contactInputRef?: Ref<HTMLInputElement>;
  onContact: (value: string) => void;
  onNoContact: (noContact: boolean) => void;
  onRetryContacts: () => void;
  /** The failed video's own request can be sent again as it was. */
  canRetrySame?: boolean;
  retrying?: boolean;
  onRetrySame?: () => void;
  /** Fixed time for static renders. */
  now?: number;
  /** The photo the running video was started from, while this dialog
   *  still holds it. */
  filmingPhotoUrl?: string | null;
  onFile: (file: File) => void;
  onRemoveImage: () => void;
  onRetryUpload: () => void;
  onPrompt: (prompt: string) => void;
  onClearBrief: () => void;
  onAspect: (aspect: VideoAspect) => void;
  onSubmit: () => void;
  onClose: () => void;
  onMakeAnother: () => void;
  onTryAgain: () => void;
}

const PROMPT_MAX = 600;

/* 44px and full width on a phone (UI spec 11.3), the house size above. */
const FOOTER_BUTTON = "max-sm:h-11 max-sm:w-full sm:px-4";

/** Why the button cannot be pressed yet, said under it rather than left to
 *  a greyed button the owner has to guess about. */
export function submitBlocker(
  props: Pick<
    MakeVideoViewProps,
    "upload" | "prompt" | "brief" | "quotaResetsAt" | "contacts" | "noContact"
  > & { rateLimitSeconds?: number | null },
): string | null {
  const { upload, prompt, brief } = props;
  if (props.quotaResetsAt !== null) return null;
  if (props.rateLimitSeconds != null) return null;
  if (upload.status === "preparing" || upload.status === "uploading") {
    return "Waiting for your photo to finish uploading.";
  }
  if (upload.status === "error") {
    return "Your photo did not upload. Try it again, or remove it.";
  }
  if (upload.status !== "ready" && !prompt.trim() && !brief) {
    return "Add a product photo or a few words to start.";
  }
  if (props.contacts.status === "loading" && !props.noContact) {
    return "Reading your brand profile for the end card's contact.";
  }
  return null;
}

export const REVEAL_FOOTER: ScrollIntoViewOptions = { block: "nearest" };

/** Scrolls the dialog just far enough that the refusal and the button it
 *  explains are both on screen, however tall the form above them is. */
export function revealFooter(footer: HTMLElement | null) {
  footer?.scrollIntoView?.(REVEAL_FOOTER);
}

function ComposeStep(props: MakeVideoViewProps) {
  const promptId = useId();
  const hintId = useId();
  const {
    upload,
    prompt,
    brief,
    aspect,
    monthlyLimit,
    remaining,
    quotaResetsAt,
    submitting,
    startError,
  } = props;
  const rateLimitSeconds = props.rateLimitSeconds ?? null;
  const blocker = submitBlocker(props);
  const quotaLine =
    quotaResetsAt !== null
      ? quotaExceededLine(monthlyLimit, quotaResetsAt)
      : null;
  const footerRef = useRef<HTMLDivElement>(null);
  const rateLimited = rateLimitSeconds !== null;
  const refusal = startError ?? quotaLine ?? (rateLimited ? "rate" : null);
  /* Only a refusal that arrives while the form is open: one already in
     force when it opens must not scroll the owner past the form's top. */
  const shownRefusal = useRef(refusal);
  useEffect(() => {
    if (refusal && refusal !== shownRefusal.current)
      revealFooter(footerRef.current);
    shownRefusal.current = refusal;
  }, [refusal]);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1.5 pr-8 max-sm:pr-14">
        <FlowTitle>Make a video</FlowTitle>
        <FlowDescription>
          An {VIDEO_LIMITS.productDurationS}-second clip of your product, filmed
          from your photo, with your brand&apos;s headline, logo and call to
          action laid over it.
        </FlowDescription>
      </div>

      <section className="flex flex-col gap-2" aria-label="Product photo">
        <p className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          Product photo{" "}
          <span className="font-medium normal-case tracking-normal">
            (best results)
          </span>
        </p>
        {upload.status === "idle" ? (
          <ImageDropzone onFile={props.onFile} rejection={upload.rejection} />
        ) : (
          /* The shared preview's Remove and Replace are 32px; on a phone
             they are this dialog's main controls, so they grow to 44px. */
          <div className="max-sm:[&_button]:h-11!">
            <ImagePreview
              state={upload}
              onRemove={props.onRemoveImage}
              onReplace={props.onFile}
              onRetry={props.onRetryUpload}
            />
          </div>
        )}
      </section>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor={promptId}
          className="text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
        >
          What are you selling?
        </label>
        {brief ? (
          <span className="inline-flex max-w-full items-center gap-1.5 self-start rounded-full bg-[var(--status-progress-bg)] py-1 pr-1 pl-2.5 text-[12px] font-semibold text-[var(--status-progress-fg)] max-sm:py-0 max-sm:pr-0">
            <FileText aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">From brief: {brief.label}</span>
            <Button
              type="button"
              variant="icon"
              size="icon-xs"
              aria-label={`Remove brief ${brief.label}`}
              onClick={props.onClearBrief}
              className="rounded-full max-sm:size-11"
            >
              <X aria-hidden="true" />
            </Button>
          </span>
        ) : null}
        <Textarea
          id={promptId}
          aria-describedby={hintId}
          value={prompt}
          onChange={(e) => props.onPrompt(e.target.value)}
          rows={3}
          maxLength={PROMPT_MAX}
          readOnly={submitting}
          placeholder="e.g. Our new mango juice, cold-pressed in Lagos. Order on WhatsApp."
        />
        <p id={hintId} className="text-[12px] text-[var(--text-muted)]">
          Say what it is and what you want people to do. We only use what you
          write here and in your brand profile.
        </p>
      </div>

      <AspectChoice
        value={aspect}
        onChange={props.onAspect}
        disabled={submitting}
      />

      <EndCardContactField
        contacts={props.contacts}
        value={props.contact}
        noContact={props.noContact}
        error={props.contactError}
        disabled={submitting}
        inputRef={props.contactInputRef}
        onChange={props.onContact}
        onNoContact={props.onNoContact}
        onRetry={props.onRetryContacts}
      />

      <div
        ref={footerRef}
        className="flex flex-col gap-3 border-t pt-4"
        data-compose-footer
      >
        {/* Above the button, never under it: the owner is looking at the
            button they just pressed, and a line below it lands past the
            fold of the dialog's scroll on every screen size. */}
        {startError ? (
          <p
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border-l-[3px] bg-[var(--status-error-bg)] px-4 py-3 text-[13px] text-foreground"
            style={{ borderLeftColor: "var(--status-error-fg)" }}
            data-start-error
          >
            <TriangleAlert
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-[var(--status-error-fg)]"
            />
            {startError}
          </p>
        ) : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            {quotaLine ? (
              <p
                className="text-[13px] font-semibold text-foreground"
                data-quota-line
              >
                {quotaLine}
              </p>
            ) : (
              <p className="text-[13px] text-foreground" data-cost-line>
                {costLine(monthlyLimit, remaining)}
              </p>
            )}
            {rateLimitSeconds !== null && !quotaLine ? (
              /* Only the reason is a live region: the countdown beside it
               changes every few seconds and must not be re-announced. */
              <p
                className="text-[12px] font-semibold text-foreground"
                data-rate-limit
              >
                <span role="alert">{rateLimitReason("product")}</span>{" "}
                {rateLimitWhen(rateLimitSeconds)}
              </p>
            ) : null}
            {blocker ? (
              <p
                className="text-[12px] text-[var(--text-secondary)]"
                data-blocker
              >
                {blocker}
              </p>
            ) : null}
          </div>
          <Button
            type="button"
            onClick={props.onSubmit}
            loading={submitting}
            loadingText="Starting…"
            disabled={
              blocker !== null ||
              quotaLine !== null ||
              rateLimitSeconds !== null
            }
            className="max-sm:h-11 max-sm:w-full sm:px-4"
          >
            <Clapperboard aria-hidden="true" />
            Make video
          </Button>
        </div>
      </div>
    </div>
  );
}

function Footer({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
      {children}
    </div>
  );
}

/**
 * Every step of making a product video, drawn from state alone so each one
 * renders statically for tests and screenshots. The dialog owns the state.
 */
export function MakeVideoView(props: MakeVideoViewProps) {
  const { view } = props;

  if (view.phase === "compose") return <ComposeStep {...props} />;

  if (view.phase === "waiting") {
    return (
      <div className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-1.5 pr-8 max-sm:pr-14">
          <FlowTitle>Making your video</FlowTitle>
          <FlowDescription>
            You can close this. Your video keeps going while KO OS is open, and
            picks up where it left off when you come back.
          </FlowDescription>
        </div>
        <VideoWait
          kind={view.kind}
          aspect={view.aspect}
          stage={view.stage}
          startedAt={view.startedAt}
          now={props.now}
          photoUrl={props.filmingPhotoUrl ?? null}
        />
        <Footer>
          <Button
            type="button"
            variant="secondary"
            onClick={props.onClose}
            className={FOOTER_BUTTON}
          >
            Close and keep going
          </Button>
        </Footer>
      </div>
    );
  }

  if (view.phase === "done") {
    return (
      <div className="flex min-w-0 flex-col gap-5">
        <div className="flex flex-col gap-1.5 pr-8 max-sm:pr-14">
          <FlowTitle>Your video is ready</FlowTitle>
          <FlowDescription>
            It is saved in Your videos, next to your designs.
          </FlowDescription>
        </div>
        <VideoResult video={view.video} onMakeAnother={props.onMakeAnother} />
        <Footer>
          {/* A suspect clip's note already offers it, beside the reason. */}
          {view.video.fidelity === "suspect" ? null : (
            <Button
              type="button"
              variant="secondary"
              onClick={props.onMakeAnother}
              className={FOOTER_BUTTON}
            >
              Make another
            </Button>
          )}
          <Button
            type="button"
            onClick={props.onClose}
            className={FOOTER_BUTTON}
          >
            Done
          </Button>
        </Footer>
      </div>
    );
  }

  return <FailedStep {...props} error={view.error} />;
}

const FAILED_DESCRIPTION: Record<FailureRemedy, string> = {
  same: "Try again as it is, or change the photo or words first.",
  change: "Change the photo or words, then try again.",
  contact: "Change the contact on the end card, or leave it out.",
  none: "There is nothing to try again from here.",
};

function FailedStep(props: MakeVideoViewProps & { error: string }) {
  const remedy = failureRemedy(props.error);
  const rateLimited = (props.rateLimitSeconds ?? null) !== null;
  const sameBody = remedy === "same" && props.canRetrySame && props.onRetrySame;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-1.5 pr-8 max-sm:pr-14">
        <FlowTitle>This video did not work out</FlowTitle>
        <FlowDescription>{FAILED_DESCRIPTION[remedy]}</FlowDescription>
      </div>
      <p
        role="alert"
        className="flex items-start gap-2 rounded-lg border-l-[3px] bg-[var(--status-error-bg)] px-4 py-3 text-[14px] text-foreground"
        style={{ borderLeftColor: "var(--status-error-fg)" }}
        data-video-failure
      >
        <TriangleAlert
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-[var(--status-error-fg)]"
        />
        {props.error}
      </p>
      {sameBody && rateLimited ? (
        <p className="text-[12px] text-[var(--text-secondary)]" data-rate-limit>
          {rateLimitReason("product")}{" "}
          {rateLimitWhen(props.rateLimitSeconds ?? 0)}
        </p>
      ) : null}
      <Footer>
        <Button
          type="button"
          variant="secondary"
          onClick={props.onClose}
          className={FOOTER_BUTTON}
        >
          Close
        </Button>
        {sameBody ? (
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={props.onTryAgain}
              disabled={props.retrying}
              className={FOOTER_BUTTON}
            >
              Change something
            </Button>
            <Button
              type="button"
              onClick={props.onRetrySame}
              loading={props.retrying}
              loadingText="Starting…"
              disabled={rateLimited}
              className={FOOTER_BUTTON}
            >
              Try again
            </Button>
          </>
        ) : remedy === "none" ? null : (
          <Button
            type="button"
            onClick={props.onTryAgain}
            className={FOOTER_BUTTON}
          >
            {remedy === "contact"
              ? "Change the contact"
              : remedy === "change"
                ? "Change and try again"
                : "Try again"}
          </Button>
        )}
      </Footer>
    </div>
  );
}
