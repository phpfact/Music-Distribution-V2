-- Mirror of tenant.subscription.* in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "permissions" ("id", "key", "domain", "module_key", "action", "label", "description", "sort_order") VALUES
  (gen_random_uuid(), 'tenant.subscription.view', 'tenant', 'tenant.subscription', 'view', 'View subscription and usage', 'Open the workspace subscription summary, usage meters and invoice history.', 260),
  (gen_random_uuid(), 'tenant.subscription.manage', 'tenant', 'tenant.subscription', 'manage', 'Manage subscription and coupons', 'Upgrade, downgrade, renew and apply coupon codes to the workspace subscription.', 270)
ON CONFLICT ("key") DO UPDATE SET
  "domain"      = EXCLUDED."domain",
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";
