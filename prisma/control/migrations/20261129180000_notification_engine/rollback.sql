-- Reversible rollback for 20261129180000_notification_engine (control plane)
-- Only run intentionally when rolling back this migration before removing application code.

DELETE FROM "platform_permissions"
WHERE "key" IN (
  'platform.notifications.view',
  'platform.notifications.create',
  'platform.notifications.retry',
  'platform.notifications.settings'
);

DROP TABLE IF EXISTS "email_dispatch_logs";
DROP TABLE IF EXISTS "platform_push_subscriptions";
DROP TABLE IF EXISTS "platform_software_notifications";
DROP TABLE IF EXISTS "notification_jobs";
DROP TABLE IF EXISTS "notification_events";
DROP TABLE IF EXISTS "notification_retry_requests";
DROP TABLE IF EXISTS "notification_delivery_attempts";
DROP TABLE IF EXISTS "notification_deliveries";
DROP TABLE IF EXISTS "notification_recipients";
DROP TABLE IF EXISTS "notification_selected_channels";
DROP TABLE IF EXISTS "notification_selected_tenants";
DROP TABLE IF EXISTS "notifications";
DROP TABLE IF EXISTS "notification_channel_configs";
DROP TABLE IF EXISTS "push_provider_configs";
DROP TABLE IF EXISTS "email_configurations";

DROP TYPE IF EXISTS "announcement_style";
DROP TYPE IF EXISTS "notification_job_status";
DROP TYPE IF EXISTS "attempt_status";
DROP TYPE IF EXISTS "attempt_trigger_source";
DROP TYPE IF EXISTS "delivery_status";
DROP TYPE IF EXISTS "recipient_scope";
DROP TYPE IF EXISTS "notification_overall_status";
DROP TYPE IF EXISTS "notification_target_mode";
DROP TYPE IF EXISTS "notification_type";
DROP TYPE IF EXISTS "provider_config_status";
DROP TYPE IF EXISTS "smtp_encryption";
DROP TYPE IF EXISTS "email_config_purpose";
