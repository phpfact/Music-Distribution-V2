-- Tenant storage bucket assignment and isolation (.vibe/memory/object-storage.md):
-- Adds tenant_buckets (one non-retired bucket per tenant; globally unique
-- bucket_name, access_key and policy_name across active and retired rows) and
-- mirrors platform.tenants.storage into platform_permissions.

-- CreateEnum
CREATE TYPE "tenant_bucket_assignment_mode" AS ENUM ('automatic', 'manual');

-- CreateEnum
CREATE TYPE "tenant_bucket_status" AS ENUM ('provisioning', 'ready', 'failed', 'retired');

-- CreateTable
CREATE TABLE "tenant_buckets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bucket_name" VARCHAR(63) NOT NULL,
    "assignment_mode" "tenant_bucket_assignment_mode" NOT NULL,
    "status" "tenant_bucket_status" NOT NULL DEFAULT 'provisioning',
    "access_key" VARCHAR(64) NOT NULL,
    "secret_ref" VARCHAR(255) NOT NULL,
    "policy_name" VARCHAR(128) NOT NULL,
    "verified_at" TIMESTAMPTZ(3),
    "retired_at" TIMESTAMPTZ(3),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_buckets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_buckets_bucket_name_key" ON "tenant_buckets"("bucket_name");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_buckets_access_key_key" ON "tenant_buckets"("access_key");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_buckets_policy_name_key" ON "tenant_buckets"("policy_name");

-- CreateIndex
CREATE INDEX "tenant_buckets_tenant_id_idx" ON "tenant_buckets"("tenant_id");

-- CreateIndex
CREATE INDEX "tenant_buckets_status_idx" ON "tenant_buckets"("status");

-- At most one active/non-retired bucket per tenant.
CREATE UNIQUE INDEX "tenant_buckets_active_tenant_key" ON "tenant_buckets"("tenant_id") WHERE "status" <> 'retired';

-- AddForeignKey
ALTER TABLE "tenant_buckets" ADD CONSTRAINT "tenant_buckets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Enforce valid S3 bucket names (never system buckets) and valid IAM access keys.
ALTER TABLE "tenant_buckets" ADD CONSTRAINT "tenant_buckets_bucket_name_format_check" CHECK (
  "bucket_name" ~ '^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$'
  AND "bucket_name" !~ '\.\.'
  AND "bucket_name" NOT IN ('md-platform', 'md-backups')
);
ALTER TABLE "tenant_buckets" ADD CONSTRAINT "tenant_buckets_access_key_format_check" CHECK (
  "access_key" ~ '^[A-Za-z0-9._-]{3,64}$'
);

-- Mirror of platform.tenants.storage in src/lib/authz/catalog.ts
INSERT INTO "platform_permissions" ("key", "module_key", "action", "label", "description", "sort_order")
VALUES (
  'platform.tenants.storage',
  'platform.tenants',
  'storage',
  'Manage tenant storage buckets',
  'List available storage buckets, manually assign existing buckets during tenant creation, and assign buckets to tenants.',
  170
)
ON CONFLICT ("key") DO UPDATE SET
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";
