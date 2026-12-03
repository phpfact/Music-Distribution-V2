-- Mirror of tenant.support.* and customer.support.* in the permission catalog (src/lib/authz/catalog.ts)
INSERT INTO "permissions" ("id", "key", "domain", "module_key", "action", "label", "description", "sort_order") VALUES
  (gen_random_uuid(), 'tenant.support.view', 'tenant', 'tenant.support', 'view', 'View support tickets', 'Open the Support Center and view accessible support tickets.', 281),
  (gen_random_uuid(), 'tenant.support.create', 'tenant', 'tenant.support', 'create', 'Create support tickets', 'Raise new support requests from the tenant panel.', 282),
  (gen_random_uuid(), 'tenant.support.reply', 'tenant', 'tenant.support', 'reply', 'Reply in support chat', 'Send messages and attachments in accessible support conversations.', 283),
  (gen_random_uuid(), 'tenant.support.manage', 'tenant', 'tenant.support', 'manage', 'Manage team & customer tickets', 'Manage Sub-Tenant and Customer tickets (status transitions, reopen, assignment) within this tenant.', 284),
  (gen_random_uuid(), 'tenant.support.config', 'tenant', 'tenant.support', 'config', 'Manage tenant support configuration', 'Configure this tenant''s exclusive support categories, dropdown options and custom fields.', 285),
  (gen_random_uuid(), 'customer.support.view', 'customer', 'customer.support', 'view', 'View support tickets', 'Open the Support Center and view your support tickets.', 301),
  (gen_random_uuid(), 'customer.support.create', 'customer', 'customer.support', 'create', 'Create support tickets', 'Raise new support requests.', 302),
  (gen_random_uuid(), 'customer.support.reply', 'customer', 'customer.support', 'reply', 'Reply in support chat', 'Send messages and attachments in accessible support conversations.', 303)
ON CONFLICT ("key") DO UPDATE SET
  "domain"      = EXCLUDED."domain",
  "module_key"  = EXCLUDED."module_key",
  "action"      = EXCLUDED."action",
  "label"       = EXCLUDED."label",
  "description" = EXCLUDED."description",
  "sort_order"  = EXCLUDED."sort_order";
