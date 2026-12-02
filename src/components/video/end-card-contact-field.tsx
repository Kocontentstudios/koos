"use client";

import { RotateCw, TriangleAlert } from "lucide-react";
import { type Ref, useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { VIDEO_LIMITS } from "@/lib/video/contract";
import {
  CONTACT_FIELD,
  type EndCardPreview,
  endCardPreview,
} from "./end-card-contact";
import type { BrandContactsState } from "./use-brand-contacts";

export interface EndCardContactFieldProps {
  contacts: BrandContactsState;
  value: string;
  noContact: boolean;
  /** The route's refusal of this value, or the job's: said beside it. */
  error: string | null;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  onNoContact: (noContact: boolean) => void;
  onRetry: () => void;
}

const LABEL =
  "text-[12px] font-semibold uppercase tracking-wider text-[var(--text-muted)]";
const MAX_SUGGESTIONS = 3;

function hintFor(
  contacts: BrandContactsState,
  value: string,
  noContact: boolean,
): string {
  if (noContact) {
    return "Untick No contact to print one on the end card.";
  }
  if (contacts.status === "error") {
    return "We could not load your brand profile's contacts. Type one, or leave it empty for none.";
  }
  if (contacts.status === "ready" && contacts.contacts.length === 0) {
    return "Your brand profile has no phone number, handle or website. Type one, or leave it empty for none.";
  }
  const fromProfile =
    contacts.status === "ready" &&
    contacts.contacts.some((c) => c.value === value.trim());
  return fromProfile
    ? "From your brand profile. Printed exactly as written: edit it if it is not where buyers should reach you."
    : "Printed exactly as written: one phone number, @handle, email or web address.";
}

/**
 * "Contact on the end card" (rubric Addendum F): prefilled from the brand
 * profile, editable, with "No contact" one tap away. A preview shows the
 * end card's two lines, and the route's refusal sits under the field it is
 * about.
 */
export function EndCardContactField({
  contacts,
  value,
  noContact,
  error,
  disabled = false,
  inputRef,
  onChange,
  onNoContact,
  onRetry,
}: EndCardContactFieldProps) {
  const inputId = useId();
  const hintId = useId();
  const previewId = useId();
  const errorId = useId();
  const noneId = useId();
  const loading = contacts.status === "loading";
  const preview = endCardPreview(value, noContact);
  const suggestions =
    contacts.status === "ready" && !noContact
      ? contacts.contacts
          .filter((c) => c.value !== value.trim())
          .slice(0, MAX_SUGGESTIONS)
      : [];
  const describedBy = [
    error ? errorId : null,
    loading ? null : previewId,
    hintId,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-end-card-contact>
      <label htmlFor={inputId} className={LABEL}>
        {CONTACT_FIELD}
      </label>

      {loading ? (
        <div role="status" className="flex flex-col gap-1.5">
          <Skeleton className="h-11 w-full rounded-[10px]" />
          <span className="sr-only">Loading your brand's contacts…</span>
        </div>
      ) : (
        <Input
          id={inputId}
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={noContact}
          readOnly={disabled}
          maxLength={VIDEO_LIMITS.endCardContactChars}
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. WhatsApp 0809 111 2222"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className="h-11 rounded-[10px] px-3.5 text-[14px] aria-invalid:ring-0 md:text-[14px] dark:aria-invalid:ring-0"
          /* Inline: globals.css sets `* { border-color }` unlayered, so the
             error border utility would lose. */
          style={error ? { borderColor: "var(--status-error-fg)" } : undefined}
          data-contact-input
        />
      )}

      {error ? (
        <p
          id={errorId}
          role="alert"
          className="flex items-start gap-1.5 text-[12px] text-[var(--status-error-fg)]"
          data-contact-error
        >
          <TriangleAlert
            aria-hidden="true"
            className="mt-px size-3.5 shrink-0"
          />
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <p id={hintId} className="text-[12px] text-[var(--text-muted)]">
          {loading
            ? "Reading your brand profile…"
            : hintFor(contacts, value, noContact)}
        </p>
        {contacts.status === "error" ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onRetry}
            loading={contacts.retrying}
            loadingText="Retrying…"
            className="max-sm:h-11 max-sm:px-3"
          >
            <RotateCw aria-hidden="true" />
            Retry
          </Button>
        ) : null}
      </div>
      {loading ? null : (
        <EndCardPreviewLines id={previewId} preview={preview} />
      )}

      {suggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[12px] text-[var(--text-secondary)]">
            Also on your profile:
          </span>
          {suggestions.map((c) => (
            <Button
              key={c.value}
              type="button"
              variant="secondary"
              size="xs"
              disabled={disabled}
              onClick={() => onChange(c.value)}
              aria-label={`Use ${c.value}`}
              className="max-w-full rounded-full px-2.5 max-sm:h-11"
              data-contact-suggestion
            >
              <span className="truncate">{c.value}</span>
            </Button>
          ))}
        </div>
      ) : null}

      <label
        htmlFor={noneId}
        className={cn(
          "flex min-h-11 cursor-pointer items-center gap-2 self-start text-[13px] text-foreground sm:min-h-8",
          disabled && "cursor-not-allowed opacity-60",
        )}
        data-no-contact
      >
        <input
          id={noneId}
          type="checkbox"
          checked={noContact}
          disabled={disabled}
          onChange={(e) => onNoContact(e.target.checked)}
          className="size-4 accent-[var(--primary)]"
        />
        No contact on the end card
      </label>
    </div>
  );
}

/* Drawn like the end card itself, the call to action's pill with the contact
   under it, so the owner sees where the contact goes. No preview while the
   profile loads: "no contact" then would be an empty state shown while
   loading. */
function EndCardPreviewLines({
  id,
  preview,
}: {
  id: string;
  preview: EndCardPreview;
}) {
  return (
    <div
      id={id}
      className="flex min-w-0 flex-col gap-1.5 text-[12px] text-[var(--text-secondary)]"
      data-contact-preview
    >
      <span>How the end card reads:</span>
      <div className="flex min-w-0 flex-col items-center gap-1 rounded-[10px] border px-3 py-2.5 text-center">
        <span
          className="max-w-full rounded-full bg-primary-fill px-3 py-0.5 text-[13px] font-semibold break-words text-primary-foreground"
          data-preview-cta
        >
          {preview.cta}
        </span>
        {preview.contact ? (
          <span
            className="max-w-full text-[13px] break-words text-foreground"
            data-preview-contact
          >
            {preview.contact}
          </span>
        ) : (
          <span className="text-[var(--text-muted)]" data-preview-none>
            Nothing under the call to action.
          </span>
        )}
      </div>
      <span className="text-[var(--text-muted)]">
        Your video writes its own call to action in place of "{preview.cta}".
      </span>
    </div>
  );
}
