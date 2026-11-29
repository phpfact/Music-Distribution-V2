import { Skeleton } from "@/components/ui/skeleton";

/**
 * Description: Skeleton fallback while Notification Settings load on the server.
 * Input: None.
 * Output: Accessible themed loading skeleton.
 * Use case: Next.js route streaming for /platform/settings/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default function PlatformNotificationSettingsLoading() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
