/**
 * Client-safe rules, categories, and formatting helpers for Tenant Storage Usage & Analytics.
 *
 * No `server-only`, no `node:` imports, and no database access so both server services
 * and client UI components share the exact same category definitions and math.
 */

export const BYTES_PER_GB = 1024 * 1024 * 1024;

export const UPLOADED_FILE_CATEGORIES = [
  "videos",
  "audio",
  "images",
  "documents",
  "other_files",
] as const;

export const DATABASE_BACKUP_CATEGORIES = ["database_backups"] as const;

export const ALL_STORAGE_CATEGORIES = [
  ...UPLOADED_FILE_CATEGORIES,
  ...DATABASE_BACKUP_CATEGORIES,
] as const;

export type StorageCategoryKey = (typeof ALL_STORAGE_CATEGORIES)[number];
export type StorageCategoryGroup = "uploaded_files" | "database_backups";
export type StorageSourceKey =
  | "uploaded_file"
  | "support_attachment"
  | "profile_image"
  | "release_asset"
  | "database_backup";

export type StorageCategoryMeta = {
  readonly key: StorageCategoryKey;
  readonly label: string;
  readonly group: StorageCategoryGroup;
  readonly description: string;
  /** CSS color token for visual breakdowns (theme-aware via Tailwind/CSS vars). */
  readonly colorVar: string;
};

export const STORAGE_CATEGORY_META: Readonly<Record<StorageCategoryKey, StorageCategoryMeta>> = {
  videos: {
    key: "videos",
    label: "Videos",
    group: "uploaded_files",
    description: "Video releases, music videos, and visual media uploads.",
    colorVar: "var(--chart-1, #2563eb)",
  },
  audio: {
    key: "audio",
    label: "Audio",
    group: "uploaded_files",
    description: "Audio tracks, masters, stems, and sound recordings.",
    colorVar: "var(--chart-2, #0d9488)",
  },
  images: {
    key: "images",
    label: "Images",
    group: "uploaded_files",
    description: "Cover artwork, tenant profile avatars, and support image attachments.",
    colorVar: "var(--chart-3, #d97706)",
  },
  documents: {
    key: "documents",
    label: "Documents",
    group: "uploaded_files",
    description: "PDFs, contracts, spreadsheets, text files, and support documents.",
    colorVar: "var(--chart-4, #7c3aed)",
  },
  other_files: {
    key: "other_files",
    label: "Other Files",
    group: "uploaded_files",
    description: "Archives, packages, and any other uploaded tenant files.",
    colorVar: "var(--chart-5, #64748b)",
  },
  database_backups: {
    key: "database_backups",
    label: "Database Backup Files",
    group: "database_backups",
    description: "Tenant database backup archives stored under the same unified allocation.",
    colorVar: "var(--chart-5, #e11d48)",
  },
} as const;

export const STORAGE_SOURCE_LABELS: Readonly<Record<StorageSourceKey, string>> = {
  uploaded_file: "Uploaded File",
  support_attachment: "Support Attachment",
  profile_image: "Profile Image",
  release_asset: "Release Asset",
  database_backup: "Database Backup",
};

const VIDEO_EXTENSIONS = new Set([
  "mp4", "mov", "mkv", "webm", "avi", "m4v", "flv", "wmv", "mpeg", "mpg", "3gp", "ogv",
]);

const AUDIO_EXTENSIONS = new Set([
  "mp3", "wav", "flac", "aac", "ogg", "opus", "m4a", "aiff", "aif", "wma", "alac", "mid", "midi",
]);

const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "bmp", "tiff", "tif", "avif", "heic", "heif", "ico", "svg",
]);

const DOCUMENT_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "txt", "csv", "md", "rtf", "json", "xml", "log",
]);

const DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
  "application/rtf",
  "application/json",
  "application/xml",
]);

/**
 * Description: Extract lower-case file extension (without dot) from a filename or storage key.
 * Input: Optional filename or storage key.
 * Output: Lower-case extension string, or "" when absent.
 * Use case: classifyStorageCategory.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
function extractExtension(filenameOrKey: string | null | undefined): string {
  if (!filenameOrKey) return "";
  const base = filenameOrKey.split("/").pop() ?? filenameOrKey;
  const dot  = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).trim().toLowerCase();
}

/**
 * Description: Classify a stored file into one of the six analytics categories.
 * Input: Source, optional MIME content type, optional original filename, and storage key.
 * Output: StorageCategoryKey (`videos`, `audio`, `images`, `documents`, `other_files`, or `database_backups`).
 * Use case: Upload commit, backup registration, and storage reconciliation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function classifyStorageCategory(input: {
  source?: StorageSourceKey;
  contentType?: string | null;
  originalFilename?: string | null;
  storageKey?: string | null;
}): StorageCategoryKey {
  if (input.source === "database_backup") return "database_backups";
  if (input.source === "profile_image") return "images";

  const mime = (input.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("video/")) return "videos";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("image/")) return "images";
  if (mime.startsWith("text/") || DOCUMENT_MIME_TYPES.has(mime)) return "documents";

  const ext =
    extractExtension(input.originalFilename) || extractExtension(input.storageKey);
  if (VIDEO_EXTENSIONS.has(ext)) return "videos";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  if (IMAGE_EXTENSIONS.has(ext)) return "images";
  if (DOCUMENT_EXTENSIONS.has(ext)) return "documents";

  return "other_files";
}

/**
 * Description: Convert a byte count string/bigint/number safely into a non-negative BigInt.
 * Input: Bytes value as bigint, number, or numeric string.
 * Output: Non-negative bigint.
 * Use case: Analytics serialization and UI calculations.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function toNonNegativeBigInt(value: bigint | number | string | null | undefined): bigint {
  if (typeof value === "bigint") return value > 0n ? value : 0n;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0n;
    return BigInt(Math.trunc(value));
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}

/**
 * Description: Format exact bytes into the most readable binary unit (B, KB, MB, GB, TB).
 * Input: Non-negative byte count (number, bigint, or string).
 * Output: Formatted size string (e.g., "0 B", "512 KB", "12.5 MB", "1.50 GB").
 * Use case: Storage overview and category tooltips/subtitles.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function formatReadableBytes(bytesInput: number | bigint | string): string {
  const raw   = toNonNegativeBigInt(bytesInput);
  const bytes = Number(raw);
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value   = bytes;
  let idx     = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const decimals = idx === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[idx]}`;
}

/**
 * Description: Format exact bytes explicitly in Gigabytes (1 GB = 1024^3 bytes).
 * Input: Non-negative byte count (number, bigint, or string).
 * Output: String such as "0.00 GB", "0.0002 GB", "< 0.0001 GB", or "50.00 GB".
 * Use case: Category-wise Storage Breakdown "Total Storage Used (GB)" column.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function formatStorageGigabytes(bytesInput: number | bigint | string): string {
  const bytes = Number(toNonNegativeBigInt(bytesInput));
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.00 GB";
  const gb = bytes / BYTES_PER_GB;
  if (gb >= 0.01) return `${gb.toFixed(2)} GB`;
  if (gb >= 0.0001) return `${gb.toFixed(4)} GB`;
  return "< 0.0001 GB";
}

/**
 * Description: Compute percentage of an allocated quota using exact BigInt arithmetic.
 * Input: Part bytes and total allocated bytes (null means unlimited).
 * Output: Percentage rounded to 2 decimals, or null when allocation is unlimited.
 * Use case: Storage overview progress bar and category allocation percentages.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function computeStoragePercentage(
  partBytesInput: bigint | number | string,
  allocatedBytesInput: bigint | number | string | null,
): number | null {
  if (allocatedBytesInput === null) return null;
  const part      = toNonNegativeBigInt(partBytesInput);
  const allocated = toNonNegativeBigInt(allocatedBytesInput);
  if (allocated === 0n) return part > 0n ? 100 : 0;
  // Scale by 10,000 in BigInt to avoid floating-point loss on multi-TB byte counts.
  const scaled = Number((part * 10000n) / allocated);
  return Math.round(scaled) / 100;
}

export type CategoryStorageBreakdown = {
  category: StorageCategoryKey;
  label: string;
  group: StorageCategoryGroup;
  description: string;
  fileCount: number;
  usedBytes: string;
  percentageOfAllocated: number | null;
  percentageOfUsed: number;
};

export type TenantStorageAnalyticsSnapshot = {
  tenantId: string;
  hasSubscription: boolean;
  isUnlimited: boolean;
  allocatedGb: number | null;
  allocatedBytes: string | null;
  totalUsedBytes: string;
  uploadedFilesBytes: string;
  uploadedFilesCount: number;
  databaseBackupsBytes: string;
  databaseBackupsCount: number;
  availableBytes: string | null;
  overLimitBytes: string;
  overLimit: boolean;
  usagePercentage: number | null;
  reconciledAt: string | null;
  categories: CategoryStorageBreakdown[];
};

export type TrackedStorageObjectSummary = {
  id: string;
  bucketName: string;
  storageKey: string;
  category: StorageCategoryKey;
  source: StorageSourceKey;
  sizeBytes: string;
  mimeType: string | null;
  originalFilename: string | null;
  createdAt: string;
};

/** Tenant-safe object record (omits internal bucket names for workspace panels). */
export type TenantPanelStorageObjectSummary = Omit<TrackedStorageObjectSummary, "bucketName">;

export type TenantWidgetCategoryKey = "images" | "videos" | "audio" | "documents" | "other";
export type TenantWidgetObjectFilter = "all" | TenantWidgetCategoryKey;

export type TenantWidgetCategoryRow = {
  key: TenantWidgetCategoryKey;
  label: string;
  formats: string;
  description: string;
  colorVar: string;
  fileCount: number;
  usedBytes: string;
  percentageOfUsed: number;
  percentageOfAllocated: number | null;
};

export const TENANT_WIDGET_CATEGORIES: readonly {
  readonly key: TenantWidgetCategoryKey;
  readonly label: string;
  readonly formats: string;
  readonly description: string;
  readonly colorVar: string;
}[] = [
  {
    key: "images",
    label: "Images",
    formats: "PNG, JPEG, WebP, SVG",
    description: "Cover artwork, tenant profile avatars, and support image attachments.",
    colorVar: "var(--storage-images)",
  },
  {
    key: "videos",
    label: "Videos",
    formats: "MP4, MOV, WebM",
    description: "Video releases, music videos, and visual media uploads.",
    colorVar: "var(--storage-videos)",
  },
  {
    key: "audio",
    label: "Audio",
    formats: "MP3, WAV, AAC",
    description: "Audio tracks, masters, stems, and sound recordings.",
    colorVar: "var(--storage-audio)",
  },
  {
    key: "documents",
    label: "Documents",
    formats: "PDF, DOCX, XLS, PPT",
    description: "PDFs, contracts, spreadsheets, text files, and support documents.",
    colorVar: "var(--storage-documents)",
  },
  {
    key: "other",
    label: "Other",
    formats: "Archives, backups, code",
    description: "Archives, packages, database backups, and other tenant workspace files.",
    colorVar: "var(--storage-other)",
  },
] as const;

/**
 * Description: Aggregate a 6-category TenantStorageAnalyticsSnapshot into the 5 file-type rows
 *   displayed on the Tenant Dashboard widget (folding `other_files` and unified `database_backups`
 *   into `Other` so totals always reconcile with unified allocation).
 * Input: TenantStorageAnalyticsSnapshot.
 * Output: Ordered array of 5 TenantWidgetCategoryRow entries (`images`, `videos`, `audio`, `documents`, `other`).
 * Use case: Tenant Dashboard storage allocation Bento widget.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-08
 * Last modified: 2026-12-08
 */
export function buildTenantStorageFileTypeBreakdown(
  analytics: TenantStorageAnalyticsSnapshot,
): TenantWidgetCategoryRow[] {
  // Step 1: index incoming category metrics by key for O(1) lookup.
  const byCategory = new Map<StorageCategoryKey, CategoryStorageBreakdown>(
    analytics.categories.map((entry) => [entry.category, entry]),
  );

  const totalUsedBytes = toNonNegativeBigInt(analytics.totalUsedBytes);
  const allocatedBytes = analytics.allocatedBytes !== null ? toNonNegativeBigInt(analytics.allocatedBytes) : null;

  // Step 2: compute exact BigInt bytes and counts for each of the 5 display categories.
  const imagesEntry    = byCategory.get("images");
  const videosEntry    = byCategory.get("videos");
  const audioEntry     = byCategory.get("audio");
  const docsEntry      = byCategory.get("documents");
  const otherFiles     = byCategory.get("other_files");
  const backups        = byCategory.get("database_backups");

  const imagesBytes    = toNonNegativeBigInt(imagesEntry?.usedBytes);
  const videosBytes    = toNonNegativeBigInt(videosEntry?.usedBytes);
  const audioBytes     = toNonNegativeBigInt(audioEntry?.usedBytes);
  const docsBytes      = toNonNegativeBigInt(docsEntry?.usedBytes);
  const knownFourBytes = imagesBytes + videosBytes + audioBytes + docsBytes;

  // Fold `other_files` + `database_backups` (and any uncategorized scalar delta) into `Other`
  // so the 5 rows always sum cleanly to `totalUsedBytes`.
  const combinedOther =
    toNonNegativeBigInt(otherFiles?.usedBytes) + toNonNegativeBigInt(backups?.usedBytes);
  const minOtherFromTotal = totalUsedBytes > knownFourBytes ? totalUsedBytes - knownFourBytes : 0n;
  const otherBytes        = combinedOther > minOtherFromTotal ? combinedOther : minOtherFromTotal;
  const otherCount        = (otherFiles?.fileCount ?? 0) + (backups?.fileCount ?? 0);

  const rawByWidgetKey: Record<TenantWidgetCategoryKey, { fileCount: number; usedBytes: bigint }> = {
    images:    { fileCount: imagesEntry?.fileCount ?? 0, usedBytes: imagesBytes },
    videos:    { fileCount: videosEntry?.fileCount ?? 0, usedBytes: videosBytes },
    audio:     { fileCount: audioEntry?.fileCount ?? 0, usedBytes: audioBytes },
    documents: { fileCount: docsEntry?.fileCount ?? 0, usedBytes: docsBytes },
    other:     { fileCount: otherCount, usedBytes: otherBytes },
  };

  // Step 3: compute share of used storage and share of allocated storage using exact BigInt math.
  return TENANT_WIDGET_CATEGORIES.map((meta) => {
    const metrics = rawByWidgetKey[meta.key];
    return {
      key: meta.key,
      label: meta.label,
      formats: meta.formats,
      description: meta.description,
      colorVar: meta.colorVar,
      fileCount: metrics.fileCount,
      usedBytes: metrics.usedBytes.toString(),
      percentageOfUsed:
        totalUsedBytes > 0n
          ? computeStoragePercentage(metrics.usedBytes, totalUsedBytes) ?? 0
          : 0,
      percentageOfAllocated: computeStoragePercentage(metrics.usedBytes, allocatedBytes),
    };
  });
}
