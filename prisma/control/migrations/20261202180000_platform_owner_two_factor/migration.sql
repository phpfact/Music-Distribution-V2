-- Add Two-Factor Authentication (TOTP) columns to platform_owners.
-- Active and pending setup secrets are kept separate and stored encrypted in `secrets`.

ALTER TABLE "platform_owners"
  ADD COLUMN IF NOT EXISTS "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "two_factor_secret_id" UUID,
  ADD COLUMN IF NOT EXISTS "two_factor_pending_secret_id" UUID,
  ADD COLUMN IF NOT EXISTS "two_factor_pending_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "two_factor_enabled_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "two_factor_last_step" INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'platform_owners_two_factor_active_secret_chk'
  ) THEN
    ALTER TABLE "platform_owners"
      ADD CONSTRAINT "platform_owners_two_factor_active_secret_chk"
      CHECK (NOT "two_factor_enabled" OR "two_factor_secret_id" IS NOT NULL);
  END IF;
END $$;
