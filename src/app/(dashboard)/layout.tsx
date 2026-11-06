import { PostHogIdentify } from "@/components/analytics/posthog-identify";
import { DashboardShell } from "@/components/layout/dashboard-shell";
import { GenerationWatcher } from "@/components/layout/generation-watcher";
import { VerifyEmailBanner } from "@/components/layout/verify-email-banner";
import { KoVideoFlagProvider } from "@/components/video/flag-provider";
import { requireOpenWorkspace } from "@/lib/auth/require-open-workspace";
import { getWorkspacesForUser } from "@/lib/db/queries";

/* The verify-email banner's resend action sends mail and runs in this
   segment, so the budget has to be declared here — see
   src/lib/mail-route-config.test.ts. */
export const maxDuration = 60;

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { dbUser, workspace, role } = await requireOpenWorkspace();
  const memberships = await getWorkspacesForUser(dbUser.id);

  const user = {
    firstName: dbUser.firstName,
    lastName: dbUser.lastName,
    email: dbUser.email,
    avatarUrl: dbUser.avatarUrl,
  };

  /* Video jobs move on only while something polls them, so their poller
     sits above every dashboard page rather than inside the studio. */
  return (
    <KoVideoFlagProvider>
      <DashboardShell
        user={user}
        workspace={{
          id: workspace.id,
          name: workspace.name,
          logoUrl: workspace.logoUrl,
          role,
        }}
        memberships={memberships.map((m) => ({
          id: m.workspace.id,
          name: m.workspace.name,
          logoUrl: m.workspace.logoUrl,
          role: m.role,
        }))}
      >
        <PostHogIdentify userId={dbUser.id} />
        <GenerationWatcher />
        {!dbUser.emailVerifiedAt && <VerifyEmailBanner />}
        {children}
      </DashboardShell>
    </KoVideoFlagProvider>
  );
}
