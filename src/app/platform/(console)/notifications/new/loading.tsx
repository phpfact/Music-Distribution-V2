import { Skeleton } from "@/components/ui/skeleton";

/**
 * Description: Loading skeleton for the Create Notification composer.
 * Input: None.
 * Output: Accessible themed loading skeleton.
 * Use case: Next.js route streaming for /platform/notifications/new.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export default function CreatePlatformNotificationLoading() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-64 w-full rounded-xl" />
      <Skeleton className="h-72 w-full rounded-xl" />
    </div>
  );
}
