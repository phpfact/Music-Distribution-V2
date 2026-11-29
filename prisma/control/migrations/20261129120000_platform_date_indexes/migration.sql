-- Date-range filter indexes for Platform Owner panel queries (idempotent for migration replay tests).
CREATE INDEX IF NOT EXISTS "tenants_created_at_idx" ON "tenants"("created_at");
CREATE INDEX IF NOT EXISTS "platform_owners_created_at_idx" ON "platform_owners"("created_at");
CREATE INDEX IF NOT EXISTS "platform_roles_updated_at_idx" ON "platform_roles"("updated_at");
