import "server-only";
import { isIP } from "node:net";
import type { AuditActorType } from "@/generated/prisma/control/client";
import type { ControlDb } from "./db/control";
import { sanitizeRequestContext, type AuditRequestContext } from "./request-context";
import { currentRequestContext } from "./request-context-server";

/** Every action written to `audit_events`. Add new ones here, never ad hoc strings. */
export type AuditAction =
  | "tenant.created"
  | "tenant.provisioning_started"
  | "tenant.provisioning_retried"
  | "tenant.provisioned"
  | "tenant.provisioning_failed"
  | "tenant.suspended"
  | "tenant.reactivated"
  | "tenant.updated"
  | "tenant.admin_password_reset"
  | "tenant.database_password_rotated"
  | "tenant.database_password_updated"
  | "tenant.domain_verified"
  | "tenant.bucket_created"
  | "tenant.bucket_assigned"
  | "tenant.bucket_verified"
  | "tenant.bucket_verification_failed"
  | "tenant.impersonation_started"
  | "tenant.impersonation_session_created"
  | "appearance.applied"
  | "appearance.reset"
  // Tenant portal (.vibe/memory/customer-registration.md, workspace-appearance.md)
  | "customer_registration.submitted"
  | "customer_registration.approved"
  | "customer_registration.rejected"
  | "customer_registration.review_requested"
  | "customer_account.suspended"
  | "customer_account.reactivated"
  // Customers module (.vibe/memory/customer-management.md): an account created by tenant staff.
  | "customer_account.created"
  | "workspace_appearance.applied"
  | "workspace_appearance.reset"
  // Role and privilege management (.vibe/memory/role-privilege-management.md).
  // Metadata holds privilege KEYS and field names only, never secrets.
  | "role.created"
  | "role.updated"
  | "role.disabled"
  | "role.enabled"
  | "role.deleted"
  | "user.created"
  | "user.updated"
  | "user.role_changed"
  | "user.password_reset"
  | "user.suspended"
  | "user.reactivated"
  | "user.deleted"
  | "master_role.assigned"
  | "platform_module.enabled"
  | "platform_module.disabled"
  | "tenant_module.enabled"
  | "tenant_module.disabled"
  | "authz.denied"
  | "authz.escalation_blocked"
  // Centralized Notification Engine (.vibe/memory/notification-engine.md).
  | "notification.created"
  | "notification.dispatched"
  | "notification.retried"
  | "notification.announcement_updated"
  | "notification.email_config_saved"
  | "notification.email_config_tested"
  | "notification.push_config_saved"
  | "notification.push_config_validated"
  | "notification.push_test_sent"
  | "notification.channel_toggled"
  // Subscriptions, Plans & Coupons (.vibe/memory/subscription-plans.md, coupon-codes.md)
  | "plan.created"
  | "plan.updated"
  | "plan.archived"
  | "plan.restored"
  | "plan.default_changed"
  | "subscription.assigned"
  | "subscription.upgraded"
  | "subscription.downgraded"
  | "subscription.renewed"
  | "subscription.reactivated"
  | "subscription.suspended"
  | "subscription.canceled"
  | "subscription.auto_renew_updated"
  | "subscription.override_updated"
  | "storage.reconciled"
  | "coupon.created"
  | "coupon.activated"
  | "coupon.deactivated"
  | "coupon.redeemed"
  // Support Ticket & Live Chat System (.vibe/memory/support-tickets.md)
  | "support_category.created"
  | "support_category.updated"
  | "support_category.status_changed"
  | "support_category.reordered"
  | "support_category.deleted"
  | "support_field.created"
  | "support_field.updated"
  | "support_field.status_changed"
  | "support_field.reordered"
  | "support_field.deleted"
  | "support_option.created"
  | "support_option.updated"
  | "support_option.status_changed"
  | "support_option.reordered"
  | "support_option.deleted"
  | "support_setting.updated"
  | "support_ticket.created"
  | "support_ticket.assigned"
  | "support_ticket.reassigned"
  | "support_ticket.status_changed"
  | "support_ticket.reopen_requested"
  | "support_ticket.reopened"
  | "support_attachment.uploaded"
  | "support_attachment.deleted";

type AuditMetadataValue = string | number | boolean | null | string[] | AuditRequestContext;

/**
 * Extra detail for an audit row: safe JSON, including the standardized request envelope. NEVER credentials, password
 * hashes, secret references, tokens, connection strings or private media URLs
 * (e.g. for an update, the changed field *names*, not their values).
 */
export type AuditMetadata = Record<string, AuditMetadataValue>;

export type AuditEntry = {
  /** system, super_admin (platform owner), tenant_user (staff) or customer_user. */
  actorType: AuditActorType;
  /** E.g. the platform owner's id; null for the system. */
  actorId: string | null;
  tenantId: string | null;
  action: AuditAction;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: AuditMetadata;
  /** The client address; anything that is not an IP address is stored as NULL. */
  ipAddress?: string | null;
  /** Optional explicit HTTP context; otherwise the writer reads the current request. */
  requestContext?: AuditRequestContext | null;
};

/** The application's client or an interactive transaction on it. */
type AuditDb = Pick<ControlDb, "auditEvent">;

/**
 * Description: Keep only a real IP address for the `inet` audit column.
 * Input: A client address (may be the limiter's "unknown" bucket).
 * Output: The address, or null for anything that is not an IP address (which would
 *   make the insert fail and lose the event).
 * Use case: recordAudit.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function inetOrNull(value: string | null | undefined): string | null {
  return value && isIP(value) !== 0 ? value : null;
}

/**
 * Description: Write one audit event.
 * Input: The database client or the transaction making the change, and the entry
 *   (actor, tenant, action, target, metadata without secrets, client address).
 * Output: Nothing. Pass the transaction that makes the change, so the event is
 *   recorded if and only if the change is.
 * Use case: Every tenant and appearance change.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-17
 */
export async function recordAudit(db: AuditDb, entry: AuditEntry): Promise<void> {
  // Read at the common boundary so existing admin callers cannot omit correlation.
  // CLI provisioning has no request scope and continues without an HTTP envelope.
  const context = entry.requestContext === undefined ? await currentRequestContext() : entry.requestContext;
  const metadata = {
    ...entry.metadata,
    ...(context ? { request: sanitizeRequestContext({
      ...context, outcome: context.outcome ?? (entry.action.startsWith("authz.") ? "denied" : entry.action.endsWith("failed") ? "failure" : "success"),
    }) } : {}),
  };
  await db.auditEvent.create({
    data: {
      actorType: entry.actorType,
      actorId: entry.actorId,
      tenantId: entry.tenantId,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      ipAddress: inetOrNull(entry.ipAddress) ?? inetOrNull(context?.clientIp),
    },
  });
}
