import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesignImageUpload } from "@/components/design/directions/use-design-image-upload";
import {
  VIDEO_FAILURE_COPY,
  VIDEO_LIMITS,
  type VideoBrandContact,
} from "@/lib/video/contract";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const upload = vi.hoisted(() => ({
  state: { status: "idle", rejection: null } as DesignImageUpload,
}));
vi.mock("@/components/design/directions/use-design-image-upload", () => ({
  useDesignImageUpload: () => ({
    state: upload.state,
    select: vi.fn(),
    retry: vi.fn(),
    clear: vi.fn(),
  }),
}));

import { BRAND, json, VideoOn } from "./fixtures";
import { MakeVideoDialog } from "./make-video-dialog";

type Answer = () => Response | Promise<Response>;
let contactsAnswer: Answer;
let generate: Answer;
let jobAnswer: Answer;
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  if (url.startsWith("/api/video/brand-contacts?")) return contactsAnswer();
  if (url === "/api/video/generate") return generate();
  if (url.startsWith("/api/jobs/")) return jobAnswer();
  throw new Error(`unexpected ${url}`);
});

const PROFILE: VideoBrandContact[] = [
  { channel: "web", value: "zoborepublic.ng" },
  { channel: "instagram", value: "@zoborepublic" },
  { channel: "whatsapp", value: "WhatsApp 0809 111 2222" },
];
const TOO_LONG =
  'Contact on the end card "Call/WhatsApp +234 809 111 2222" is too long for one line of the end card in this format. Shorten it, for example to the number or handle alone.';

function Harness() {
  const [open, setOpen] = useState(true);
  return (
    <VideoOn monthlyLimit={20}>
      <MakeVideoDialog
        brandId={BRAND}
        open={open}
        onOpenChange={setOpen}
        initialPrompt="Zobo, chilled, in 50cl bottles"
      />
    </VideoOn>
  );
}

function setup() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(<Harness />);
  return user;
}

const field = () => screen.getByLabelText("Contact on the end card");
const noneBox = () =>
  screen.getByRole("checkbox", { name: "No contact on the end card" });
const makeButton = () => screen.getByRole("button", { name: /make video/i });
const preview = () => document.querySelector("[data-contact-preview]");
const previewLines = () => ({
  cta: preview()?.querySelector("[data-preview-cta]")?.textContent ?? null,
  contact:
    preview()?.querySelector("[data-preview-contact]")?.textContent ?? null,
  none: preview()?.querySelector("[data-preview-none]") != null,
});
const CTA_ONLY = { cta: "Order now", contact: null, none: true };
const sentBodies = () =>
  fetchMock.mock.calls
    .filter(([u]) => u === "/api/video/generate")
    .map(([, init]) => JSON.parse(String(init?.body)));

async function loaded() {
  return screen.findByLabelText("Contact on the end card");
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  upload.state = { status: "idle", rejection: null };
  contactsAnswer = () => json({ contacts: PROFILE });
  generate = () => json({ jobId: "j1", videoId: "v1" }, { status: 202 });
  jobAnswer = () => json({ status: "running", progress: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Contact on the end card: prefill", () => {
  it("prefills WhatsApp first from the brand profile and sends it", async () => {
    const user = setup();
    expect(await loaded()).toHaveValue("WhatsApp 0809 111 2222");
    expect(previewLines()).toEqual({
      cta: "Order now",
      contact: "WhatsApp 0809 111 2222",
      none: false,
    });
    expect(
      screen.getByText(/From your brand profile\. Printed exactly as written/),
    ).toBeInTheDocument();
    await user.click(makeButton());
    expect(sentBodies()[0].endCardContact).toBe("WhatsApp 0809 111 2222");
  });

  it("asks the profile for this brand's contacts only", async () => {
    setup();
    await loaded();
    expect(
      fetchMock.mock.calls.filter(([u]) =>
        u.startsWith("/api/video/brand-contacts?"),
      ),
    ).toEqual([[`/api/video/brand-contacts?brandId=${BRAND}`]]);
  });

  it("holds the button while the profile is read, and says why", async () => {
    let release: (res: Response) => void = () => {};
    contactsAnswer = () =>
      new Promise<Response>((resolve) => {
        release = resolve;
      });
    setup();
    await screen.findByRole("dialog");
    const status = await screen.findByText("Loading your brand's contacts…");
    expect(status.closest("[role=status]")).not.toBeNull();
    expect(makeButton()).toBeDisabled();
    expect(
      screen.getByText(
        "Reading your brand profile for the end card's contact.",
      ),
    ).toBeInTheDocument();
    expect(preview()).toBeNull();
    expect(
      screen.queryByText(/and no contact|Nothing under the call to action/),
    ).toBeNull();
    await act(async () => release(json({ contacts: PROFILE })));
    expect(await loaded()).toHaveValue("WhatsApp 0809 111 2222");
    expect(makeButton()).toBeEnabled();
  });

  it("offers the profile's other contacts as one-tap swaps", async () => {
    const user = setup();
    await loaded();
    await user.click(screen.getByRole("button", { name: "Use @zoborepublic" }));
    expect(field()).toHaveValue("@zoborepublic");
    await user.click(makeButton());
    expect(sentBodies()[0].endCardContact).toBe("@zoborepublic");
  });

  it("an empty profile leaves the field empty, says so, and sends none", async () => {
    contactsAnswer = () => json({ contacts: [] });
    const user = setup();
    expect(await loaded()).toHaveValue("");
    expect(
      screen.getByText(
        /Your brand profile has no phone number, handle or website/,
      ),
    ).toBeInTheDocument();
    expect(previewLines()).toEqual(CTA_ONLY);
    await user.click(makeButton());
    expect(sentBodies()[0]).not.toHaveProperty("endCardContact");
  });

  it("a failed profile read is said, with a retry, and never blocks", async () => {
    contactsAnswer = () => json({ error: "x" }, { status: 500 });
    const user = setup();
    expect(await loaded()).toHaveValue("");
    expect(
      screen.getByText(/We could not load your brand profile's contacts/),
    ).toBeInTheDocument();
    expect(makeButton()).toBeEnabled();
    contactsAnswer = () => json({ contacts: PROFILE });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await vi.waitFor(() =>
      expect(field()).toHaveValue("WhatsApp 0809 111 2222"),
    );
  });
});

describe("Contact on the end card: edit and none", () => {
  it("sends what the owner typed, ends trimmed", async () => {
    const user = setup();
    await loaded();
    await user.clear(field());
    await user.type(field(), "  Call 0703 555 1234 ");
    expect(previewLines()).toEqual({
      cta: "Order now",
      contact: "Call 0703 555 1234",
      none: false,
    });
    await user.click(makeButton());
    expect(sentBodies()[0].endCardContact).toBe("Call 0703 555 1234");
  });

  it("a late profile read never overwrites what the owner typed", async () => {
    contactsAnswer = () => json({ error: "x" }, { status: 500 });
    const user = setup();
    await loaded();
    await user.type(field(), "@mine");
    contactsAnswer = () => json({ contacts: PROFILE });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("button", { name: "Use @zoborepublic" });
    expect(field()).toHaveValue("@mine");
  });

  it("holds the field to the contract's length", async () => {
    setup();
    expect(await loaded()).toHaveAttribute(
      "maxlength",
      String(VIDEO_LIMITS.endCardContactChars),
    );
  });

  it("the call to action keeps the pill and the contact goes under it, even when long", async () => {
    const user = setup();
    await loaded();
    await user.clear(field());
    await user.type(field(), "WhatsApp +234 803 555 0142");
    expect(previewLines()).toEqual({
      cta: "Order now",
      contact: "WhatsApp +234 803 555 0142",
      none: false,
    });
    expect(preview()?.textContent).not.toContain("·");
  });

  it("No contact sends none and says the end card will show none", async () => {
    const user = setup();
    await loaded();
    await user.click(noneBox());
    expect(field()).toBeDisabled();
    expect(
      screen.getByText("Untick No contact to print one on the end card."),
    ).toBeInTheDocument();
    expect(field()).toHaveValue("WhatsApp 0809 111 2222");
    expect(previewLines()).toEqual(CTA_ONLY);
    expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    await user.click(makeButton());
    expect(sentBodies()[0]).not.toHaveProperty("endCardContact");
  });

  it("unticking No contact brings back what was there", async () => {
    const user = setup();
    await loaded();
    await user.click(noneBox());
    await user.click(noneBox());
    expect(field()).toBeEnabled();
    await user.click(makeButton());
    expect(sentBodies()[0].endCardContact).toBe("WhatsApp 0809 111 2222");
  });
});

describe("Contact on the end card: the route's refusal", () => {
  beforeEach(() => {
    generate = () =>
      json({ error: TOO_LONG, code: "invalid" }, { status: 400 });
  });

  it("shows the refusal under the field, tied to it, and focuses it", async () => {
    const user = setup();
    await loaded();
    await user.clear(field());
    await user.type(field(), "Call/WhatsApp +234 809 111 2222");
    await user.click(makeButton());
    const refusal = await screen.findByText(TOO_LONG);
    expect(refusal).toHaveAttribute("role", "alert");
    expect(refusal.closest("[data-end-card-contact]")).not.toBeNull();
    expect(field()).toHaveAttribute("aria-invalid", "true");
    expect(field().getAttribute("aria-describedby")).toContain(refusal.id);
    await vi.waitFor(() => expect(field()).toHaveFocus());
    expect(document.querySelector("[data-start-error]")).toBeNull();
    expect(screen.getByRole("heading", { name: "Make a video" })).toBeVisible();
  });

  it("editing the contact clears the refusal", async () => {
    const user = setup();
    await loaded();
    await user.click(makeButton());
    await screen.findByText(TOO_LONG);
    await user.type(field(), "x");
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    expect(field()).not.toHaveAttribute("aria-invalid");
  });

  it("choosing another format clears it: the fit is measured per format", async () => {
    const user = setup();
    await loaded();
    await user.click(makeButton());
    await screen.findByText(TOO_LONG);
    await user.click(screen.getByRole("radio", { name: /YouTube\/landscape/ }));
    expect(screen.queryByText(TOO_LONG)).toBeNull();
  });

  it("No contact clears it, and the next start goes through", async () => {
    const user = setup();
    await loaded();
    await user.click(makeButton());
    await screen.findByText(TOO_LONG);
    await user.click(noneBox());
    expect(screen.queryByText(TOO_LONG)).toBeNull();
    generate = () => json({ jobId: "j1", videoId: "v1" }, { status: 202 });
    await user.click(makeButton());
    expect(
      await screen.findByRole("heading", { name: "Making your video" }),
    ).toBeInTheDocument();
    expect(sentBodies()[1]).not.toHaveProperty("endCardContact");
  });

  it("any other 400 text stays house copy, away from the field", async () => {
    generate = () =>
      json(
        { error: 'kind must be "product" or "slideshow".', code: "invalid" },
        { status: 400 },
      );
    const user = setup();
    await loaded();
    await user.click(makeButton());
    const alert = await screen.findByText(
      "Add a product photo or a few words about what you are selling.",
    );
    expect(alert.closest("[data-end-card-contact]")).toBeNull();
    expect(screen.queryByText(/kind must be/)).toBeNull();
    expect(field()).not.toHaveAttribute("aria-invalid");
  });

  it("a refusal that is not one plain sentence is never shown", async () => {
    generate = () =>
      json(
        {
          error: "Contact on the end card <script>alert(1)</script>",
          code: "invalid",
        },
        { status: 400 },
      );
    const user = setup();
    await loaded();
    await user.click(makeButton());
    await screen.findByText(
      "Add a product photo or a few words about what you are selling.",
    );
    expect(screen.queryByText(/script/)).toBeNull();
  });
});

describe("Contact on the end card: the job's refusal", () => {
  it("a job that fails on the contact sends the owner back to the field", async () => {
    jobAnswer = () =>
      json({ status: "failed", error: VIDEO_FAILURE_COPY.contact });
    const user = setup();
    await loaded();
    await user.click(makeButton());
    await screen.findByText(VIDEO_FAILURE_COPY.contact);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Change the contact" }),
    );
    const refusal = await screen.findByText(VIDEO_FAILURE_COPY.contact);
    expect(refusal.closest("[data-end-card-contact]")).not.toBeNull();
    expect(field()).toHaveAttribute("aria-invalid", "true");
    await vi.waitFor(() => expect(field()).toHaveFocus());
  });
});
