-- CreateTable: platform_tenant_login_tokens
CREATE TABLE IF NOT EXISTS "platform_tenant_login_tokens" (
    "id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "tenant_id" UUID NOT NULL,
    "target_host" VARCHAR(255) NOT NULL,
    "target_user_id" UUID NOT NULL,
    "platform_owner_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_tenant_login_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "platform_tenant_login_tokens_token_hash_key" ON "platform_tenant_login_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "platform_tenant_login_tokens_expires_at_idx" ON "platform_tenant_login_tokens"("expires_at");
CREATE INDEX IF NOT EXISTS "platform_tenant_login_tokens_tenant_id_idx" ON "platform_tenant_login_tokens"("tenant_id");
CREATE INDEX IF NOT EXISTS "platform_tenant_login_tokens_platform_owner_id_idx" ON "platform_tenant_login_tokens"("platform_owner_id");

DO $$ BEGIN ALTER TABLE "platform_tenant_login_tokens" ADD CONSTRAINT "platform_tenant_login_tokens_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "platform_tenant_login_tokens" ADD CONSTRAINT "platform_tenant_login_tokens_platform_owner_id_fkey" FOREIGN KEY ("platform_owner_id") REFERENCES "platform_owners"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Mirror of platform.tenants.login in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "platform_permissions" ("key", "module_key", "action", "label", "description", "sort_order") VALUES
  ('platform.tenants.login', 'platform.tenants', 'login', 'Login as tenant', 'Open a tenant''s staff workspace directly as its primary tenant user without entering credentials.', 180)
ON CONFLICT ("key") DO UPDATE SET
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";
