# Object Storage (MinIO AIStor)

## Overview

- **Name:** Object storage, on MinIO AIStor (S3-compatible).
- **Purpose:** store tenant assets (audio/video, cover images, other files) and
  database backups, with one bucket per tenant, a dedicated Platform Owner
  bucket and separate backup storage.
- **Business goal:** strict tenant isolation for files and backups
  (PRD §4.9, §4.10, §5.7; TRD §6.3, §9, §11, §14).
- **Status (2026-12-03):** Phase 1 (Docker setup) + Phase 2 (Tenant Bucket Allocation, Manual Selection & Storage Isolation) + Phase 3 (**Tenant Storage Usage & Analytics, MinIO Profile Image Migration, Support Attachment Accounting & Unified Backup Quota Architecture**) implemented. Remaining future items: automated DB backups into AIStor and tenant storage quota alerting.

## Features

**Phase 1 (done):**

- `aistor` service in Docker Compose: pinned image, license file as a Compose
  secret, persistent volume `aistor_data`, health check, restart policy,
  production hardening.
- One-off `aistor-admin` job (same image, bundled `mc`) that runs
  `docker/aistor/admin.sh` for every `make aistor-*` target.
- Platform Owner bucket `md-platform` and backup bucket `md-backups`, each with
  an ownership tag, anonymous access off.
- Service identities `md-platform` (read/write/delete on `md-platform` only),
  `md-backup` (read/write on `md-backups` only, no delete), and `md-provisioner`
  (least-privilege bucket/tag/policy/tenant-IAM provisioning, zero object read/write).
- Makefile targets: `aistor-install`, `aistor-config-check`, `aistor-health`,
  `aistor-mc`, `aistor-buckets`, `aistor-bucket-inspect`, `aistor-smoke`,
  `aistor-usage`, `aistor-validate`.
- Integration with existing targets: `make up` (runs `aistor-config-check`
  first, then starts AIStor with the stack), `make urls` (Console + S3 API),
  `make ports`, `make health` (required service), `make destroy-data` (warning
  names AIStor data), `s=aistor`.
- `docker/scripts/lib.sh` gained `env_file_value` (moved from `seed.sh`, now
  shared by `seed.sh` and `aistor.sh`).

**Phase 2 — Tenant Storage Bucket Management & Isolation (done 2026-11-28):**

- Least-privilege `md-provisioner` identity (`AISTOR_PROVISIONER_ACCESS_KEY` /
  `AISTOR_PROVISIONER_SECRET_KEY`) configured in `docker/compose.yaml`,
  `docker/aistor/admin.sh`, `docker/scripts/aistor.sh`, and `src/lib/env.ts`.
- Control-plane Prisma model `TenantBucket` (`tenant_buckets`), enums
  `TenantBucketAssignmentMode` (`automatic | manual`) & `TenantBucketStatus`
  (`provisioning | ready | failed | retired`), unique `bucket_name`/`access_key`/
  `policy_name`, partial unique index on non-retired `tenant_id`, and SQL CHECK
  constraints (`prisma/control/migrations/20261128160000_tenant_storage_buckets`).
- RBAC privilege `platform.tenants.storage` (requires `platform.tenants.view`,
  `sortOrder: 170`) enforced on Manual bucket selection during create, bucket
  listing (`listAvailableBucketsAction`), and existing-tenant assignment
  (`assignTenantBucketAction`).
- Synchronous Automatic (default) or Manual existing-bucket provisioning &
  verification in `src/lib/storage/buckets.ts` + `src/lib/tenants/service/create.ts`,
  with PostgreSQL advisory lock (`md:bucket-claim`), idempotent compensation
  rollback (deletes newly created Automatic bucket or strips `md-owner` tag on
  Manual rollback without deleting existing data), and `verify` provisioning
  re-check (`src/lib/provisioning/steps.ts`).
- Dedicated per-tenant IAM user (`md-t-<32hex>`) + per-bucket canned policy
  (`md-t-<32hex>-rw`), secret stored encrypted in `secrets` (`purpose =
  "tenant_storage_secret"`), disabled/enabled synchronously on tenant
  suspend/reactivate (`syncTenantBucketIdentityStatus`).
- Tenant-scoped S3 + Admin v4 HTTP client (`src/lib/storage/s3-client.ts`,
  AWS SigV4 + MinIO `madmin` Argon2id/AES-256-GCM envelope) and control-plane
  verified object API (`src/lib/storage/tenant-objects.ts`) for upload,
  download, delete, and list.

## User Flow (operator)

1. Get the AIStor license file (free tier: <https://www.min.io/pricing>) and
   put it at `minio/minio.license` in the project (git-ignored), mode 600.
2. Add the AIStor variables to `.env` (`make init` for a new file; an existing
   `.env` needs the block from README "MinIO AIStor").
3. `make aistor-install` (idempotent): checks config, starts AIStor, creates
   buckets, policies and identities, then validates.
4. `make up` starts AIStor with the rest of the stack; `make urls` prints the
   Console address. Console login = `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD`.

## Admin Flow

- Diagnose: `make aistor-health`, `make aistor-usage`, `make logs s=aistor`.
- Inspect: `make aistor-buckets`, `make aistor-bucket-inspect bucket=<name>`.
- Verify: `make aistor-smoke`, `make aistor-validate`.
- Manual work: `make aistor-mc` (admin shell; aliases `aistor`, `platform`,
  `backup`).

## Business Rules

- One exclusive storage bucket per tenant; Platform Owner (`md-platform`) and
  backup (`md-backups`) buckets are system-reserved and never reachable with
  tenant credentials or eligible for manual assignment.
- Manual assignment is restricted to unmapped, untagged existing buckets
  (neither present in `tenant_buckets` active/retired nor carrying `md-owner`),
  whether empty or already containing objects; on assignment `md-owner=tenant:<id>`
  is set and any bucket policy is removed.
- Root credentials are for bootstrap and break-glass only, never given to the
  app; `md-provisioner` handles bucket/IAM setup without object read/write,
  while each tenant uses only its own IAM identity and bucket resolved from the
  control plane (`resolveTenantStorageContext`).
- The backup identity cannot delete (deletion only through a future retention
  procedure).
- Pre-existing tenants without a `tenant_buckets` row remain valid and can be
  assigned a bucket retroactively via `/platform/tenants/[id]`; profile avatars
  are now uploaded directly to the tenant's MinIO AIStor bucket (`src/lib/storage/profile-images.ts`,
  with read fallback to legacy local `STORAGE_ROOT` files) and counted under the
  `images` category.
- **Unified Single Storage Allocation (`src/lib/storage/tracking.ts`):** Uploaded
  files (`uploaded_file`, `profile_image`, attached `support_attachment`, `release_asset`)
  and future `database_backup` objects share the exact same tenant allocation
  (`Plan.storageLimitGb` / `TenantSubscription` override). Failed, incomplete, or
  temporary (`pending` support attachment) uploads use short-lived `tenant_storage_reservations`
  and never count in `storage_used_bytes` or analytics until committed.
- **Category Breakdown:** `videos`, `audio`, `images`, `documents`, `other_files`
  (Uploaded Files), and `database_backups` (Database Backup Files), pre-aggregated
  in `tenant_storage_category_usage` alongside deduplicated `tenant_storage_objects`
  (`UNIQUE(tenant_id, bucket_name, storage_key)`).
- **Reconciliation:** `reconcileTenantStorageLedger` (callable manually from
  `/platform/tenants/[id]` and `/platform/subscriptions`, and periodically via
  `runBackgroundStorageReconciliation` in `src/lib/startup.ts`) verifies MinIO
  objects, skips temporary `pending` support attachments, preserves/verifies
  backups in `md-backups`, and catalogs pre-existing files on manual bucket assignment.

## Validations

- `aistor-config-check` (host): checks `AISTOR_PROVISIONER_ACCESS_KEY` /
  `AISTOR_PROVISIONER_SECRET_KEY` alongside root, platform and backup keys;
  placeholders (`change-me…`) rejected in production; `minioadmin` rejected always;
  all four access keys must differ; license file checked. Problems name variables only.
- `src/lib/storage/rules.ts` (`validateBucketName`, `validateTenantObjectKey`,
  `parseStorageMode`) shared identically across frontend form models and backend
  actions/services: enforces S3 naming, blocks reserved buckets, blocks path
  traversal (`..`, leading/trailing slashes, backslashes, control chars).
- Backend validates ownership (`md-owner` tag), availability (`tenant_buckets`
  active & retired), advisory lock + unique constraint against concurrent claims,
  and never trusts frontend-submitted bucket names blindly.

## UI Behavior

- **Create tenant (`/platform/tenants/new`):** `Storage Information` section sits
  between Database and Domain (`Automatic` default, `Manual` available when holding
  `platform.tenants.storage`, rendering `<SearchableSelect>` backed by
  `listAvailableBucketsAction`); `SuccessPanel` displays the assigned bucket masked
  via `<SensitiveValue>`.
- **Tenant details (`/platform/tenants/[id]`):** `Storage Information` card displays
  assignment mode, masked bucket name, verification status, masked IAM access key,
  policy name, an inline `HealthCheckControl` ("Health check" button testing live
  MinIO AIStor reachability, bucket/ownership tag, and tenant IAM isolation, showing
  `Healthy` / `Unhealthy` + latency), and `AssignStorageBucket` dialog when
  `storage === null`; status history renders `tenant.bucket_created` and
  `tenant.bucket_assigned`. A dedicated `Storage Usage & Analytics` card displays
  unified overview metrics (Total Allocated, Total Used, Available, Usage %,
  Uploaded Files Count, Database Backup Files Count), visual unified progress &
  uploaded-vs-backup allocation bars, category-wise breakdown (`Videos`, `Audio`,
  `Images`, `Documents`, `Other Files`, `Database Backup Files`), clickable
  `CountDetails` popups (`listTenantStorageObjectsAction`), and manual `Reconcile storage`.
- **Tenant Dashboard (`/tenant/dashboard`):** When the signed-in tenant staff
  member holds `tenant.subscription.view`, a Bento-grid `Tenant storage allocation`
  widget displays their isolated bucket/unified allocation (`Allocated`, `Used`,
  `Available` + `%` left), multi-segment progress bar, theme-aware isometric
  illustration, and 5-category breakdown (`Images`, `Videos`, `Audio`, `Documents`,
  and `Other` combining `other_files` + `database_backups`), with `CountDetails`
  popups backed by `loadTenantStorageObjectsAction` (strictly scoped to
  `auth.area.tenant.id`).
- The AIStor Console (built into the server) remains published on
  `127.0.0.1:${AISTOR_CONSOLE_PORT:-9001}`.

## Database

- `tenant_buckets` table (`prisma/control/schema.prisma`, migration
  `20261128160000_tenant_storage_buckets`), linked 1:1 for non-retired buckets
  with `tenants` and storing `secret_ref` -> `secrets` (`purpose =
  "tenant_storage_secret"`), plus `platform.tenants.storage` row in
  `platform_permissions`.

## APIs

- AIStor S3 API: `aistor:9000` inside Docker; development also on
  `127.0.0.1:${AISTOR_HOST_PORT:-9000}`; production publishes no API port.
- Health: `/minio/health/live`, `/minio/health/ready`, `/minio/health/cluster`
  (unauthenticated). The Compose health check uses `ready` through `curl`
  inside the container.

## Security

- License: Compose secret (`/run/secrets/aistor_license`) from
  `AISTOR_LICENSE_FILE` (default `../minio/minio.license`, relative to
  `docker/`). Git-ignored (`/minio/`), excluded from the app build context
  (`Dockerfile.dockerignore`), and hidden from the development app container
  (empty tmpfs on `/app/minio`, approved by the user 2026-10-17).
- Credentials go to the containers as environment variables. Inside
  `admin.sh` they are URL-encoded into `MC_HOST_<alias>` variables, so they
  never appear in a host command line, output or log.
- Least-privilege policies `md-platform-rw` and `md-backup-rw`; no anonymous
  access (checked by policy and by an unauthenticated HTTP request).
- Production: `read_only`, `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`,
  CPU/memory limits; Console on 127.0.0.1 only.

## Performance

- Production limits default to 1 CPU / 1 GB (`AISTOR_CPU_LIMIT`,
  `AISTOR_MEMORY_LIMIT`). Thresholds and load tests: phase 2 (TRD §16).

## Dependencies

- Image `quay.io/minio/aistor/minio:RELEASE.2026-09-19T17-05-25Z@sha256:107cf2014a9583c74c11e3cdbd6903d89c2244355886b89ce532f4ecae9c23f3`
  (bundles `mc` RELEASE.2026-09-19T15-24-59Z, `curl`, `bash`, `sha256sum`;
  no `grep`/`sed`/`awk`).
- AIStor license (FREE plan, no expiry, verified 2026-10-17).
- Existing `docker/scripts/lib.sh`, Makefile conventions.

## Edge Cases

- Interrupted install: a fixed-name system bucket that exists **empty and
  untagged** is finished (tag set) with a warning; untagged with objects, or
  tagged for another owner, is a conflict and is never touched.
- An identity whose policy differs from ours is reported, not changed.
- Missing license file: `make up` / `aistor-install` stop with a clear message
  before touching any container (Compose alone does not notice a missing
  secret file while the container already exists).
- Existing `.env` without AIStor variables: Compose refuses to start and names
  the variable; README gives the block to append.

## Design Decisions

- **Bundled `mc` instead of a separate `quay.io/minio/aistor/mc` image:** the
  server image ships the matching `mc` release, so one image covers server and
  admin jobs (TRD §6.3 updated).
- **One-off `aistor-admin` service** (profile `aistor-admin`) instead of
  `exec` into the server: the service and backup secrets stay out of the
  long-running server's environment.
- **Entrypoint `/usr/bin/minio`:** skips the image's deprecated user-switching
  wrapper.
- **Runs as root inside the container** (image default). Verified working with
  `cap_drop: ALL` + read-only root filesystem. On a Linux production host the
  license file must therefore be readable by root without capabilities (owned
  by root, or mode 644).
- **Fixed names** (TRD §9.1 proposals): service `aistor`, volume
  `aistor_data`, buckets `md-platform` / `md-backups`, identities
  `md-platform` / `md-backup`, policies `md-platform-rw` / `md-backup-rw`,
  owner tag `md-owner=platform|backups`.
- **`app` depends on `aistor` being healthy** (TRD §6.3), so the stack does not
  start without a working AIStor.

## Technical Notes

- `MC_CONFIG_DIR=/tmp/.mc` (image default) works with the read-only root.
- Compose resolves `AISTOR_LICENSE_FILE` relative to `docker/` (the folder of
  the first Compose file).
- Root credential rotation for an existing deployment: follow AIStor's
  documented procedure; not yet verified for this version.

## Verification (2026-11-28, development, macOS arm64)

- `make aistor-config-check`, `make aistor-install`, and `make aistor-validate`
  pass including `md-provisioner` isolation and smoke tests.
- Control-plane migration `20261128160000_tenant_storage_buckets` applied to dev
  DB; existing tenants remain active with optional bucket assignment in details.
- Targeted verification inside `mdnext-app-1`: 16 test files passed (`386` tests
  passed, `1` pre-existing skipped in `provisioning.test.ts`), covering
  `storage-buckets.test.ts` (Automatic creation/cleanup, Manual empty & non-empty
  eligibility, race locking, cross-tenant `403` isolation, suspend/reactivate IAM
  sync, retroactive assignment), `tenant-service.test.ts`, `create-tenant-form.test.ts`,
  `rbac-enforcement.test.ts`, `rbac-enforcement-http.test.ts`, `rbac-modules*.test.ts`,
  and `next build` (39 routes compiled). TypeScript and ESLint (zero warnings across
  all modified/added `.ts`/`.tsx` files) passed. Note pre-existing failures remain
  on untouched `login.test.ts`, `migration.test.ts`, `platform-http.test.ts`, and
  `rbac-platform-pages-http.test.ts` from earlier `main` commits.

## Verification (2026-10-17, development, macOS arm64)

- `make aistor-install` from scratch and repeated: all 22 checks ok.
- Config-check negatives: missing license, `minioadmin`, spaces, duplicate
  identity names, production placeholders and short secrets: all reported.
- Interrupted install (empty untagged bucket) finished with a warning; untagged
  bucket with objects and foreign-tagged bucket refused, data untouched
  (tested on a throwaway server); extra policy and disabled identity refused.
- Buckets, identities and policies survive `make restart s=aistor` and
  container recreation; smoke test passes afterwards.
- No secret or root user value in any target output or the AIStor log.
- `/app/minio` is an empty tmpfs inside the development app container.
- Production mode: `make validate MODE=prod` passes; hardening flags tested
  with `docker run` (read-only, `cap_drop ALL`, `no-new-privileges`). The
  production stack itself was not started on this machine.

## Known Bugs

- None.

## Resolved Bugs

- None.

## Pending Improvements

- Automated DB backups to AIStor (using `reserveDatabaseBackupStorage`,
  `commitDatabaseBackupStorage`, `releaseDatabaseBackupStorage`); off-host backup
  copy; quota/metrics alerting.

## Change History

- 2026-12-08: Added Tenant Dashboard `Tenant storage allocation` Bento widget
  and tenant-scoped `loadTenantStorageObjectsAction` (`tenant.subscription.view`).
- 2026-12-03: Phase 3 Tenant Storage Usage & Analytics (`tenant_storage_objects`,
  `tenant_storage_category_usage`, `tenant_storage_reservations`, centralized
  `src/lib/storage/tracking.ts`), MinIO AIStor profile image migration, submitted
  support attachment accounting, background reconciliation, and Platform Owner
  Tenant Detail Page Storage Usage & Analytics card.

- 2026-11-28: Phase 2 tenant storage bucket management, manual selection UI,
  `md-provisioner` IAM isolation, and retroactive tenant bucket assignment.
- 2026-10-17: Requirements added to PRD/TRD v1.1 (commit cf043c9).
- 2026-10-17: Phase 1 Docker setup (service, admin job, buckets, identities,
  Makefile targets, README).
