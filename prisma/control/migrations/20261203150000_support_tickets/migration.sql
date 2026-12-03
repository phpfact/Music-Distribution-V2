-- CreateEnum (idempotent)
DO $$ BEGIN CREATE TYPE "support_config_scope" AS ENUM ('platform', 'tenant'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_field_type" AS ENUM ('dropdown', 'text', 'textarea', 'number', 'date'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_ticket_status" AS ENUM ('new', 'pending', 'in_progress', 'settled', 'rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_creator_type" AS ENUM ('tenant_admin', 'sub_tenant', 'customer', 'sub_customer'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_participant_type" AS ENUM ('platform_owner', 'tenant_user', 'customer_user', 'system'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_message_type" AS ENUM ('text', 'image', 'file', 'system'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "support_delivery_state" AS ENUM ('sent', 'delivered', 'read'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateTable: support_settings
CREATE TABLE IF NOT EXISTS "support_settings" (
    "id" UUID NOT NULL,
    "scope" "support_config_scope" NOT NULL,
    "tenant_id" UUID,
    "allowed_image_mime_types" JSONB NOT NULL,
    "allowed_file_extensions" JSONB NOT NULL,
    "max_attachment_size_bytes" INTEGER NOT NULL DEFAULT 10485760,
    "max_attachments_per_message" INTEGER NOT NULL DEFAULT 5,
    "updated_by_type" "support_participant_type",
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_categories
CREATE TABLE IF NOT EXISTS "support_categories" (
    "id" UUID NOT NULL,
    "scope" "support_config_scope" NOT NULL,
    "tenant_id" UUID,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "description" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_type" "support_participant_type",
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_form_fields
CREATE TABLE IF NOT EXISTS "support_form_fields" (
    "id" UUID NOT NULL,
    "scope" "support_config_scope" NOT NULL,
    "tenant_id" UUID,
    "field_key" VARCHAR(80) NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "field_type" "support_field_type" NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "help_text" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_form_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_field_options
CREATE TABLE IF NOT EXISTS "support_field_options" (
    "id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "label" VARCHAR(120) NOT NULL,
    "value" VARCHAR(120) NOT NULL,
    "color_tone" VARCHAR(30),
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_field_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_ticket_sequences
CREATE TABLE IF NOT EXISTS "support_ticket_sequences" (
    "year" INTEGER NOT NULL,
    "last_number" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "support_ticket_sequences_pkey" PRIMARY KEY ("year")
);

-- CreateTable: support_tickets
CREATE TABLE IF NOT EXISTS "support_tickets" (
    "id" UUID NOT NULL,
    "ticket_number" VARCHAR(32) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "tenant_id" UUID NOT NULL,
    "tenant_name_snapshot" VARCHAR(200) NOT NULL,
    "tenant_domain_snapshot" VARCHAR(253) NOT NULL,
    "config_scope" "support_config_scope" NOT NULL,
    "creator_user_id" UUID NOT NULL,
    "creator_type" "support_creator_type" NOT NULL,
    "creator_area" VARCHAR(20) NOT NULL,
    "creator_customer_id" UUID,
    "creator_parent_customer_id" UUID,
    "creator_name_snapshot" VARCHAR(200) NOT NULL,
    "creator_email_snapshot" VARCHAR(320) NOT NULL,
    "creator_phone_snapshot" VARCHAR(32),
    "creator_role_snapshot" VARCHAR(120),
    "creator_status_snapshot" VARCHAR(30) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "category_id" UUID NOT NULL,
    "category_name_snapshot" VARCHAR(120) NOT NULL,
    "priority_option_id" UUID,
    "priority_name_snapshot" VARCHAR(120),
    "ticket_type_option_id" UUID,
    "ticket_type_name_snapshot" VARCHAR(120),
    "department_option_id" UUID,
    "department_name_snapshot" VARCHAR(120),
    "status" "support_ticket_status" NOT NULL DEFAULT 'new',
    "pending_reason" VARCHAR(1000),
    "pending_by_type" "support_participant_type",
    "pending_by_id" UUID,
    "pending_at" TIMESTAMPTZ(3),
    "resolution_summary" VARCHAR(2000),
    "settled_by_type" "support_participant_type",
    "settled_by_id" UUID,
    "settled_by_name_snapshot" VARCHAR(200),
    "settled_at" TIMESTAMPTZ(3),
    "rejection_reason" VARCHAR(2000),
    "rejected_by_type" "support_participant_type",
    "rejected_by_id" UUID,
    "rejected_by_name_snapshot" VARCHAR(200),
    "rejected_at" TIMESTAMPTZ(3),
    "reopen_requested_at" TIMESTAMPTZ(3),
    "reopen_request_reason" VARCHAR(1000),
    "reopen_requested_by_id" UUID,
    "reopen_requested_by_name" VARCHAR(200),
    "assigned_owner_id" UUID,
    "assigned_owner_name_snapshot" VARCHAR(200),
    "assigned_at" TIMESTAMPTZ(3),
    "assigned_tenant_staff_id" UUID,
    "assigned_tenant_staff_name" VARCHAR(200),
    "last_message_at" TIMESTAMPTZ(3),
    "last_response_at" TIMESTAMPTZ(3),
    "last_message_preview" VARCHAR(240),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_ticket_field_values
CREATE TABLE IF NOT EXISTS "support_ticket_field_values" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "field_id" UUID NOT NULL,
    "field_key_snapshot" VARCHAR(80) NOT NULL,
    "field_label_snapshot" VARCHAR(120) NOT NULL,
    "field_type_snapshot" "support_field_type" NOT NULL,
    "option_id" UUID,
    "value_text" TEXT,
    "display_value_snapshot" VARCHAR(1000) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_field_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_ticket_assignments
CREATE TABLE IF NOT EXISTS "support_ticket_assignments" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "assignment_scope" VARCHAR(20) NOT NULL DEFAULT 'platform',
    "previous_owner_id" UUID,
    "previous_owner_name" VARCHAR(200),
    "new_owner_id" UUID,
    "new_owner_name" VARCHAR(200),
    "previous_tenant_user_id" UUID,
    "previous_tenant_user_name" VARCHAR(200),
    "new_tenant_user_id" UUID,
    "new_tenant_user_name" VARCHAR(200),
    "assigned_by_type" "support_participant_type" NOT NULL,
    "assigned_by_id" UUID NOT NULL,
    "assigned_by_name" VARCHAR(200) NOT NULL,
    "reason" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_ticket_status_history
CREATE TABLE IF NOT EXISTS "support_ticket_status_history" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "previous_status" "support_ticket_status",
    "new_status" "support_ticket_status" NOT NULL,
    "changed_by_type" "support_participant_type" NOT NULL,
    "changed_by_id" UUID NOT NULL,
    "changed_by_name" VARCHAR(200) NOT NULL,
    "reason" VARCHAR(2000),
    "is_reopen" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_ticket_activities
CREATE TABLE IF NOT EXISTS "support_ticket_activities" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "action_type" VARCHAR(60) NOT NULL,
    "performed_by_type" "support_participant_type" NOT NULL,
    "performed_by_id" UUID,
    "performed_by_name" VARCHAR(200) NOT NULL,
    "previous_value" VARCHAR(500),
    "new_value" VARCHAR(500),
    "description" VARCHAR(1000) NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_ticket_activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_messages
CREATE TABLE IF NOT EXISTS "support_messages" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "sender_type" "support_participant_type" NOT NULL,
    "sender_user_id" UUID,
    "sender_name_snapshot" VARCHAR(200) NOT NULL,
    "sender_role_snapshot" VARCHAR(120),
    "message_type" "support_message_type" NOT NULL DEFAULT 'text',
    "body" TEXT NOT NULL,
    "client_message_id" VARCHAR(100),
    "delivery_state" "support_delivery_state" NOT NULL DEFAULT 'sent',
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_message_receipts
CREATE TABLE IF NOT EXISTS "support_message_receipts" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "recipient_type" "support_participant_type" NOT NULL,
    "recipient_user_id" UUID NOT NULL,
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_message_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable: support_attachments
CREATE TABLE IF NOT EXISTS "support_attachments" (
    "id" UUID NOT NULL,
    "ticket_id" UUID,
    "message_id" UUID,
    "tenant_id" UUID NOT NULL,
    "uploader_type" "support_participant_type" NOT NULL,
    "uploader_user_id" UUID NOT NULL,
    "storage_backend" VARCHAR(20) NOT NULL,
    "bucket_name" VARCHAR(63) NOT NULL,
    "storage_key" VARCHAR(1024) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(127) NOT NULL,
    "extension" VARCHAR(20) NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "is_image" BOOLEAN NOT NULL DEFAULT false,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" CHAR(64) NOT NULL,
    "scan_status" VARCHAR(30) NOT NULL DEFAULT 'clean',
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_attachments_pkey" PRIMARY KEY ("id")
);

-- Unique Indexes & Performance Indexes
CREATE INDEX IF NOT EXISTS "support_settings_scope_tenant_id_idx" ON "support_settings"("scope", "tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "support_settings_platform_unique" ON "support_settings"("scope") WHERE "scope" = 'platform';
CREATE UNIQUE INDEX IF NOT EXISTS "support_settings_tenant_unique" ON "support_settings"("tenant_id") WHERE "scope" = 'tenant';

CREATE INDEX IF NOT EXISTS "support_categories_scope_tenant_id_is_active_display_order_idx" ON "support_categories"("scope", "tenant_id", "is_active", "display_order");
CREATE UNIQUE INDEX IF NOT EXISTS "support_categories_platform_name_unique" ON "support_categories"(lower("name")) WHERE "scope" = 'platform';
CREATE UNIQUE INDEX IF NOT EXISTS "support_categories_tenant_name_unique" ON "support_categories"("tenant_id", lower("name")) WHERE "scope" = 'tenant';
CREATE UNIQUE INDEX IF NOT EXISTS "support_categories_platform_slug_unique" ON "support_categories"(lower("slug")) WHERE "scope" = 'platform';
CREATE UNIQUE INDEX IF NOT EXISTS "support_categories_tenant_slug_unique" ON "support_categories"("tenant_id", lower("slug")) WHERE "scope" = 'tenant';

CREATE INDEX IF NOT EXISTS "support_form_fields_scope_tenant_id_is_active_display_order_idx" ON "support_form_fields"("scope", "tenant_id", "is_active", "display_order");
CREATE UNIQUE INDEX IF NOT EXISTS "support_form_fields_platform_key_unique" ON "support_form_fields"(lower("field_key")) WHERE "scope" = 'platform';
CREATE UNIQUE INDEX IF NOT EXISTS "support_form_fields_tenant_key_unique" ON "support_form_fields"("tenant_id", lower("field_key")) WHERE "scope" = 'tenant';
CREATE UNIQUE INDEX IF NOT EXISTS "support_form_fields_platform_label_unique" ON "support_form_fields"(lower("label")) WHERE "scope" = 'platform';
CREATE UNIQUE INDEX IF NOT EXISTS "support_form_fields_tenant_label_unique" ON "support_form_fields"("tenant_id", lower("label")) WHERE "scope" = 'tenant';

CREATE INDEX IF NOT EXISTS "support_field_options_field_id_is_active_display_order_idx" ON "support_field_options"("field_id", "is_active", "display_order");
CREATE UNIQUE INDEX IF NOT EXISTS "support_field_options_value_unique" ON "support_field_options"("field_id", lower("value"));
CREATE UNIQUE INDEX IF NOT EXISTS "support_field_options_label_unique" ON "support_field_options"("field_id", lower("label"));

CREATE UNIQUE INDEX IF NOT EXISTS "support_tickets_ticket_number_key" ON "support_tickets"("ticket_number");
CREATE UNIQUE INDEX IF NOT EXISTS "support_tickets_idempotency_unique" ON "support_tickets"("tenant_id", "creator_user_id", "idempotency_key") WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_status_created_at_idx" ON "support_tickets"("tenant_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_creator_user_id_created_at_idx" ON "support_tickets"("tenant_id", "creator_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_creator_customer_id_created_at_idx" ON "support_tickets"("tenant_id", "creator_customer_id", "created_at");
CREATE INDEX IF NOT EXISTS "support_tickets_tenant_id_creator_parent_customer_id_created_at_idx" ON "support_tickets"("tenant_id", "creator_parent_customer_id", "created_at");
CREATE INDEX IF NOT EXISTS "support_tickets_assigned_owner_id_status_updated_at_idx" ON "support_tickets"("assigned_owner_id", "status", "updated_at");
CREATE INDEX IF NOT EXISTS "support_tickets_status_updated_at_idx" ON "support_tickets"("status", "updated_at");
CREATE INDEX IF NOT EXISTS "support_tickets_category_id_idx" ON "support_tickets"("category_id");
CREATE INDEX IF NOT EXISTS "support_tickets_priority_option_id_idx" ON "support_tickets"("priority_option_id");
CREATE INDEX IF NOT EXISTS "support_tickets_last_message_at_idx" ON "support_tickets"("last_message_at");

CREATE UNIQUE INDEX IF NOT EXISTS "support_ticket_field_values_ticket_id_field_id_key" ON "support_ticket_field_values"("ticket_id", "field_id");
CREATE INDEX IF NOT EXISTS "support_ticket_field_values_field_id_idx" ON "support_ticket_field_values"("field_id");
CREATE INDEX IF NOT EXISTS "support_ticket_field_values_option_id_idx" ON "support_ticket_field_values"("option_id");

CREATE INDEX IF NOT EXISTS "support_ticket_assignments_ticket_id_created_at_idx" ON "support_ticket_assignments"("ticket_id", "created_at");
CREATE INDEX IF NOT EXISTS "support_ticket_assignments_new_owner_id_idx" ON "support_ticket_assignments"("new_owner_id");

CREATE INDEX IF NOT EXISTS "support_ticket_status_history_ticket_id_created_at_idx" ON "support_ticket_status_history"("ticket_id", "created_at");

CREATE INDEX IF NOT EXISTS "support_ticket_activities_ticket_id_created_at_idx" ON "support_ticket_activities"("ticket_id", "created_at");

CREATE INDEX IF NOT EXISTS "support_messages_ticket_id_created_at_id_idx" ON "support_messages"("ticket_id", "created_at", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "support_messages_client_idempotency_unique" ON "support_messages"("ticket_id", "sender_type", "sender_user_id", "client_message_id") WHERE "client_message_id" IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "support_message_receipts_message_id_recipient_type_recipient_user_id_key" ON "support_message_receipts"("message_id", "recipient_type", "recipient_user_id");
CREATE INDEX IF NOT EXISTS "support_message_receipts_ticket_id_recipient_type_recipient_user_id_read_at_idx" ON "support_message_receipts"("ticket_id", "recipient_type", "recipient_user_id", "read_at");

CREATE UNIQUE INDEX IF NOT EXISTS "support_attachments_storage_key_key" ON "support_attachments"("storage_key");
CREATE INDEX IF NOT EXISTS "support_attachments_ticket_id_created_at_idx" ON "support_attachments"("ticket_id", "created_at");
CREATE INDEX IF NOT EXISTS "support_attachments_message_id_idx" ON "support_attachments"("message_id");
CREATE INDEX IF NOT EXISTS "support_attachments_status_expires_at_idx" ON "support_attachments"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "support_attachments_tenant_id_uploader_type_uploader_user_id_idx" ON "support_attachments"("tenant_id", "uploader_type", "uploader_user_id");

-- Foreign Keys & CHECK Constraints (idempotent)
DO $$ BEGIN ALTER TABLE "support_settings" ADD CONSTRAINT "support_settings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_settings" ADD CONSTRAINT "support_settings_scope_tenant_check" CHECK (("scope" = 'platform' AND "tenant_id" IS NULL) OR ("scope" = 'tenant' AND "tenant_id" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_settings" ADD CONSTRAINT "support_settings_size_check" CHECK ("max_attachment_size_bytes" BETWEEN 1024 AND 52428800); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_settings" ADD CONSTRAINT "support_settings_count_check" CHECK ("max_attachments_per_message" BETWEEN 1 AND 10); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_categories" ADD CONSTRAINT "support_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_categories" ADD CONSTRAINT "support_categories_scope_tenant_check" CHECK (("scope" = 'platform' AND "tenant_id" IS NULL) OR ("scope" = 'tenant' AND "tenant_id" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_form_fields" ADD CONSTRAINT "support_form_fields_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_form_fields" ADD CONSTRAINT "support_form_fields_scope_tenant_check" CHECK (("scope" = 'platform' AND "tenant_id" IS NULL) OR ("scope" = 'tenant' AND "tenant_id" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_field_options" ADD CONSTRAINT "support_field_options_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "support_form_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "support_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_priority_option_id_fkey" FOREIGN KEY ("priority_option_id") REFERENCES "support_field_options"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_ticket_type_option_id_fkey" FOREIGN KEY ("ticket_type_option_id") REFERENCES "support_field_options"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_department_option_id_fkey" FOREIGN KEY ("department_option_id") REFERENCES "support_field_options"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assigned_owner_id_fkey" FOREIGN KEY ("assigned_owner_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_ticket_field_values" ADD CONSTRAINT "support_ticket_field_values_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_ticket_field_values" ADD CONSTRAINT "support_ticket_field_values_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "support_form_fields"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_ticket_field_values" ADD CONSTRAINT "support_ticket_field_values_option_id_fkey" FOREIGN KEY ("option_id") REFERENCES "support_field_options"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_ticket_assignments" ADD CONSTRAINT "support_ticket_assignments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_ticket_assignments" ADD CONSTRAINT "support_ticket_assignments_previous_owner_id_fkey" FOREIGN KEY ("previous_owner_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_ticket_assignments" ADD CONSTRAINT "support_ticket_assignments_new_owner_id_fkey" FOREIGN KEY ("new_owner_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_ticket_status_history" ADD CONSTRAINT "support_ticket_status_history_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_ticket_activities" ADD CONSTRAINT "support_ticket_activities_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_message_receipts" ADD CONSTRAINT "support_message_receipts_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "support_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "support_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "support_attachments" ADD CONSTRAINT "support_attachments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Mirror of platform.support.* in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "platform_permissions" ("key", "module_key", "action", "label", "description", "sort_order") VALUES
  ('platform.support.view', 'platform.support', 'view', 'View support tickets', 'Open the Support Dashboard and view tickets assigned to you.', 1010),
  ('platform.support.view_all', 'platform.support', 'view_all', 'View all support tickets', 'Administrative permission to access every tenant''s support tickets regardless of assignment.', 1020),
  ('platform.support.reply', 'platform.support', 'reply', 'Reply in support chat', 'Send messages and attachments inside accessible support conversations.', 1030),
  ('platform.support.assign', 'platform.support', 'assign', 'Assign support tickets', 'Assign and reassign support tickets to eligible Platform Owners.', 1040),
  ('platform.support.manage_status', 'platform.support', 'manage_status', 'Manage ticket statuses', 'Update ticket status (Pending, In Progress, Settled, Rejected) and reopen settled tickets.', 1050),
  ('platform.support.config', 'platform.support', 'config', 'Manage support configuration', 'Manage platform support categories, dropdown options, custom fields and attachment limits.', 1060)
ON CONFLICT ("key") DO UPDATE SET
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";

-- Seed default Platform-level Support Settings, Categories, Fields, and Options (idempotent)
INSERT INTO "support_settings" (
  "id", "scope", "tenant_id", "allowed_image_mime_types", "allowed_file_extensions",
  "max_attachment_size_bytes", "max_attachments_per_message"
)
SELECT
  gen_random_uuid(),
  'platform'::"support_config_scope",
  NULL,
  '["image/jpeg","image/png","image/webp","image/gif"]'::jsonb,
  '["pdf","doc","docx","xls","xlsx","csv","txt","zip"]'::jsonb,
  10485760,
  5
WHERE NOT EXISTS (SELECT 1 FROM "support_settings" WHERE "scope" = 'platform');

INSERT INTO "support_categories" ("id", "scope", "tenant_id", "name", "slug", "description", "is_active", "display_order")
SELECT gen_random_uuid(), 'platform'::"support_config_scope", NULL, v."name", v."slug", v."description", true, v."ord"
FROM (VALUES
  ('Wallet Balance', 'wallet-balance', 'Questions or discrepancies regarding wallet credits and balances.', 10),
  ('Payout', 'payout', 'Withdrawal requests, payout schedules, bank settlements, and tax details.', 20),
  ('Bug / Technical Issue', 'bug-technical-issue', 'Software defects, API failures, upload problems, or system errors.', 30),
  ('General Question', 'general-question', 'General inquiries about platform usage, accounts, or onboarding.', 40),
  ('Suggestion', 'suggestion', 'Product feedback, workflow ideas, and enhancement requests.', 50)
) AS v("name", "slug", "description", "ord")
WHERE NOT EXISTS (
  SELECT 1 FROM "support_categories" c WHERE c."scope" = 'platform' AND lower(c."slug") = lower(v."slug")
);

INSERT INTO "support_form_fields" ("id", "scope", "tenant_id", "field_key", "label", "field_type", "is_system", "is_required", "is_active", "display_order", "help_text")
SELECT gen_random_uuid(), 'platform'::"support_config_scope", NULL, v."field_key", v."label", v."field_type"::"support_field_type", true, v."is_required", true, v."ord", v."help_text"
FROM (VALUES
  ('priority', 'Ticket Priority', 'dropdown', true, 10, 'Select the urgency level for this support ticket.'),
  ('ticket_type', 'Ticket Type', 'dropdown', true, 20, 'Choose the type of support request.'),
  ('department', 'Support Department', 'dropdown', false, 30, 'Route this request to the relevant support team.')
) AS v("field_key", "label", "field_type", "is_required", "ord", "help_text")
WHERE NOT EXISTS (
  SELECT 1 FROM "support_form_fields" f WHERE f."scope" = 'platform' AND lower(f."field_key") = lower(v."field_key")
);

-- Seed default options for Platform system dropdown fields
INSERT INTO "support_field_options" ("id", "field_id", "label", "value", "color_tone", "is_default", "is_active", "display_order")
SELECT gen_random_uuid(), f."id", v."label", v."val", v."tone", v."is_def", true, v."ord"
FROM "support_form_fields" f
JOIN (VALUES
  ('priority', 'Low', 'low', 'neutral', false, 10),
  ('priority', 'Medium', 'medium', 'info', true, 20),
  ('priority', 'High', 'high', 'warning', false, 30),
  ('priority', 'Urgent', 'urgent', 'danger', false, 40),
  ('ticket_type', 'Question', 'question', 'neutral', true, 10),
  ('ticket_type', 'Technical Issue', 'technical-issue', 'warning', false, 20),
  ('ticket_type', 'Account Issue', 'account-issue', 'info', false, 30),
  ('ticket_type', 'Payment Issue', 'payment-issue', 'danger', false, 40),
  ('ticket_type', 'Feature Request', 'feature-request', 'success', false, 50),
  ('department', 'Technical Support', 'technical-support', 'info', false, 10),
  ('department', 'Payment Support', 'payment-support', 'warning', false, 20),
  ('department', 'Account Support', 'account-support', 'neutral', false, 30),
  ('department', 'General Support', 'general-support', 'neutral', true, 40)
) AS v("field_key", "label", "val", "tone", "is_def", "ord")
  ON f."scope" = 'platform' AND lower(f."field_key") = v."field_key"
WHERE NOT EXISTS (
  SELECT 1 FROM "support_field_options" o WHERE o."field_id" = f."id" AND lower(o."value") = lower(v."val")
);

-- Backfill exclusive independent starter Support Configuration for existing tenants
INSERT INTO "support_settings" (
  "id", "scope", "tenant_id", "allowed_image_mime_types", "allowed_file_extensions",
  "max_attachment_size_bytes", "max_attachments_per_message"
)
SELECT
  gen_random_uuid(),
  'tenant'::"support_config_scope",
  t."id",
  '["image/jpeg","image/png","image/webp","image/gif"]'::jsonb,
  '["pdf","doc","docx","xls","xlsx","csv","txt","zip"]'::jsonb,
  10485760,
  5
FROM "tenants" t
WHERE NOT EXISTS (
  SELECT 1 FROM "support_settings" s WHERE s."scope" = 'tenant' AND s."tenant_id" = t."id"
);

INSERT INTO "support_categories" ("id", "scope", "tenant_id", "name", "slug", "description", "is_active", "display_order")
SELECT gen_random_uuid(), 'tenant'::"support_config_scope", t."id", v."name", v."slug", v."description", true, v."ord"
FROM "tenants" t
CROSS JOIN (VALUES
  ('Wallet Balance', 'wallet-balance', 'Questions or discrepancies regarding wallet credits and balances.', 10),
  ('Payout', 'payout', 'Withdrawal requests, payout schedules, bank settlements, and tax details.', 20),
  ('Bug / Technical Issue', 'bug-technical-issue', 'Software defects, API failures, upload problems, or system errors.', 30),
  ('General Question', 'general-question', 'General inquiries about workspace usage, accounts, or onboarding.', 40),
  ('Suggestion', 'suggestion', 'Product feedback, workflow ideas, and enhancement requests.', 50)
) AS v("name", "slug", "description", "ord")
WHERE NOT EXISTS (
  SELECT 1 FROM "support_categories" c
  WHERE c."scope" = 'tenant' AND c."tenant_id" = t."id" AND lower(c."slug") = lower(v."slug")
);

INSERT INTO "support_form_fields" ("id", "scope", "tenant_id", "field_key", "label", "field_type", "is_system", "is_required", "is_active", "display_order", "help_text")
SELECT gen_random_uuid(), 'tenant'::"support_config_scope", t."id", v."field_key", v."label", v."field_type"::"support_field_type", true, v."is_required", true, v."ord", v."help_text"
FROM "tenants" t
CROSS JOIN (VALUES
  ('priority', 'Ticket Priority', 'dropdown', true, 10, 'Select the urgency level for this support ticket.'),
  ('ticket_type', 'Ticket Type', 'dropdown', true, 20, 'Choose the type of support request.'),
  ('department', 'Support Department', 'dropdown', false, 30, 'Route this request to the relevant support team.')
) AS v("field_key", "label", "field_type", "is_required", "ord", "help_text")
WHERE NOT EXISTS (
  SELECT 1 FROM "support_form_fields" f
  WHERE f."scope" = 'tenant' AND f."tenant_id" = t."id" AND lower(f."field_key") = lower(v."field_key")
);

INSERT INTO "support_field_options" ("id", "field_id", "label", "value", "color_tone", "is_default", "is_active", "display_order")
SELECT gen_random_uuid(), f."id", v."label", v."val", v."tone", v."is_def", true, v."ord"
FROM "support_form_fields" f
JOIN (VALUES
  ('priority', 'Low', 'low', 'neutral', false, 10),
  ('priority', 'Medium', 'medium', 'info', true, 20),
  ('priority', 'High', 'high', 'warning', false, 30),
  ('priority', 'Urgent', 'urgent', 'danger', false, 40),
  ('ticket_type', 'Question', 'question', 'neutral', true, 10),
  ('ticket_type', 'Technical Issue', 'technical-issue', 'warning', false, 20),
  ('ticket_type', 'Account Issue', 'account-issue', 'info', false, 30),
  ('ticket_type', 'Payment Issue', 'payment-issue', 'danger', false, 40),
  ('ticket_type', 'Feature Request', 'feature-request', 'success', false, 50),
  ('department', 'Technical Support', 'technical-support', 'info', false, 10),
  ('department', 'Payment Support', 'payment-support', 'warning', false, 20),
  ('department', 'Account Support', 'account-support', 'neutral', false, 30),
  ('department', 'General Support', 'general-support', 'neutral', true, 40)
) AS v("field_key", "label", "val", "tone", "is_def", "ord")
  ON f."scope" = 'tenant' AND lower(f."field_key") = v."field_key"
WHERE NOT EXISTS (
  SELECT 1 FROM "support_field_options" o WHERE o."field_id" = f."id" AND lower(o."value") = lower(v."val")
);
