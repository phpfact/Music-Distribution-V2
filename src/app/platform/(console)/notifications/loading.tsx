import { Skeleton } from "@/components/ui/skeleton";

/**
 * Description: Loading skeleton for Notification History directory.
 * Input: None.
 * Output: Accessible themed loading skeleton.
 * Use case: Next.js route streaming for /platform/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default function PlatformNotificationsLoading() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-56" />
      </div>
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="h-80 w-full rounded-xl" />
    </div>
  );
}
