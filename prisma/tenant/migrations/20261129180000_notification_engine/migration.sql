-- CreateEnum (idempotent)
DO $$ BEGIN
    CREATE TYPE "announcement_style" AS ENUM ('info', 'success', 'warning', 'danger');
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "tenant_announcements" (
    "id" UUID NOT NULL,
    "source_notification_id" UUID NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "message" TEXT NOT NULL,
    "style" "announcement_style" NOT NULL DEFAULT 'info',
    "priority" INTEGER NOT NULL DEFAULT 10,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "dismissible" BOOLEAN NOT NULL DEFAULT true,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "tenant_announcement_dismissals" (
    "announcement_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "dismissed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_announcement_dismissals_pkey" PRIMARY KEY ("announcement_id","user_id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "software_notifications" (
    "id" UUID NOT NULL,
    "source_notification_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "area" "session_area" NOT NULL,
    "subject" VARCHAR(255) NOT NULL,
    "description" TEXT NOT NULL,
    "notification_type" VARCHAR(50) NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "software_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "push_subscriptions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "area" "session_area" NOT NULL,
    "token" VARCHAR(512) NOT NULL,
    "device_label" VARCHAR(200),
    "user_agent" VARCHAR(500),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "invalid_reason" VARCHAR(255),
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_announcements_source_notification_id_key" ON "tenant_announcements"("source_notification_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "tenant_announcements_is_active_starts_at_ends_at_priority_idx" ON "tenant_announcements"("is_active", "starts_at", "ends_at", "priority");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "tenant_announcement_dismissals_user_id_idx" ON "tenant_announcement_dismissals"("user_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "software_notifications_user_id_area_is_read_created_at_idx" ON "software_notifications"("user_id", "area", "is_read", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "software_notifications_user_id_area_created_at_idx" ON "software_notifications"("user_id", "area", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "software_notifications_source_notification_id_user_id_area_key" ON "software_notifications"("source_notification_id", "user_id", "area");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_token_key" ON "push_subscriptions"("token");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "push_subscriptions_user_id_area_is_active_idx" ON "push_subscriptions"("user_id", "area", "is_active");

-- AddForeignKey / Constraints (idempotent)
DO $$ BEGIN
    ALTER TABLE "tenant_announcement_dismissals" ADD CONSTRAINT "tenant_announcement_dismissals_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "tenant_announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "tenant_announcement_dismissals" ADD CONSTRAINT "tenant_announcement_dismissals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "software_notifications" ADD CONSTRAINT "software_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "tenant_announcements" ADD CONSTRAINT "tenant_announcements_dates_check" CHECK ("starts_at" IS NULL OR "ends_at" IS NULL OR "starts_at" <= "ends_at");
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;
