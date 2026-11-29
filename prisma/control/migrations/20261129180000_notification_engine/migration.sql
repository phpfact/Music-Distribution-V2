-- CreateEnum (idempotent)
DO $$ BEGIN CREATE TYPE "email_config_purpose" AS ENUM ('notification', 'support', 'backup'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "smtp_encryption" AS ENUM ('none', 'ssl', 'tls', 'starttls'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "provider_config_status" AS ENUM ('unconfigured', 'valid', 'invalid', 'disabled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "notification_type" AS ENUM ('general', 'important_announcement', 'scheduled_maintenance', 'new_feature', 'security_alert', 'billing_notice', 'system_update'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "notification_target_mode" AS ENUM ('all_tenants', 'selected_tenants', 'platform_owners', 'individual_users', 'mixed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "notification_overall_status" AS ENUM ('draft', 'queued', 'processing', 'completed', 'partially_failed', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "recipient_scope" AS ENUM ('platform_owner', 'tenant_admin', 'tenant_staff', 'customer_user', 'tenant_announcement'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "delivery_status" AS ENUM ('pending', 'queued', 'sending', 'sent', 'delivered', 'created', 'failed', 'retrying', 'skipped'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "attempt_trigger_source" AS ENUM ('initial', 'auto_retry', 'manual_retry', 'smtp_fallback'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "attempt_status" AS ENUM ('started', 'succeeded', 'failed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "notification_job_status" AS ENUM ('queued', 'processing', 'completed', 'failed', 'dead'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "announcement_style" AS ENUM ('info', 'success', 'warning', 'danger'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "email_configurations" (
    "id" UUID NOT NULL,
    "purpose_key" "email_config_purpose" NOT NULL,
    "account_name" VARCHAR(120) NOT NULL,
    "sender_name" VARCHAR(120) NOT NULL,
    "sender_email" VARCHAR(320) NOT NULL,
    "smtp_host" VARCHAR(253) NOT NULL,
    "smtp_port" INTEGER NOT NULL,
    "smtp_username" VARCHAR(255) NOT NULL,
    "password_secret_ref" VARCHAR(255) NOT NULL,
    "encryption" "smtp_encryption" NOT NULL DEFAULT 'starttls',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_tested_at" TIMESTAMPTZ(3),
    "last_test_ok" BOOLEAN,
    "last_test_message" VARCHAR(500),
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_configurations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "push_provider_configs" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(50) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "status" "provider_config_status" NOT NULL DEFAULT 'unconfigured',
    "project_id" VARCHAR(128),
    "web_api_key" VARCHAR(255),
    "auth_domain" VARCHAR(253),
    "messaging_sender_id" VARCHAR(64),
    "app_id" VARCHAR(128),
    "measurement_id" VARCHAR(64),
    "vapid_public_key" VARCHAR(255),
    "service_account_secret_ref" VARCHAR(255),
    "service_account_client_email_masked" VARCHAR(320),
    "last_validated_at" TIMESTAMPTZ(3),
    "last_validation_ok" BOOLEAN,
    "last_validation_message" VARCHAR(500),
    "updated_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_provider_configs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_channel_configs" (
    "channel_key" VARCHAR(50) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_coming_soon" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_channel_configs_pkey" PRIMARY KEY ("channel_key")
);

CREATE TABLE IF NOT EXISTS "notifications" (
    "id" UUID NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "notification_type" "notification_type" NOT NULL,
    "target_mode" "notification_target_mode" NOT NULL,
    "overall_status" "notification_overall_status" NOT NULL DEFAULT 'queued',
    "announcement_active" BOOLEAN NOT NULL DEFAULT true,
    "announcement_style" "announcement_style",
    "announcement_priority" INTEGER,
    "announcement_start_at" TIMESTAMPTZ(3),
    "announcement_end_at" TIMESTAMPTZ(3),
    "announcement_dismissible" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_selected_tenants" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_name_snapshot" VARCHAR(200) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_selected_tenants_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_selected_channels" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "channel_key" VARCHAR(50) NOT NULL,
    "channel_name_snapshot" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_selected_channels_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_recipients" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "recipient_scope" "recipient_scope" NOT NULL,
    "tenant_id" UUID,
    "tenant_name_snapshot" VARCHAR(200),
    "user_id" UUID NOT NULL,
    "display_name" VARCHAR(200) NOT NULL,
    "email" VARCHAR(320),
    "eligibility_key" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_recipients_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_deliveries" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "tenant_id" UUID,
    "channel_key" VARCHAR(50) NOT NULL,
    "channel_name_snapshot" VARCHAR(100) NOT NULL,
    "status" "delivery_status" NOT NULL DEFAULT 'pending',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(3),
    "provider_name" VARCHAR(80),
    "provider_message_id" VARCHAR(255),
    "failure_reason" VARCHAR(500),
    "last_error" VARCHAR(1000),
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "next_retry_at" TIMESTAMPTZ(3),
    "idempotency_key" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_delivery_attempts" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "trigger_source" "attempt_trigger_source" NOT NULL,
    "retry_request_id" VARCHAR(100),
    "provider_key" VARCHAR(80) NOT NULL,
    "is_fallback" BOOLEAN NOT NULL DEFAULT false,
    "status" "attempt_status" NOT NULL DEFAULT 'started',
    "provider_response_id" VARCHAR(255),
    "failure_reason" VARCHAR(500),
    "error_message" VARCHAR(1000),
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "notification_delivery_attempts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_retry_requests" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(128) NOT NULL,
    "selected_channels" JSONB NOT NULL,
    "include_succeeded" BOOLEAN NOT NULL DEFAULT false,
    "requested_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_retry_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_events" (
    "id" UUID NOT NULL,
    "notification_id" UUID,
    "delivery_id" UUID,
    "tenant_id" UUID,
    "actor_scope" VARCHAR(30),
    "actor_id" VARCHAR(100),
    "channel_key" VARCHAR(50) NOT NULL,
    "event_type" VARCHAR(60) NOT NULL,
    "metadata" JSONB,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_jobs" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "channel_key" VARCHAR(50) NOT NULL,
    "delivery_id" UUID,
    "job_type" VARCHAR(40) NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupe_key" VARCHAR(160) NOT NULL,
    "status" "notification_job_status" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "run_after" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(3),
    "locked_by" VARCHAR(100),
    "last_error" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "notification_jobs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "platform_software_notifications" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "notification_type" "notification_type" NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_software_notifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "platform_push_subscriptions" (
    "id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "token" VARCHAR(512) NOT NULL,
    "device_label" VARCHAR(200),
    "user_agent" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "invalid_reason" VARCHAR(255),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_push_subscriptions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "email_dispatch_logs" (
    "id" UUID NOT NULL,
    "purpose" VARCHAR(40) NOT NULL,
    "recipient_email" VARCHAR(320) NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "status" "delivery_status" NOT NULL DEFAULT 'pending',
    "primary_config_purpose" "email_config_purpose" NOT NULL,
    "used_fallback" BOOLEAN NOT NULL DEFAULT false,
    "primary_attempt_error" VARCHAR(500),
    "backup_attempt_error" VARCHAR(500),
    "provider_message_id" VARCHAR(255),
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_dispatch_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "email_configurations_purpose_key_key" ON "email_configurations"("purpose_key");
CREATE UNIQUE INDEX IF NOT EXISTS "push_provider_configs_provider_key" ON "push_provider_configs"("provider");
CREATE INDEX IF NOT EXISTS "notifications_created_at_idx" ON "notifications"("created_at");
CREATE INDEX IF NOT EXISTS "notifications_overall_status_created_at_idx" ON "notifications"("overall_status", "created_at");
CREATE INDEX IF NOT EXISTS "notifications_notification_type_created_at_idx" ON "notifications"("notification_type", "created_at");
CREATE INDEX IF NOT EXISTS "notifications_created_by_id_idx" ON "notifications"("created_by_id");
CREATE INDEX IF NOT EXISTS "notification_selected_tenants_tenant_id_idx" ON "notification_selected_tenants"("tenant_id");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_selected_tenants_notification_id_tenant_id_key" ON "notification_selected_tenants"("notification_id", "tenant_id");
CREATE INDEX IF NOT EXISTS "notification_selected_channels_channel_key_idx" ON "notification_selected_channels"("channel_key");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_selected_channels_notification_id_channel_key_key" ON "notification_selected_channels"("notification_id", "channel_key");
CREATE INDEX IF NOT EXISTS "notification_recipients_notification_id_idx" ON "notification_recipients"("notification_id");
CREATE INDEX IF NOT EXISTS "notification_recipients_tenant_id_user_id_idx" ON "notification_recipients"("tenant_id", "user_id");
CREATE INDEX IF NOT EXISTS "notification_recipients_recipient_scope_user_id_idx" ON "notification_recipients"("recipient_scope", "user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_recipients_notification_id_eligibility_key_key" ON "notification_recipients"("notification_id", "eligibility_key");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_deliveries_idempotency_key_key" ON "notification_deliveries"("idempotency_key");
CREATE INDEX IF NOT EXISTS "notification_deliveries_notification_id_channel_key_status_idx" ON "notification_deliveries"("notification_id", "channel_key", "status");
CREATE INDEX IF NOT EXISTS "notification_deliveries_tenant_id_channel_key_idx" ON "notification_deliveries"("tenant_id", "channel_key");
CREATE INDEX IF NOT EXISTS "notification_deliveries_status_next_retry_at_idx" ON "notification_deliveries"("status", "next_retry_at");
CREATE INDEX IF NOT EXISTS "notification_deliveries_provider_message_id_idx" ON "notification_deliveries"("provider_message_id");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_deliveries_recipient_id_channel_key_key" ON "notification_deliveries"("recipient_id", "channel_key");
CREATE INDEX IF NOT EXISTS "notification_delivery_attempts_delivery_id_attempt_number_idx" ON "notification_delivery_attempts"("delivery_id", "attempt_number");
CREATE INDEX IF NOT EXISTS "notification_delivery_attempts_notification_id_started_at_idx" ON "notification_delivery_attempts"("notification_id", "started_at");
CREATE INDEX IF NOT EXISTS "notification_delivery_attempts_retry_request_id_idx" ON "notification_delivery_attempts"("retry_request_id");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_retry_requests_idempotency_key_key" ON "notification_retry_requests"("idempotency_key");
CREATE INDEX IF NOT EXISTS "notification_retry_requests_notification_id_created_at_idx" ON "notification_retry_requests"("notification_id", "created_at");
CREATE INDEX IF NOT EXISTS "notification_events_notification_id_occurred_at_idx" ON "notification_events"("notification_id", "occurred_at");
CREATE INDEX IF NOT EXISTS "notification_events_delivery_id_occurred_at_idx" ON "notification_events"("delivery_id", "occurred_at");
CREATE INDEX IF NOT EXISTS "notification_events_tenant_id_channel_key_occurred_at_idx" ON "notification_events"("tenant_id", "channel_key", "occurred_at");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_jobs_dedupe_key_key" ON "notification_jobs"("dedupe_key");
CREATE INDEX IF NOT EXISTS "notification_jobs_status_run_after_channel_key_idx" ON "notification_jobs"("status", "run_after", "channel_key");
CREATE INDEX IF NOT EXISTS "notification_jobs_notification_id_channel_key_idx" ON "notification_jobs"("notification_id", "channel_key");
CREATE INDEX IF NOT EXISTS "platform_software_notifications_owner_id_is_read_created_at_idx" ON "platform_software_notifications"("owner_id", "is_read", "created_at");
CREATE INDEX IF NOT EXISTS "platform_software_notifications_owner_id_created_at_idx" ON "platform_software_notifications"("owner_id", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "platform_software_notifications_notification_id_owner_id_key" ON "platform_software_notifications"("notification_id", "owner_id");
CREATE UNIQUE INDEX IF NOT EXISTS "platform_push_subscriptions_token_key" ON "platform_push_subscriptions"("token");
CREATE INDEX IF NOT EXISTS "platform_push_subscriptions_owner_id_is_active_idx" ON "platform_push_subscriptions"("owner_id", "is_active");
CREATE INDEX IF NOT EXISTS "email_dispatch_logs_purpose_created_at_idx" ON "email_dispatch_logs"("purpose", "created_at");
CREATE INDEX IF NOT EXISTS "email_dispatch_logs_provider_message_id_idx" ON "email_dispatch_logs"("provider_message_id");

-- AddForeignKey / Constraints (idempotent)
DO $$ BEGIN ALTER TABLE "email_configurations" ADD CONSTRAINT "email_configurations_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "push_provider_configs" ADD CONSTRAINT "push_provider_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_channel_configs" ADD CONSTRAINT "notification_channel_configs_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notifications" ADD CONSTRAINT "notifications_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_selected_tenants" ADD CONSTRAINT "notification_selected_tenants_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_selected_tenants" ADD CONSTRAINT "notification_selected_tenants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_selected_channels" ADD CONSTRAINT "notification_selected_channels_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_recipients" ADD CONSTRAINT "notification_recipients_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "notification_recipients"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_delivery_attempts" ADD CONSTRAINT "notification_delivery_attempts_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_delivery_attempts" ADD CONSTRAINT "notification_delivery_attempts_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_retry_requests" ADD CONSTRAINT "notification_retry_requests_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_retry_requests" ADD CONSTRAINT "notification_retry_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_jobs" ADD CONSTRAINT "notification_jobs_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notification_jobs" ADD CONSTRAINT "notification_jobs_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "platform_software_notifications" ADD CONSTRAINT "platform_software_notifications_notification_id_fkey" FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "platform_software_notifications" ADD CONSTRAINT "platform_software_notifications_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "platform_software_notifications" ADD CONSTRAINT "platform_software_notifications_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "platform_owners"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "platform_push_subscriptions" ADD CONSTRAINT "platform_push_subscriptions_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "platform_owners"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "email_configurations" ADD CONSTRAINT "email_configurations_smtp_port_check" CHECK ("smtp_port" BETWEEN 1 AND 65535); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "notifications" ADD CONSTRAINT "notifications_announcement_dates_check" CHECK ("announcement_start_at" IS NULL OR "announcement_end_at" IS NULL OR "announcement_start_at" <= "announcement_end_at"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Mirror of platform.notifications.* in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "platform_permissions" ("key", "module_key", "action", "label", "description", "sort_order") VALUES
  ('platform.notifications.view', 'platform.notifications', 'view', 'View notifications', 'Open notification history, delivery statuses and attempt details.', 810),
  ('platform.notifications.create', 'platform.notifications', 'create', 'Create and send notifications', 'Compose and dispatch multi-channel notifications to eligible tenants and users.', 820),
  ('platform.notifications.retry', 'platform.notifications', 'retry', 'Retry and manage notifications', 'Retry eligible failed channels and manage announcement visibility.', 830),
  ('platform.notifications.settings', 'platform.notifications', 'settings', 'Manage notification settings', 'Configure Email SMTP accounts, Firebase FCM push settings and channel switches.', 840)
ON CONFLICT ("key") DO UPDATE SET
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";

-- Seed default channel registry entries with exact required UI names.
INSERT INTO "notification_channel_configs" ("channel_key", "display_name", "enabled", "is_coming_soon") VALUES
  ('email', 'Email', true, false),
  ('sms', 'SMS', false, true),
  ('push_notification', 'Push Notification', true, false),
  ('announcement_bar', 'Announcement Bar', true, false),
  ('software_notification', 'Software Notification', true, false)
ON CONFLICT ("channel_key") DO NOTHING;

-- Seed default unconfigured Firebase FCM provider record.
INSERT INTO "push_provider_configs" ("id", "provider", "enabled", "status") VALUES
  ('01950000-0000-7000-8000-00000000f001', 'firebase_fcm', false, 'unconfigured')
ON CONFLICT ("provider") DO NOTHING;
