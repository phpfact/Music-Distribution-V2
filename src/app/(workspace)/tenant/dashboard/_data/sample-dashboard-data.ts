/**
 * Deterministic, internally consistent sample demonstration data for the Tenant
 * Panel Bento Dashboard (.vibe/memory/tenant-dashboard.md).
 *
 * Every KPI card, chart series, status indicator, and activity row derives from
 * this module so percentages, totals, and trends stay strictly aligned across
 * widgets without backend/DB queries or non-deterministic render randomness.
 */

export type SampleStorageOverview = {
  capacityGb: number;
  usedGb: number;
  remainingGb: number;
  utilizationPercent: number;
  totalFiles: number;
  monthlyGrowthPercent: number;
  healthScore: number;
};

export const SAMPLE_STORAGE_OVERVIEW: SampleStorageOverview = {
  capacityGb: 500,
  usedGb: 325,
  remainingGb: 175,
  utilizationPercent: 65,
  totalFiles: 14820,
  monthlyGrowthPercent: 5.2,
  healthScore: 99.9,
};

export type StorageTrendPoint = {
  label: string;
  usedGb: number;
  capacityGb: number;
  filesCount: number;
};

/** 7-month storage trajectory ending cleanly at 325 GB / 500 GB (65%). */
export const SAMPLE_STORAGE_TREND: readonly StorageTrendPoint[] = [
  { label: "Jun", usedGb: 190, capacityGb: 500, filesCount: 8410 },
  { label: "Jul", usedGb: 218, capacityGb: 500, filesCount: 9640 },
  { label: "Aug", usedGb: 242, capacityGb: 500, filesCount: 10890 },
  { label: "Sep", usedGb: 268, capacityGb: 500, filesCount: 12050 },
  { label: "Oct", usedGb: 290, capacityGb: 500, filesCount: 13120 },
  { label: "Nov", usedGb: 309, capacityGb: 500, filesCount: 14090 },
  { label: "Dec", usedGb: 325, capacityGb: 500, filesCount: 14820 },
];

export type SampleUserAnalytics = {
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  newUsers: number;
  activePercent: number;
  inactivePercent: number;
  growthPercent: number;
};

export const SAMPLE_USER_ANALYTICS: SampleUserAnalytics = {
  totalUsers: 1248,
  activeUsers: 1092,
  inactiveUsers: 156,
  newUsers: 94,
  activePercent: 87.5,
  inactivePercent: 12.5,
  growthPercent: 8.4,
};

export type SampleDomainAndNotificationSummary = {
  totalDomains: number;
  activeDomains: number;
  pendingDomains: number;
  activeDomainPercent: number;
  totalNotifications: number;
  deliveryRatePercent: number;
  unreadNotifications: number;
};

export const SAMPLE_DOMAIN_NOTIFICATION_SUMMARY: SampleDomainAndNotificationSummary = {
  totalDomains: 12,
  activeDomains: 10,
  pendingDomains: 2,
  activeDomainPercent: 83.3,
  totalNotifications: 1420,
  deliveryRatePercent: 99.2,
  unreadNotifications: 4,
};

export type ActivityTrendPoint = {
  dateLabel: string;
  logins: number;
  fileUploads: number;
  fileDownloads: number;
  configUpdates: number;
};

/** 7-day multi-series activity trend (generic SaaS core events). */
export const SAMPLE_PLATFORM_ACTIVITY_TREND: readonly ActivityTrendPoint[] = [
  { dateLabel: "Dec 02", logins: 312, fileUploads: 148, fileDownloads: 224, configUpdates: 28 },
  { dateLabel: "Dec 03", logins: 348, fileUploads: 172, fileDownloads: 256, configUpdates: 34 },
  { dateLabel: "Dec 04", logins: 329, fileUploads: 164, fileDownloads: 238, configUpdates: 26 },
  { dateLabel: "Dec 05", logins: 394, fileUploads: 210, fileDownloads: 295, configUpdates: 41 },
  { dateLabel: "Dec 06", logins: 372, fileUploads: 196, fileDownloads: 274, configUpdates: 35 },
  { dateLabel: "Dec 07", logins: 418, fileUploads: 228, fileDownloads: 312, configUpdates: 46 },
  { dateLabel: "Dec 08", logins: 446, fileUploads: 245, fileDownloads: 334, configUpdates: 52 },
];

export type MonthlyActivityBarPoint = {
  month: string;
  logins: number;
  fileOperations: number;
  workspaceChanges: number;
  totalEvents: number;
};

export const SAMPLE_MONTHLY_ACTIVITY: readonly MonthlyActivityBarPoint[] = [
  { month: "Jul", logins: 5420, fileOperations: 3180, workspaceChanges: 640, totalEvents: 9240 },
  { month: "Aug", logins: 5890, fileOperations: 3540, workspaceChanges: 710, totalEvents: 10140 },
  { month: "Sep", logins: 6340, fileOperations: 3910, workspaceChanges: 790, totalEvents: 11040 },
  { month: "Oct", logins: 6910, fileOperations: 4320, workspaceChanges: 850, totalEvents: 12080 },
  { month: "Nov", logins: 7480, fileOperations: 4760, workspaceChanges: 920, totalEvents: 13160 },
  { month: "Dec", logins: 8120, fileOperations: 5240, workspaceChanges: 980, totalEvents: 14340 },
];

export type RecentActivityRecord = {
  id: string;
  activity: string;
  category: "Authentication" | "Storage" | "Domains" | "Users" | "Notifications" | "Settings";
  performedBy: string;
  dateTime: string;
  status: "Success" | "Completed" | "Verified" | "Active" | "Delivered" | "Applied";
  tone: "success" | "info" | "neutral";
};

export const SAMPLE_RECENT_ACTIVITIES: readonly RecentActivityRecord[] = [
  {
    id: "act-1",
    activity: "User logged in",
    category: "Authentication",
    performedBy: "Alex Morgan",
    dateTime: "08 Dec 2026, 14:42",
    status: "Success",
    tone: "success",
  },
  {
    id: "act-2",
    activity: "File uploaded",
    category: "Storage",
    performedBy: "Priya Nair",
    dateTime: "08 Dec 2026, 14:15",
    status: "Completed",
    tone: "info",
  },
  {
    id: "act-3",
    activity: "Domain updated",
    category: "Domains",
    performedBy: "Rohan Mehta",
    dateTime: "08 Dec 2026, 13:50",
    status: "Verified",
    tone: "success",
  },
  {
    id: "act-4",
    activity: "User created",
    category: "Users",
    performedBy: "Workspace Admin",
    dateTime: "08 Dec 2026, 12:30",
    status: "Active",
    tone: "success",
  },
  {
    id: "act-5",
    activity: "Notification sent",
    category: "Notifications",
    performedBy: "Alert Engine",
    dateTime: "08 Dec 2026, 11:10",
    status: "Delivered",
    tone: "info",
  },
  {
    id: "act-6",
    activity: "Platform settings updated",
    category: "Settings",
    performedBy: "Alex Morgan",
    dateTime: "08 Dec 2026, 09:45",
    status: "Applied",
    tone: "neutral",
  },
];

export type SampleNotificationItem = {
  id: string;
  title: string;
  detail: string;
  timeAgo: string;
  unread: boolean;
  tone: "info" | "success" | "warning";
};

export const SAMPLE_RECENT_NOTIFICATIONS: readonly SampleNotificationItem[] = [
  {
    id: "notif-1",
    title: "Custom domain SSL renewed",
    detail: "portal.workspace-edge.io certificate auto-verified for 90 days.",
    timeAgo: "18m ago",
    unread: true,
    tone: "success",
  },
  {
    id: "notif-2",
    title: "Storage utilization at 65%",
    detail: "Isolated tenant workspace bucket is healthy with 175 GB free.",
    timeAgo: "1h ago",
    unread: true,
    tone: "info",
  },
  {
    id: "notif-3",
    title: "New team member onboarded",
    detail: "Priya Nair activated 2FA and accepted workspace role.",
    timeAgo: "3h ago",
    unread: false,
    tone: "success",
  },
  {
    id: "notif-4",
    title: "Security policy audit completed",
    detail: "Zero anomalous sign-in attempts across 1,248 workspace accounts.",
    timeAgo: "6h ago",
    unread: false,
    tone: "warning",
  },
];

export type DomainHealthIndicator = {
  id: string;
  label: string;
  status: string;
  dotColorVar: string;
};

export const SAMPLE_DOMAIN_STORAGE_INDICATORS: readonly DomainHealthIndicator[] = [
  { id: "ind-1", label: "Active domains", status: "10 / 12 verified", dotColorVar: "var(--storage-images)" },
  { id: "ind-2", label: "Bucket isolation", status: "Strict IAM", dotColorVar: "var(--success)" },
  { id: "ind-3", label: "SSL & DNS routing", status: "Healthy", dotColorVar: "var(--storage-videos)" },
];
