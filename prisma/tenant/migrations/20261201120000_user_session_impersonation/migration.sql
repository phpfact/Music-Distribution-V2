-- AlterTable: user_sessions
ALTER TABLE "user_sessions"
  ADD COLUMN IF NOT EXISTS "impersonated_by_owner_id" UUID;
