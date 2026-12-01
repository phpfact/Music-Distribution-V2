-- CreateEnum (idempotent)
DO $$ BEGIN CREATE TYPE "plan_status" AS ENUM ('active', 'archived'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "billing_interval_unit" AS ENUM ('day', 'month', 'year'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "subscription_status" AS ENUM ('trialing', 'active', 'past_due', 'expired', 'canceled'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "subscription_invoice_action" AS ENUM ('assign', 'upgrade', 'downgrade', 'renew', 'reactivate'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "invoice_status" AS ENUM ('paid', 'void'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE "coupon_discount_type" AS ENUM ('percentage', 'fixed_amount'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AlterTable: plans
ALTER TABLE "plans"
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "status" "plan_status" NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS "price_minor" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS "interval_unit" "billing_interval_unit" NOT NULL DEFAULT 'month',
  ADD COLUMN IF NOT EXISTS "interval_count" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "trial_days" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "storage_limit_gb" INTEGER,
  ADD COLUMN IF NOT EXISTS "max_sub_tenants" INTEGER,
  ADD COLUMN IF NOT EXISTS "max_customers" INTEGER;

-- AlterTable: tenants
ALTER TABLE "tenants"
  ADD COLUMN IF NOT EXISTS "storage_used_bytes" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "storage_reconciled_at" TIMESTAMPTZ(3);

-- CreateTable: tenant_subscriptions
CREATE TABLE IF NOT EXISTS "tenant_subscriptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" "subscription_status" NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "current_period_start" TIMESTAMPTZ(3) NOT NULL,
    "current_period_end" TIMESTAMPTZ(3) NOT NULL,
    "canceled_at" TIMESTAMPTZ(3),
    "suspended_at" TIMESTAMPTZ(3),
    "status_reason" VARCHAR(500),
    "auto_renew" BOOLEAN NOT NULL DEFAULT true,
    "plan_code_snapshot" VARCHAR(50) NOT NULL,
    "plan_name_snapshot" VARCHAR(100) NOT NULL,
    "price_minor_snapshot" INTEGER NOT NULL,
    "currency_snapshot" VARCHAR(3) NOT NULL,
    "interval_unit_snapshot" "billing_interval_unit" NOT NULL,
    "interval_count_snapshot" INTEGER NOT NULL,
    "storage_limit_gb_snapshot" INTEGER,
    "max_sub_tenants_snapshot" INTEGER,
    "max_customers_snapshot" INTEGER,
    "storage_limit_gb_override" INTEGER,
    "override_storage_unlimited" BOOLEAN NOT NULL DEFAULT false,
    "max_sub_tenants_override" INTEGER,
    "override_sub_tenants_unlimited" BOOLEAN NOT NULL DEFAULT false,
    "max_customers_override" INTEGER,
    "override_customers_unlimited" BOOLEAN NOT NULL DEFAULT false,
    "override_notes" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable: subscription_invoices
CREATE TABLE IF NOT EXISTS "subscription_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "action" "subscription_invoice_action" NOT NULL,
    "plan_code_snapshot" VARCHAR(50) NOT NULL,
    "plan_name_snapshot" VARCHAR(100) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "subtotal_minor" INTEGER NOT NULL,
    "discount_minor" INTEGER NOT NULL DEFAULT 0,
    "total_minor" INTEGER NOT NULL,
    "coupon_id" UUID,
    "coupon_code_snapshot" VARCHAR(64),
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "status" "invoice_status" NOT NULL DEFAULT 'paid',
    "issued_by_actor_type" "audit_actor_type" NOT NULL,
    "issued_by_actor_id" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscription_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable: coupons
CREATE TABLE IF NOT EXISTS "coupons" (
    "id" UUID NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "description" VARCHAR(500),
    "discount_type" "coupon_discount_type" NOT NULL,
    "discount_value" INTEGER NOT NULL,
    "currency" VARCHAR(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" TIMESTAMPTZ(3),
    "valid_until" TIMESTAMPTZ(3),
    "max_redemptions" INTEGER,
    "redemption_count" INTEGER NOT NULL DEFAULT 0,
    "per_tenant_limit" INTEGER DEFAULT 1,
    "min_plan_amount_minor" INTEGER,
    "applies_to_all_plans" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable: coupon_plans
CREATE TABLE IF NOT EXISTS "coupon_plans" (
    "coupon_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,

    CONSTRAINT "coupon_plans_pkey" PRIMARY KEY ("coupon_id", "plan_id")
);

-- CreateTable: coupon_redemptions
CREATE TABLE IF NOT EXISTS "coupon_redemptions" (
    "id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "subscription_id" UUID NOT NULL,
    "invoice_id" UUID,
    "coupon_code_snapshot" VARCHAR(64) NOT NULL,
    "discount_type_snapshot" "coupon_discount_type" NOT NULL,
    "discount_value_snapshot" INTEGER NOT NULL,
    "original_amount_minor" INTEGER NOT NULL,
    "discount_applied_minor" INTEGER NOT NULL,
    "final_amount_minor" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "redeemed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);

-- Indexes
CREATE INDEX IF NOT EXISTS "plans_status_idx" ON "plans"("status");
CREATE INDEX IF NOT EXISTS "plans_is_default_idx" ON "plans"("is_default");
CREATE UNIQUE INDEX IF NOT EXISTS "plans_single_default_key" ON "plans"("is_default") WHERE "is_default" = true;

CREATE UNIQUE INDEX IF NOT EXISTS "tenant_subscriptions_tenant_id_key" ON "tenant_subscriptions"("tenant_id");
CREATE INDEX IF NOT EXISTS "tenant_subscriptions_status_idx" ON "tenant_subscriptions"("status");
CREATE INDEX IF NOT EXISTS "tenant_subscriptions_current_period_end_idx" ON "tenant_subscriptions"("current_period_end");
CREATE INDEX IF NOT EXISTS "tenant_subscriptions_status_current_period_end_idx" ON "tenant_subscriptions"("status", "current_period_end");
CREATE INDEX IF NOT EXISTS "tenant_subscriptions_plan_id_idx" ON "tenant_subscriptions"("plan_id");

CREATE INDEX IF NOT EXISTS "subscription_invoices_tenant_id_created_at_idx" ON "subscription_invoices"("tenant_id", "created_at");
CREATE INDEX IF NOT EXISTS "subscription_invoices_subscription_id_created_at_idx" ON "subscription_invoices"("subscription_id", "created_at");
CREATE INDEX IF NOT EXISTS "subscription_invoices_coupon_id_idx" ON "subscription_invoices"("coupon_id");

CREATE UNIQUE INDEX IF NOT EXISTS "coupons_code_key" ON "coupons"("code");
CREATE INDEX IF NOT EXISTS "coupons_is_active_idx" ON "coupons"("is_active");
CREATE INDEX IF NOT EXISTS "coupons_valid_from_valid_until_idx" ON "coupons"("valid_from", "valid_until");

CREATE INDEX IF NOT EXISTS "coupon_plans_plan_id_idx" ON "coupon_plans"("plan_id");

CREATE INDEX IF NOT EXISTS "coupon_redemptions_coupon_id_tenant_id_idx" ON "coupon_redemptions"("coupon_id", "tenant_id");
CREATE INDEX IF NOT EXISTS "coupon_redemptions_tenant_id_redeemed_at_idx" ON "coupon_redemptions"("tenant_id", "redeemed_at");
CREATE INDEX IF NOT EXISTS "coupon_redemptions_coupon_id_redeemed_at_idx" ON "coupon_redemptions"("coupon_id", "redeemed_at");

-- Foreign keys
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "tenant_subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "platform_owners"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupon_plans" ADD CONSTRAINT "coupon_plans_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupon_plans" ADD CONSTRAINT "coupon_plans_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "tenant_subscriptions"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "subscription_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Check constraints
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_price_minor_check" CHECK ("price_minor" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_interval_count_check" CHECK ("interval_count" >= 1); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_trial_days_check" CHECK ("trial_days" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_storage_limit_gb_check" CHECK ("storage_limit_gb" IS NULL OR "storage_limit_gb" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_max_sub_tenants_check" CHECK ("max_sub_tenants" IS NULL OR "max_sub_tenants" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_max_customers_check" CHECK ("max_customers" IS NULL OR "max_customers" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "plans" ADD CONSTRAINT "plans_default_active_check" CHECK (NOT ("is_default" = true AND "status" = 'archived')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "tenants" ADD CONSTRAINT "tenants_storage_used_bytes_check" CHECK ("storage_used_bytes" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_price_check" CHECK ("price_minor_snapshot" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_interval_check" CHECK ("interval_count_snapshot" >= 1); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_period_check" CHECK ("current_period_end" >= "current_period_start"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_override_storage_check" CHECK (("storage_limit_gb_override" IS NULL OR "storage_limit_gb_override" >= 0) AND NOT ("override_storage_unlimited" = true AND "storage_limit_gb_override" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_override_sub_tenants_check" CHECK (("max_sub_tenants_override" IS NULL OR "max_sub_tenants_override" >= 0) AND NOT ("override_sub_tenants_unlimited" = true AND "max_sub_tenants_override" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "tenant_subscriptions" ADD CONSTRAINT "tenant_subscriptions_override_customers_check" CHECK (("max_customers_override" IS NULL OR "max_customers_override" >= 0) AND NOT ("override_customers_unlimited" = true AND "max_customers_override" IS NOT NULL)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "subscription_invoices" ADD CONSTRAINT "subscription_invoices_amounts_check" CHECK ("subtotal_minor" >= 0 AND "discount_minor" >= 0 AND "total_minor" >= 0 AND "discount_minor" <= "subtotal_minor" AND "total_minor" = "subtotal_minor" - "discount_minor"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_code_normalized_check" CHECK ("code" = upper(btrim("code")) AND char_length("code") >= 3); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_discount_value_check" CHECK ("discount_value" > 0 AND ("discount_type" <> 'percentage' OR "discount_value" <= 100)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_currency_check" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_validity_window_check" CHECK ("valid_from" IS NULL OR "valid_until" IS NULL OR "valid_until" >= "valid_from"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_redemption_limits_check" CHECK (("max_redemptions" IS NULL OR "max_redemptions" >= 1) AND "redemption_count" >= 0 AND ("max_redemptions" IS NULL OR "redemption_count" <= "max_redemptions") AND ("per_tenant_limit" IS NULL OR "per_tenant_limit" >= 1)); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "coupons" ADD CONSTRAINT "coupons_min_plan_amount_check" CHECK ("min_plan_amount_minor" IS NULL OR "min_plan_amount_minor" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_amounts_check" CHECK ("original_amount_minor" >= 0 AND "discount_applied_minor" >= 0 AND "final_amount_minor" >= 0 AND "discount_applied_minor" <= "original_amount_minor" AND "final_amount_minor" = "original_amount_minor" - "discount_applied_minor"); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Immutability guard: coupon_redemptions rows can never be mutated once recorded.
CREATE OR REPLACE FUNCTION prevent_coupon_redemption_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'coupon_redemptions records are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "coupon_redemptions_immutable_update" ON "coupon_redemptions";
CREATE TRIGGER "coupon_redemptions_immutable_update"
  BEFORE UPDATE ON "coupon_redemptions"
  FOR EACH ROW EXECUTE FUNCTION prevent_coupon_redemption_update();

-- Seed sensible defaults on the initial Free plan when no subscriptions exist yet.
UPDATE "plans"
SET "description"      = COALESCE("description", 'Starter plan for new workspaces.'),
    "storage_limit_gb" = COALESCE("storage_limit_gb", 5),
    "max_sub_tenants"  = COALESCE("max_sub_tenants", 10),
    "max_customers"    = COALESCE("max_customers", 50)
WHERE "code" = 'free'
  AND NOT EXISTS (SELECT 1 FROM "tenant_subscriptions");

-- Backfill tenant_subscriptions for any pre-existing tenants without one.
INSERT INTO "tenant_subscriptions" (
  "id", "tenant_id", "plan_id", "status", "started_at", "current_period_start",
  "current_period_end", "auto_renew", "plan_code_snapshot", "plan_name_snapshot",
  "price_minor_snapshot", "currency_snapshot", "interval_unit_snapshot",
  "interval_count_snapshot", "storage_limit_gb_snapshot", "max_sub_tenants_snapshot",
  "max_customers_snapshot"
)
SELECT
  gen_random_uuid(),
  t."id",
  p."id",
  'active'::"subscription_status",
  t."created_at",
  t."created_at",
  t."created_at" + INTERVAL '1 month',
  true,
  p."code",
  p."name",
  p."price_minor",
  p."currency",
  p."interval_unit",
  p."interval_count",
  p."storage_limit_gb",
  p."max_sub_tenants",
  p."max_customers"
FROM "tenants" t
JOIN "plans" p ON p."id" = t."plan_id"
WHERE NOT EXISTS (
  SELECT 1 FROM "tenant_subscriptions" ts WHERE ts."tenant_id" = t."id"
);

-- Mirror of platform.subscriptions.* in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "platform_permissions" ("key", "module_key", "action", "label", "description", "sort_order") VALUES
  ('platform.subscriptions.view', 'platform.subscriptions', 'view', 'View subscriptions, plans and coupons', 'Open plans, tenant subscriptions, usage snapshots and coupon codes.', 910),
  ('platform.subscriptions.plans', 'platform.subscriptions', 'plans', 'Manage subscription plans', 'Create, edit, archive, restore and set default subscription plans.', 920),
  ('platform.subscriptions.manage', 'platform.subscriptions', 'manage', 'Manage tenant subscriptions', 'Assign, upgrade, downgrade, renew, suspend, cancel and override tenant subscriptions.', 930),
  ('platform.subscriptions.coupons', 'platform.subscriptions', 'coupons', 'Manage coupon codes', 'Create, activate, deactivate and monitor coupon codes and redemption logs.', 940)
ON CONFLICT ("key") DO UPDATE SET
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";
