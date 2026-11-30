import "server-only";
/**
 * Server-side recipient search and eligibility resolution
 * (.vibe/memory/notification-engine.md).
 *
 * Never trusts client-supplied tenant IDs, user IDs, or scopes without verifying
 * status, hierarchy, and active roles directly in the control plane and each
 * tenant's isolated PostgreSQL database.
 */
import { getControlDb } from "@/lib/db/control";
import { openTenantDatabase } from "@/lib/workspace/context";
import { isUuid } from "@/lib/uuid";
import type { ChannelKey } from "./types";

export const PICKER_PAGE_SIZE = 20;

export type PickerPage<T> = {
  rows: T[];
  total: number;
  page: number;
  pageCount: number;
};

export type TenantOptionItem = {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
};

export type PlatformOwnerOptionItem = {
  id: string;
  fullName: string;
  username: string;
  email: string | null;
  roleName: string;
  isPrimary: boolean;
};

export type IndividualUserOptionItem = {
  scope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user";
  tenantId: string | null;
  tenantName: string | null;
  userId: string;
  displayName: string;
  email: string | null;
  roleName: string | null;
  customerName: string | null;
};

export type ResolvedRecipientRecord = {
  recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
  tenantId: string | null;
  tenantNameSnapshot: string | null;
  userId: string;
  displayName: string;
  email: string | null;
  eligibilityKey: string;
};

export type SelectedIndividualUserInput = {
  scope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user";
  tenantId: string | null;
  userId: string;
};

/**
 * Description: Search one page of active provisioned tenants for recipient selection.
 * Input: Search string and 1-based page number.
 * Output: Paginated TenantOptionItem list.
 * Use case: Create Notification tenant selector.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchEligibleTenants(
  search = "",
  page = 1,
): Promise<PickerPage<TenantOptionItem>> {
  const db     = getControlDb();
  const q      = search.trim().slice(0, 100);
  const safePg = Number.isInteger(page) && page >= 1 ? page : 1;
  const where  = {
    status: "active" as const,
    schemaStatus: "current" as const,
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" as const } },
            { slug: { contains: q, mode: "insensitive" as const } },
            { contactEmail: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const total     = await db.tenant.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / PICKER_PAGE_SIZE));
  const clamped   = Math.min(safePg, pageCount);
  const rows      = await db.tenant.findMany({
    where,
    select: { id: true, name: true, slug: true, contactEmail: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    skip: (clamped - 1) * PICKER_PAGE_SIZE,
    take: PICKER_PAGE_SIZE,
  });

  return { rows, total, page: clamped, pageCount };
}

/**
 * Description: Search one page of active Platform Owners for recipient selection.
 * Input: Search string and 1-based page number.
 * Output: Paginated PlatformOwnerOptionItem list.
 * Use case: Create Notification Platform Owner selector.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchEligiblePlatformOwners(
  search = "",
  page = 1,
): Promise<PickerPage<PlatformOwnerOptionItem>> {
  const db     = getControlDb();
  const q      = search.trim().slice(0, 100);
  const safePg = Number.isInteger(page) && page >= 1 ? page : 1;
  const where  = {
    status: "active" as const,
    role: { status: "active" as const },
    ...(q
      ? {
          OR: [
            { fullName: { contains: q, mode: "insensitive" as const } },
            { username: { contains: q, mode: "insensitive" as const } },
            { email: { contains: q, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const total     = await db.platformOwner.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / PICKER_PAGE_SIZE));
  const clamped   = Math.min(safePg, pageCount);
  const owners    = await db.platformOwner.findMany({
    where,
    select: {
      id: true,
      fullName: true,
      username: true,
      email: true,
      isPrimary: true,
      role: { select: { name: true } },
    },
    orderBy: [{ isPrimary: "desc" }, { username: "asc" }],
    skip: (clamped - 1) * PICKER_PAGE_SIZE,
    take: PICKER_PAGE_SIZE,
  });

  return {
    rows: owners.map((owner) => ({
      id: owner.id,
      fullName: owner.fullName || owner.username,
      username: owner.username,
      email: owner.email,
      roleName: owner.role.name,
      isPrimary: owner.isPrimary,
    })),
    total,
    page: clamped,
    pageCount,
  };
}

/**
 * Description: Search one page of eligible individual users (Platform Owners, Tenant Staff, or Customers of one tenant).
 * Input: Scope filter (`platform_owner` | `tenant_staff` | `customer_user`), optional tenantId, search query, and page.
 * Output: Paginated IndividualUserOptionItem list respecting active accounts, roles, and tenant hierarchy.
 * Use case: Create Notification Individual Users picker.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function searchEligibleIndividualUsers(input: {
  scope: "platform_owner" | "tenant_staff" | "customer_user";
  tenantId?: string | null;
  search?: string;
  page?: number;
}): Promise<PickerPage<IndividualUserOptionItem>> {
  const safePg = Number.isInteger(input.page) && (input.page ?? 0) >= 1 ? (input.page as number) : 1;
  const q      = (input.search ?? "").trim().slice(0, 100);

  if (input.scope === "platform_owner") {
    const owners = await searchEligiblePlatformOwners(q, safePg);
    return {
      ...owners,
      rows: owners.rows.map((owner) => ({
        scope: "platform_owner",
        tenantId: null,
        tenantName: null,
        userId: owner.id,
        displayName: owner.fullName,
        email: owner.email,
        roleName: owner.roleName,
        customerName: null,
      })),
    };
  }

  if (!input.tenantId || !isUuid(input.tenantId)) {
    return { rows: [], total: 0, page: 1, pageCount: 1 };
  }

  const tenant = await getControlDb().tenant.findUnique({
    where: { id: input.tenantId },
    select: { id: true, name: true, status: true, schemaStatus: true },
  });
  if (!tenant || tenant.status !== "active" || tenant.schemaStatus !== "current") {
    return { rows: [], total: 0, page: 1, pageCount: 1 };
  }

  const tenantDb = await openTenantDatabase(tenant.id);
  const where =
    input.scope === "tenant_staff"
      ? {
          status: "active" as const,
          customerId: null,
          roleAssignment: { is: { role: { status: "active" as const } } },
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: "insensitive" as const } },
                  { email: { contains: q, mode: "insensitive" as const } },
                  { username: { contains: q, mode: "insensitive" as const } },
                ],
              }
            : {}),
        }
      : {
          status: "active" as const,
          customerId: { not: null },
          roleAssignment: { is: { role: { status: "active" as const } } },
          customer: {
            is: {
              status: "active" as const,
              OR: [{ parentId: null }, { parent: { is: { status: "active" as const } } }],
            },
          },
          ...(q
            ? {
                OR: [
                  { name: { contains: q, mode: "insensitive" as const } },
                  { email: { contains: q, mode: "insensitive" as const } },
                  { username: { contains: q, mode: "insensitive" as const } },
                ],
              }
            : {}),
        };

  const total     = await tenantDb.user.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / PICKER_PAGE_SIZE));
  const clamped   = Math.min(safePg, pageCount);
  const users     = await tenantDb.user.findMany({
    where,
    select: {
      id: true,
      name: true,
      email: true,
      isPrimary: true,
      roleAssignment: { select: { role: { select: { name: true } } } },
      customer: { select: { name: true } },
    },
    orderBy: [{ isPrimary: "desc" }, { name: "asc" }],
    skip: (clamped - 1) * PICKER_PAGE_SIZE,
    take: PICKER_PAGE_SIZE,
  });

  return {
    rows: users.map((user) => ({
      scope:
        input.scope === "customer_user"
          ? "customer_user"
          : user.isPrimary
            ? "tenant_admin"
            : "tenant_staff",
      tenantId: tenant.id,
      tenantName: tenant.name,
      userId: user.id,
      displayName: user.name,
      email: user.email,
      roleName: user.roleAssignment?.role.name ?? null,
      customerName: user.customer?.name ?? null,
    })),
    total,
    page: clamped,
    pageCount,
  };
}

/**
 * Description: Resolve and validate all selected tenants, Platform Owners, and individual users on the server.
 * Input: Target selection parameters and selected channels.
 * Output: Verified tenants list and deduplicated ResolvedRecipientRecord list respecting channel eligibility.
 * Use case: createAndDispatchNotification before persisting Notification records.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function resolveNotificationTargets(input: {
  allTenants: boolean;
  selectedTenantIds: readonly string[];
  selectedOwnerIds: readonly string[];
  selectedUsers: readonly SelectedIndividualUserInput[];
  selectedChannels: readonly ChannelKey[];
}): Promise<
  | {
      ok: true;
      selectedTenants: Array<{ id: string; name: string }>;
      recipients: ResolvedRecipientRecord[];
      targetMode: "all_tenants" | "selected_tenants" | "platform_owners" | "individual_users" | "mixed";
    }
  | { ok: false; error: string }
> {
  const db = getControlDb();
  const recipientsByKey = new Map<string, ResolvedRecipientRecord>();

  const needsTenantAdminUser = input.selectedChannels.some(
    (ch) => ch === "email" || ch === "push_notification" || ch === "software_notification",
  );
  const needsTenantAnnouncement = input.selectedChannels.includes("announcement_bar");

  // Step 1: Resolve eligible active provisioned tenants.
  let targetedTenants: Array<{
    id: string;
    name: string;
    contactEmail: string;
    adminUserId: string | null;
    adminUsername: string;
  }> = [];

  if (input.allTenants) {
    targetedTenants = await db.tenant.findMany({
      where: { status: "active", schemaStatus: "current" },
      select: { id: true, name: true, contactEmail: true, adminUserId: true, adminUsername: true },
      orderBy: [{ createdAt: "asc" }],
    });
  } else if (input.selectedTenantIds.length > 0) {
    const cleanIds = [...new Set(input.selectedTenantIds.filter((id) => isUuid(id)))];
    if (cleanIds.length !== input.selectedTenantIds.length) {
      return { ok: false, error: "One or more selected tenant identifiers are invalid." };
    }
    targetedTenants = await db.tenant.findMany({
      where: { id: { in: cleanIds }, status: "active", schemaStatus: "current" },
      select: { id: true, name: true, contactEmail: true, adminUserId: true, adminUsername: true },
    });
    if (targetedTenants.length !== cleanIds.length) {
      return { ok: false, error: "One or more selected tenants are unavailable or not active." };
    }
  }

  const tenantAnnouncementRecipients: ResolvedRecipientRecord[] = [];
  for (const tenant of targetedTenants) {
    if (needsTenantAnnouncement) {
      const key = `tenant_announcement:${tenant.id}`;
      tenantAnnouncementRecipients.push({
        recipientScope: "tenant_announcement",
        tenantId: tenant.id,
        tenantNameSnapshot: tenant.name,
        userId: tenant.id,
        displayName: `${tenant.name} (Tenant Staff)`,
        email: null,
        eligibilityKey: key,
      });
    }
  }
  for (const rec of tenantAnnouncementRecipients) {
    recipientsByKey.set(rec.eligibilityKey, rec);
  }

  if (needsTenantAdminUser && targetedTenants.length > 0) {
    // Batch tenant database queries in small chunks to avoid sequential N+1 latency and pool pressure.
    const TENANT_LOOKUP_BATCH_SIZE = 5;
    for (let i = 0; i < targetedTenants.length; i += TENANT_LOOKUP_BATCH_SIZE) {
      const slice   = targetedTenants.slice(i, i + TENANT_LOOKUP_BATCH_SIZE);
      const settled = await Promise.all(
        slice.map(async (tenant) => {
          try {
            const tenantDb     = await openTenantDatabase(tenant.id);
            const primaryAdmin = await tenantDb.user.findFirst({
              where: {
                status: "active",
                customerId: null,
                OR: [
                  { isPrimary: true },
                  ...(tenant.adminUserId ? [{ id: tenant.adminUserId }] : []),
                  { username: tenant.adminUsername },
                ],
                roleAssignment: { is: { role: { status: "active" } } },
              },
              select: { id: true, name: true, email: true },
              orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
            });
            return { tenant, primaryAdmin };
          } catch (error) {
            if (!input.allTenants) throw error;
            return { tenant, primaryAdmin: null };
          }
        }),
      );

      for (const { tenant, primaryAdmin } of settled) {
        if (!primaryAdmin) continue;
        const key = `user:tenant:${tenant.id}:${primaryAdmin.id}`;
        recipientsByKey.set(key, {
          recipientScope: "tenant_admin",
          tenantId: tenant.id,
          tenantNameSnapshot: tenant.name,
          userId: primaryAdmin.id,
          displayName: primaryAdmin.name,
          email: primaryAdmin.email,
          eligibilityKey: key,
        });
      }
    }
  }

  // Step 2: Resolve explicit Platform Owners.
  const ownerIdsToVerify = new Set<string>();
  for (const ownerId of input.selectedOwnerIds) {
    if (!isUuid(ownerId)) {
      return { ok: false, error: "One or more selected Platform Owner identifiers are invalid." };
    }
    ownerIdsToVerify.add(ownerId);
  }
  for (const u of input.selectedUsers) {
    if (u.scope === "platform_owner") {
      if (!isUuid(u.userId)) {
        return { ok: false, error: "One or more selected user identifiers are invalid." };
      }
      ownerIdsToVerify.add(u.userId);
    }
  }

  if (ownerIdsToVerify.size > 0) {
    const owners = await db.platformOwner.findMany({
      where: {
        id: { in: [...ownerIdsToVerify] },
        status: "active",
        role: { status: "active" },
      },
      select: { id: true, fullName: true, username: true, email: true },
    });
    if (owners.length !== ownerIdsToVerify.size) {
      return { ok: false, error: "One or more selected Platform Owners are disabled or unavailable." };
    }
    for (const owner of owners) {
      const key = `user:platform:${owner.id}`;
      recipientsByKey.set(key, {
        recipientScope: "platform_owner",
        tenantId: null,
        tenantNameSnapshot: null,
        userId: owner.id,
        displayName: owner.fullName || owner.username,
        email: owner.email,
        eligibilityKey: key,
      });
    }
  }

  // Step 3: Resolve explicit individual tenant/customer users grouped by tenant (zero cross-tenant lookup).
  const tenantUserGroups = new Map<string, SelectedIndividualUserInput[]>();
  for (const item of input.selectedUsers) {
    if (item.scope === "platform_owner") continue;
    if (!item.tenantId || !isUuid(item.tenantId) || !isUuid(item.userId)) {
      return { ok: false, error: "One or more selected individual user targets are invalid." };
    }
    const list = tenantUserGroups.get(item.tenantId) ?? [];
    list.push(item);
    tenantUserGroups.set(item.tenantId, list);
  }

  if (tenantUserGroups.size > 0) {
    const tenantIds = [...tenantUserGroups.keys()];
    const tenants   = await db.tenant.findMany({
      where: { id: { in: tenantIds }, status: "active", schemaStatus: "current" },
      select: { id: true, name: true },
    });
    const tenantMap = new Map(tenants.map((t) => [t.id, t]));

    for (const [tenantId, entries] of tenantUserGroups) {
      const tenant = tenantMap.get(tenantId);
      if (!tenant) {
        return { ok: false, error: "One or more selected users belong to an inactive or unavailable tenant." };
      }

      const tenantDb = await openTenantDatabase(tenantId);
      const userIds  = [...new Set(entries.map((e) => e.userId))];
      const users    = await tenantDb.user.findMany({
        where: {
          id: { in: userIds },
          status: "active",
          roleAssignment: { is: { role: { status: "active" } } },
        },
        select: {
          id: true,
          name: true,
          email: true,
          isPrimary: true,
          customerId: true,
          customer: {
            select: {
              status: true,
              parent: { select: { status: true } },
            },
          },
        },
      });
      const userMap = new Map(users.map((u) => [u.id, u]));

      for (const entry of entries) {
        const user = userMap.get(entry.userId);
        if (!user) {
          return { ok: false, error: "One or more selected users are inactive or missing an active role." };
        }
        if (entry.scope === "customer_user") {
          if (
            !user.customerId ||
            user.customer?.status !== "active" ||
            user.customer?.parent?.status === "disabled"
          ) {
            return { ok: false, error: "One or more selected customer users are inactive or suspended." };
          }
        } else if (user.customerId !== null) {
          return { ok: false, error: "Recipient scope mismatch for selected tenant staff user." };
        }

        const resolvedScope: ResolvedRecipientRecord["recipientScope"] = user.customerId
          ? "customer_user"
          : user.isPrimary
            ? "tenant_admin"
            : "tenant_staff";
        const key = `user:tenant:${tenant.id}:${user.id}`;
        recipientsByKey.set(key, {
          recipientScope: resolvedScope,
          tenantId: tenant.id,
          tenantNameSnapshot: tenant.name,
          userId: user.id,
          displayName: user.name,
          email: user.email,
          eligibilityKey: key,
        });
      }
    }
  }

  // Step 4: Determine targetMode cleanly.
  const hasTenants    = input.allTenants || input.selectedTenantIds.length > 0;
  const hasOwners     = input.selectedOwnerIds.length > 0;
  const hasIndividual = input.selectedUsers.length > 0;
  const modeFlags     = [hasTenants, hasOwners, hasIndividual].filter(Boolean).length;

  let targetMode: "all_tenants" | "selected_tenants" | "platform_owners" | "individual_users" | "mixed";
  if (modeFlags > 1) {
    targetMode = "mixed";
  } else if (input.allTenants) {
    targetMode = "all_tenants";
  } else if (input.selectedTenantIds.length > 0) {
    targetMode = "selected_tenants";
  } else if (hasOwners) {
    targetMode = "platform_owners";
  } else {
    targetMode = "individual_users";
  }

  return {
    ok: true,
    selectedTenants: targetedTenants.map((t) => ({ id: t.id, name: t.name })),
    recipients: [...recipientsByKey.values()],
    targetMode,
  };
}
