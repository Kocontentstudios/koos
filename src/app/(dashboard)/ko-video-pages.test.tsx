import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useKoVideo } from "@/components/video/flag-context";
import { useVideoJobs } from "@/components/video/jobs-context";

/* FEATURE_KO_VIDEO is read on the server and handed down by the dashboard
   layout, which also mounts the one poller that moves video jobs on. A
   provider mounted nowhere would leave every entry point hidden with the
   flag on, so the layout itself is checked. */

const seen = vi.hoisted(() => ({
  enabled: null as boolean | null,
  limit: null as number | null,
  jobs: null as boolean | null,
}));

function Probe() {
  const flag = useKoVideo();
  seen.enabled = flag.enabled;
  seen.limit = flag.monthlyLimit;
  seen.jobs = useVideoJobs().enabled;
  return <p>page</p>;
}

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/require-open-workspace", () => ({
  requireOpenWorkspace: vi.fn(async () => ({
    dbUser: {
      id: "user-1",
      firstName: "Ada",
      lastName: "O",
      email: "a@example.com",
      avatarUrl: null,
      emailVerifiedAt: new Date(),
    },
    workspace: { id: "ws-1", name: "Loom", logoUrl: null },
    role: "owner",
  })),
}));
vi.mock("@/lib/db/queries", () => ({
  getWorkspacesForUser: vi.fn(async () => []),
}));
vi.mock("@/components/layout/dashboard-shell", () => ({
  DashboardShell: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("@/components/analytics/posthog-identify", () => ({
  PostHogIdentify: () => null,
}));
vi.mock("@/components/layout/generation-watcher", () => ({
  GenerationWatcher: () => null,
}));
vi.mock("@/components/layout/verify-email-banner", () => ({
  VerifyEmailBanner: () => null,
}));

import DashboardLayout from "./layout";

afterEach(() => vi.unstubAllEnvs());

async function renderLayout() {
  render(await DashboardLayout({ children: <Probe /> }));
  expect(screen.getByText("page")).toBeInTheDocument();
}

describe.each([
  ["1", true],
  ["yes", true],
  ["", false],
  ["0", false],
])("FEATURE_KO_VIDEO=%j", (value, on) => {
  it(`reaches every dashboard page as ${on}`, async () => {
    vi.stubEnv("FEATURE_KO_VIDEO", value);
    await renderLayout();
    expect(seen.enabled).toBe(on);
    expect(seen.jobs).toBe(on);
  });
});

it("hands down the workspace's monthly allowance for the cost line", async () => {
  vi.stubEnv("FEATURE_KO_VIDEO", "1");
  vi.stubEnv("VIDEO_GENERATION_MONTHLY_QUOTA", "8");
  await renderLayout();
  expect(seen.limit).toBe(8);
});
