-- CreateEnum (idempotent)
DO $$ BEGIN
  CREATE TYPE "tenant_storage_category" AS ENUM (
    'videos',
    'audio',
    'images',
    'documents',
    'other_files',
    'database_backups'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "tenant_storage_source" AS ENUM (
    'uploaded_file',
    'support_attachment',
    'profile_image',
    'release_asset',
    'database_backup'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateTable: tenant_storage_objects
CREATE TABLE IF NOT EXISTS "tenant_storage_objects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bucket_name" VARCHAR(63) NOT NULL,
    "storage_key" VARCHAR(1024) NOT NULL,
    "category" "tenant_storage_category" NOT NULL,
    "source" "tenant_storage_source" NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "mime_type" VARCHAR(127),
    "original_filename" VARCHAR(255),
    "etag" VARCHAR(128),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_storage_objects_pkey" PRIMARY KEY ("id")
);

-- CreateTable: tenant_storage_category_usage
CREATE TABLE IF NOT EXISTS "tenant_storage_category_usage" (
    "tenant_id" UUID NOT NULL,
    "category" "tenant_storage_category" NOT NULL,
    "file_count" INTEGER NOT NULL DEFAULT 0,
    "used_bytes" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_storage_category_usage_pkey" PRIMARY KEY ("tenant_id", "category")
);

-- CreateTable: tenant_storage_reservations
CREATE TABLE IF NOT EXISTS "tenant_storage_reservations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bucket_name" VARCHAR(63) NOT NULL,
    "storage_key" VARCHAR(1024) NOT NULL,
    "source" "tenant_storage_source" NOT NULL,
    "reserved_bytes" BIGINT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_storage_reservations_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_storage_objects_tenant_id_bucket_name_storage_key_key"
  ON "tenant_storage_objects"("tenant_id", "bucket_name", "storage_key");
CREATE INDEX IF NOT EXISTS "tenant_storage_objects_tenant_id_category_idx"
  ON "tenant_storage_objects"("tenant_id", "category");
CREATE INDEX IF NOT EXISTS "tenant_storage_objects_tenant_id_source_idx"
  ON "tenant_storage_objects"("tenant_id", "source");
CREATE INDEX IF NOT EXISTS "tenant_storage_objects_tenant_id_created_at_idx"
  ON "tenant_storage_objects"("tenant_id", "created_at");

CREATE INDEX IF NOT EXISTS "tenant_storage_reservations_tenant_id_expires_at_idx"
  ON "tenant_storage_reservations"("tenant_id", "expires_at");
CREATE INDEX IF NOT EXISTS "tenant_storage_reservations_expires_at_idx"
  ON "tenant_storage_reservations"("expires_at");

-- Foreign keys
DO $$ BEGIN
  ALTER TABLE "tenant_storage_objects"
    ADD CONSTRAINT "tenant_storage_objects_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "tenant_storage_category_usage"
    ADD CONSTRAINT "tenant_storage_category_usage_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "tenant_storage_reservations"
    ADD CONSTRAINT "tenant_storage_reservations_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Check constraints
DO $$ BEGIN
  ALTER TABLE "tenant_storage_objects"
    ADD CONSTRAINT "tenant_storage_objects_size_bytes_check" CHECK ("size_bytes" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "tenant_storage_category_usage"
    ADD CONSTRAINT "tenant_storage_category_usage_file_count_check" CHECK ("file_count" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "tenant_storage_category_usage"
    ADD CONSTRAINT "tenant_storage_category_usage_used_bytes_check" CHECK ("used_bytes" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "tenant_storage_reservations"
    ADD CONSTRAINT "tenant_storage_reservations_reserved_bytes_check" CHECK ("reserved_bytes" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Backfill any pre-existing submitted support attachments into the storage ledger.
INSERT INTO "tenant_storage_objects" (
  "id",
  "tenant_id",
  "bucket_name",
  "storage_key",
  "category",
  "source",
  "size_bytes",
  "mime_type",
  "original_filename",
  "created_at",
  "updated_at"
)
SELECT
  sa."id",
  sa."tenant_id",
  sa."bucket_name",
  sa."storage_key",
  CASE
    WHEN sa."is_image" = true OR lower(sa."mime_type") LIKE 'image/%' THEN 'images'::"tenant_storage_category"
    WHEN lower(sa."mime_type") LIKE 'video/%' THEN 'videos'::"tenant_storage_category"
    WHEN lower(sa."mime_type") LIKE 'audio/%' THEN 'audio'::"tenant_storage_category"
    WHEN lower(sa."mime_type") = 'application/pdf'
      OR lower(sa."mime_type") LIKE 'text/%'
      OR lower(sa."extension") IN ('pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'odt')
      THEN 'documents'::"tenant_storage_category"
    ELSE 'other_files'::"tenant_storage_category"
  END,
  'support_attachment'::"tenant_storage_source",
  sa."size_bytes",
  sa."mime_type",
  sa."original_filename",
  sa."created_at",
  sa."created_at"
FROM "support_attachments" sa
WHERE sa."status" = 'attached'
ON CONFLICT ("tenant_id", "bucket_name", "storage_key") DO NOTHING;

INSERT INTO "tenant_storage_category_usage" (
  "tenant_id",
  "category",
  "file_count",
  "used_bytes",
  "updated_at"
)
SELECT
  tso."tenant_id",
  tso."category",
  COUNT(*)::integer,
  COALESCE(SUM(tso."size_bytes"), 0)::bigint,
  CURRENT_TIMESTAMP
FROM "tenant_storage_objects" tso
GROUP BY tso."tenant_id", tso."category"
ON CONFLICT ("tenant_id", "category") DO UPDATE SET
  "file_count" = EXCLUDED."file_count",
  "used_bytes" = EXCLUDED."used_bytes",
  "updated_at" = EXCLUDED."updated_at";

UPDATE "tenants" t
SET "storage_used_bytes" = GREATEST(
  t."storage_used_bytes",
  COALESCE((
    SELECT SUM(tso."size_bytes")
    FROM "tenant_storage_objects" tso
    WHERE tso."tenant_id" = t."id"
  ), 0)::bigint
);
