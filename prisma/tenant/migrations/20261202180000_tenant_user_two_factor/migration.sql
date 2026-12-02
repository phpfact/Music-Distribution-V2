-- Add Two-Factor Authentication (TOTP) columns to tenant users.
-- Active and pending setup secrets are stored encrypted with AES-256-GCM.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "two_factor_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "two_factor_secret_enc" TEXT,
  ADD COLUMN IF NOT EXISTS "two_factor_pending_secret_enc" TEXT,
  ADD COLUMN IF NOT EXISTS "two_factor_pending_expires_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "two_factor_enabled_at" TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "two_factor_last_step" INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_two_factor_active_secret_chk'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_two_factor_active_secret_chk"
      CHECK (NOT "two_factor_enabled" OR "two_factor_secret_enc" IS NOT NULL);
  END IF;
END $$;
