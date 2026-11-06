import { koVideoEnabled } from "@/lib/video/flag";
import { KoVideoProvider } from "./flag-context";
import { VideoJobsProvider } from "./jobs-context";
import { monthlyVideoLimit } from "./monthly-limit";

/**
 * Server component. Reads FEATURE_KO_VIDEO and the monthly allowance and
 * hands both down, with the one poller that keeps this browser's video jobs
 * moving on every dashboard page. Off, the poller is inert and every video
 * entry point renders nothing.
 */
export function KoVideoFlagProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <KoVideoProvider
      enabled={koVideoEnabled()}
      monthlyLimit={monthlyVideoLimit()}
    >
      <VideoJobsProvider>{children}</VideoJobsProvider>
    </KoVideoProvider>
  );
}
