"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VideoBrandContact } from "@/lib/video/contract";
import { fetchBrandContacts } from "./api";
import { rankContacts } from "./end-card-contact";

export type BrandContactsState =
  | { status: "loading" }
  | { status: "error"; retrying: boolean }
  | { status: "ready"; contacts: VideoBrandContact[] };

/**
 * The brand profile's contacts, best first, read once per brand while
 * `active`. Loading, error and ready (possibly empty) are distinct: an
 * empty field shown while the read is on its way would tell the owner the
 * profile has none.
 */
export function useBrandContacts(
  brandId: string,
  active: boolean,
): { state: BrandContactsState; retry: () => void } {
  const [state, setState] = useState<BrandContactsState>({
    status: "loading",
  });
  const attempt = useRef(0);
  const loadedFor = useRef<string | null>(null);

  const load = useCallback(async () => {
    const current = ++attempt.current;
    const outcome = await fetchBrandContacts(brandId);
    if (current !== attempt.current) return;
    if (outcome.ok) {
      loadedFor.current = brandId;
      setState({ status: "ready", contacts: rankContacts(outcome.contacts) });
    } else {
      setState({ status: "error", retrying: false });
    }
  }, [brandId]);

  useEffect(() => {
    if (!active || loadedFor.current === brandId) return;
    setState({ status: "loading" });
    void load();
  }, [active, brandId, load]);

  const retry = useCallback(() => {
    setState((s) => (s.status === "error" ? { ...s, retrying: true } : s));
    void load();
  }, [load]);

  return { state, retry };
}
