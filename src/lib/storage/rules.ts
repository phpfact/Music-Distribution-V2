/**
 * Client-safe validation rules for storage modes, S3 bucket names and tenant
 * object keys (.vibe/memory/object-storage.md).
 *
 * No `server-only`, no `node:` imports and no environment access so form models
 * and client components share the exact same checks the server enforces.
 */

export type StorageMode = "auto" | "manual";

export type StorageRuleResult<T> = { ok: true; value: T } | { ok: false; error: string };

export const BUCKET_NAME_MIN_LENGTH = 3;
export const BUCKET_NAME_MAX_LENGTH = 63;
export const OBJECT_KEY_MAX_LENGTH  = 1024;

/** System buckets reserved for platform data and database backups (never tenant-assignable). */
export const SYSTEM_RESERVED_BUCKETS = ["md-platform", "md-backups"] as const;

const BUCKET_CHARS_PATTERN     = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IPV4_LIKE_PATTERN        = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/;
const RESERVED_BUCKET_PREFIXES = ["xn--", "sthree-", "amzn-s3-demo-"] as const;
const RESERVED_BUCKET_SUFFIXES = ["-s3alias", "--ol-s3", ".mrap", "--x-s3"] as const;
const CONTROL_CHAR_PATTERN     = /[\x00-\x1f\x7f]/;

/**
 * Description: Parse a submitted storage assignment mode.
 * Input: Raw form or request value.
 * Output: "auto", "manual", or null when invalid.
 * Use case: Create-tenant validation and bucket-assignment requests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function parseStorageMode(value: string): StorageMode | null {
  return value === "auto" || value === "manual" ? value : null;
}

/**
 * Description: Validate a storage bucket name against S3 naming and platform rules.
 * Input: Raw bucket name text (untrusted).
 * Output: Trimmed valid bucket name, or a clear validation error message.
 * Use case: Manual bucket selection in the create form, server actions and bucket services.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function validateBucketName(raw: string): StorageRuleResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "Select an existing storage bucket." };
  }
  const bucket = raw.trim();
  if (bucket.length === 0) {
    return { ok: false, error: "Select an existing storage bucket." };
  }
  if (bucket.length < BUCKET_NAME_MIN_LENGTH || bucket.length > BUCKET_NAME_MAX_LENGTH) {
    return { ok: false, error: "Bucket names must be between 3 and 63 characters." };
  }
  if (!BUCKET_CHARS_PATTERN.test(bucket) || bucket.includes("..")) {
    return {
      ok: false,
      error: "Bucket name must use lower-case letters, digits, hyphens or single dots only.",
    };
  }
  if (IPV4_LIKE_PATTERN.test(bucket)) {
    return { ok: false, error: "Bucket name cannot look like an IP address." };
  }
  if (
    RESERVED_BUCKET_PREFIXES.some((prefix) => bucket.startsWith(prefix)) ||
    RESERVED_BUCKET_SUFFIXES.some((suffix) => bucket.endsWith(suffix))
  ) {
    return { ok: false, error: "This bucket name uses a reserved S3 prefix or suffix." };
  }
  if ((SYSTEM_RESERVED_BUCKETS as readonly string[]).includes(bucket)) {
    return { ok: false, error: "System storage buckets cannot be assigned to a tenant." };
  }
  return { ok: true, value: bucket };
}

/**
 * Description: Validate a tenant object key to block traversal and unsafe characters.
 * Input: Raw object key text.
 * Output: Validated object key or a clear validation error.
 * Use case: Tenant-scoped upload, download, delete and listing operations.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function validateTenantObjectKey(raw: string): StorageRuleResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "Invalid object key." };
  }
  const key = raw.trim();
  if (
    key.length === 0 ||
    key.length > OBJECT_KEY_MAX_LENGTH ||
    key.startsWith("/") ||
    key.endsWith("/") ||
    key.includes("..") ||
    key.includes("\\") ||
    key.includes("//") ||
    CONTROL_CHAR_PATTERN.test(key)
  ) {
    return { ok: false, error: "Invalid object key." };
  }
  return { ok: true, value: key };
}
