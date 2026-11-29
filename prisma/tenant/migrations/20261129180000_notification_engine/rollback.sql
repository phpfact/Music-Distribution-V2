-- Reversible rollback for 20261129180000_notification_engine (tenant database)
-- Only run intentionally when rolling back this migration before removing application code.

DROP TABLE IF EXISTS "push_subscriptions";
DROP TABLE IF EXISTS "software_notifications";
DROP TABLE IF EXISTS "tenant_announcement_dismissals";
DROP TABLE IF EXISTS "tenant_announcements";

DROP TYPE IF EXISTS "announcement_style";
