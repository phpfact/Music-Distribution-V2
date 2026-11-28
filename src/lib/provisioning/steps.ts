import "server-only";
/**
 * The provisioning steps (docs/tenant-management.md §6.2).
 *
 * Each step is idempotent on its own, on top of the runner skipping steps
 * already recorded as done: a crash can happen between a step's effect and
 * its record, and the retry must then converge instead of failing or
 * duplicating. Objects this platform creates carry an ownership marker
 * (COMMENT 'md-tenant:<tenantId>'); an object with the right name but without
 * our marker belongs to someone else and is never changed.
 */
import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import type {
  ProvisioningRunStatus,
  ProvisioningStep,
  TenantDatabaseMode,
} from "@/generated/prisma/control/client";
import { getControlDb } from "../db/control";
import type { TenantDatabase } from "../db/tenant";
import { checkSubdomainDns, type DnsResolver } from "../domains/dns";
import { getEnv } from "../env";
import { readSecret } from "../secrets";
import { verifyTenantStorageIsolation } from "../storage/buckets";
import { StorageProviderError } from "../storage/s3-client";
import {
  adminLoginName,
  findDatabaseWith,
  findRoleWith,
  MAINTENANCE_DATABASE,
  ownershipMarker,
  passwordClause,
  quotedAdminLogin,
  quoteTenantIdentifier,
  sqlLiteral,
  userRelations,
  withAdminClient,
  withLoginClient,
} from "./admin";
import { ProvisioningError, sqlState } from "./errors";
import { runDatabaseChecks } from "./existing-database";
import {
  applyTenantMigrations,
  planMigrations,
  readAppliedMigrations,
  readTenantMigrations,
} from "./migrations";

export type { ProvisioningStep };

const PROVISIONED_PLAN: readonly ProvisioningStep[] = [
  "create_database_user",
  "create_database",
  "grant_privileges",
  "apply_migrations",
  "create_initial_admin",
  "register_domain",
  "verify",
];

const EXISTING_PLAN: readonly ProvisioningStep[] = [
  "check_database",
  "grant_privileges",
  "apply_migrations",
  "create_initial_admin",
  "register_domain",
  "verify",
];

/**
 * Description: List the steps of a tenant's setup, in order.
 * Input: The database mode (provisioned or existing).
 * Output: A copy of the plan for that mode.
 * Use case: The runner and the details page's progress list.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function provisioningPlan(mode: TenantDatabaseMode): ProvisioningStep[] {
  return [...(mode === "existing" ? EXISTING_PLAN : PROVISIONED_PLAN)];
}

/** For messages: "Setup failed while <activity>". */
export const STEP_ACTIVITY: Record<ProvisioningStep, string> = {
  create_database_user: "creating the database user",
  create_database: "creating the database",
  check_database: "checking the existing database",
  grant_privileges: "granting privileges",
  apply_migrations: "installing the schema",
  create_initial_admin: "creating the admin account",
  register_domain: "registering the domain",
  verify: "verifying the setup",
};

export type StepTenant = {
  id: string;
  name: string;
  adminUsername: string;
  contactEmail: string;
  databaseMode: TenantDatabaseMode;
};

export type StepContext = {
  tenant: StepTenant;
  runId: string;
  /** The run before this one, if any (after stale runs were marked interrupted). */
  previousRun: { status: ProvisioningRunStatus; step: ProvisioningStep | null } | null;
  /** The tenant's database and runtime login, decrypted on first use. */
  target(): Promise<TenantDatabase>;
  dnsResolver?: DnsResolver;
};

/**
 * Description: Build a resource-conflict error.
 * Input: The safe message.
 * Output: A ProvisioningError with code resource_conflict.
 * Use case: Name clashes on the database server.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function conflict(message: string): ProvisioningError {
  return new ProvisioningError("resource_conflict", message);
}

// ---------------------------------------------------------------------------
// create_database_user

/**
 * Description: Step create_database_user: create the tenant's login role.
 * Input: The step context.
 * Output: Nothing. Role and ownership marker are created in one transaction; a role
 *   of ours from an earlier attempt gets the stored password again; a foreign
 *   role of that name is a conflict and is left untouched.
 * Use case: Provisioned-database plans.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function createDatabaseUser(ctx: StepContext): Promise<void> {
  const target   = await ctx.target();
  const role     = quoteTenantIdentifier(target.user, "user");
  const marker   = ownershipMarker(ctx.tenant.id);
  const password = passwordClause(target.password);

  await withAdminClient(MAINTENANCE_DATABASE, target.port, async (client) => {
    const existing = await findRoleWith(client, target.user);
    if (existing) {
      if (existing.comment !== marker) throw foreignRole(target.user);
      // Ours from an earlier attempt: make sure it has the stored password.
      await client.query(`ALTER ROLE ${role} ${password}`);
      return;
    }
    // Role and marker in one transaction: there is no moment in which our
    // role exists without the marker that proves it is ours.
    await client.query("BEGIN");
    try {
      await client.query(
        `CREATE ROLE ${role} LOGIN ${password} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 20`,
      );
      await client.query(`COMMENT ON ROLE ${role} IS ${sqlLiteral(marker)}`);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      // Created by someone else between the lookup and CREATE ROLE.
      if (sqlState(error) === "42710") throw foreignRole(target.user);
      throw error;
    }
  });
}

/**
 * Description: Explain that a role of this name exists and is not the tenant's.
 * Input: The role name.
 * Output: A resource-conflict error asking to resolve the clash, then retry.
 * Use case: createDatabaseUser.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function foreignRole(name: string): ProvisioningError {
  return conflict(
    `A PostgreSQL role named "${name}" already exists and was not created for this tenant, so it was left untouched. Resolve the name clash on the database server, then retry setup.`,
  );
}

// ---------------------------------------------------------------------------
// create_database

/**
 * Description: Step create_database: create the tenant's database.
 * Input: The step context.
 * Output: Nothing. CREATE DATABASE (UTF8, template0) then the ownership marker; a
 *   database of ours is accepted, one left by an interrupted attempt is adopted;
 *   any other database of that name is a conflict and is left untouched.
 * Use case: Provisioned-database plans.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function createDatabase(ctx: StepContext): Promise<void> {
  const target   = await ctx.target();
  const database = quoteTenantIdentifier(target.database, "database");
  const marker   = ownershipMarker(ctx.tenant.id);

  await withAdminClient(MAINTENANCE_DATABASE, target.port, async (client) => {
    let existing = await findDatabaseWith(client, target.database);
    if (!existing) {
      try {
        // CREATE DATABASE cannot run in a transaction, so the marker follows
        // separately. A crash in between is the adoption case below.
        await client.query(`CREATE DATABASE ${database} TEMPLATE template0 ENCODING 'UTF8'`);
        await client.query(`COMMENT ON DATABASE ${database} IS ${sqlLiteral(marker)}`);
        return;
      } catch (error) {
        if (sqlState(error) !== "42P04") throw error;
        // Created concurrently: judged like any database that already exists.
        existing = await findDatabaseWith(client, target.database);
        if (!existing) throw error;
      }
    }
    if (existing.comment === marker) return;
    if (existing.comment === null && (await mayAdopt(ctx, existing.owner, target))) {
      await client.query(`COMMENT ON DATABASE ${database} IS ${sqlLiteral(marker)}`);
      console.info(
        `[provisioning] tenant ${ctx.tenant.id}: adopted database ${target.database} left by an interrupted attempt`,
      );
      return;
    }
    throw conflict(
      `A database named "${target.database}" already exists and was not created for this tenant, so it was left untouched. Resolve the name clash on the database server, then retry setup.`,
    );
  });
}

/**
 * Description: Decide whether an unmarked database was left by our own interrupted attempt.
 * Input: The step context, the database owner and the target.
 * Output: True only when the previous attempt failed at this very step, the
 *   administrative login owns it and it holds no relations yet.
 * Use case: createDatabase.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function mayAdopt(ctx: StepContext, owner: string, target: TenantDatabase): Promise<boolean> {
  const previous = ctx.previousRun;
  if (previous?.status !== "failed" || previous.step !== "create_database") return false;
  if (owner !== adminLoginName()) return false;
  const relations = await withAdminClient(target.database, target.port, userRelations);
  return relations.length === 0;
}

// ---------------------------------------------------------------------------
// check_database (existing-database mode)

/**
 * Description: Step check_database: run the existing-database checks again.
 * Input: The step context.
 * Output: Nothing; the first failed check becomes the step's error.
 * Use case: Existing-database plans.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function checkDatabase(ctx: StepContext): Promise<void> {
  const target = await ctx.target();
  const checks = await runDatabaseChecks(target, { excludeTenantId: ctx.tenant.id });
  const failed = checks.find((check) => check.status === "fail");
  if (failed) throw new ProvisioningError(failed.code ?? "internal", failed.message);
}

// ---------------------------------------------------------------------------
// grant_privileges

/**
 * Description: Step grant_privileges: give the tenant role exactly what it needs.
 * Input: The step context.
 * Output: Nothing. For a database we created: CONNECT/TEMPORARY only for the tenant
 *   role; in schema public: USAGE and default table/sequence privileges, applied
 *   in one implicit transaction.
 * Use case: Every plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function grantPrivileges(ctx: StepContext): Promise<void> {
  const target   = await ctx.target();
  const database = quoteTenantIdentifier(target.database, "database");
  const role     = quoteTenantIdentifier(target.user, "user");
  const admin    = quotedAdminLogin();

  if (ctx.tenant.databaseMode === "provisioned") {
    // Only for a database we created: an attached one's database-level
    // privileges belong to its owner.
    await withAdminClient(MAINTENANCE_DATABASE, target.port, async (client) => {
      await client.query(
        `REVOKE ALL ON DATABASE ${database} FROM PUBLIC; GRANT CONNECT, TEMPORARY ON DATABASE ${database} TO ${role}`,
      );
    });
  }
  // One simple-protocol query is one implicit transaction: all or nothing.
  // The default privileges cover every table the migrations create later.
  await withAdminClient(target.database, target.port, async (client) => {
    await client.query(
      [
        "REVOKE ALL ON SCHEMA public FROM PUBLIC",
        `GRANT USAGE ON SCHEMA public TO ${role}`,
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${admin} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${role}`,
        `ALTER DEFAULT PRIVILEGES FOR ROLE ${admin} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${role}`,
      ].join("; "),
    );
  });
}

// ---------------------------------------------------------------------------
// apply_migrations

/**
 * Description: Step apply_migrations: install or update the tenant schema.
 * Input: The step context.
 * Output: Nothing; the tenant's schema status and version are recorded.
 * Use case: Every plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function applyMigrations(ctx: StepContext): Promise<void> {
  const target     = await ctx.target();
  const role       = quoteTenantIdentifier(target.user, "user");
  const migrations = await readTenantMigrations();
  const latest     = migrations.at(-1)?.name ?? null;
  const control    = getControlDb();

  try {
    await withAdminClient(target.database, target.port, async (client) => {
      const applied = await applyTenantMigrations(client, migrations);
      // Existing objects too (e.g. a database attached with our schema).
      // The bookkeeping table is the migration login's business only.
      await client.query(
        [
          `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
          `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`,
          `REVOKE ALL ON TABLE public."_prisma_migrations" FROM ${role}`,
        ].join("; "),
      );
      if (applied.length > 0) {
        console.info(`[provisioning] tenant ${ctx.tenant.id}: applied ${applied.join(", ")}`);
      }
    });
  } catch (error) {
    if (error instanceof ProvisioningError && error.code === "schema_mismatch") {
      await control.tenant.update({ where: { id: ctx.tenant.id }, data: { schemaStatus: "failed" } });
    }
    throw error;
  }
  await control.tenant.update({
    where: { id: ctx.tenant.id },
    data: { schemaStatus: "current", schemaVersion: latest, schemaMigratedAt: new Date() },
  });
}

// ---------------------------------------------------------------------------
// create_initial_admin

/**
 * Description: Step create_initial_admin: create the tenant admin in the tenant database.
 * Input: The step context.
 * Output: Nothing. Runs as the tenant role (proves the runtime login can write);
 *   clears the pending password hash only if it was not reset meanwhile.
 * Use case: Every plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function createInitialAdmin(ctx: StepContext): Promise<void> {
  const target  = await ctx.target();
  const control = getControlDb();
  const tenant = await control.tenant.findUnique({
    where: { id: ctx.tenant.id },
    select: { pendingAdminPasswordHash: true },
  });
  const pendingHash = tenant?.pendingAdminPasswordHash ?? null;
  const { adminUsername, contactEmail, name } = ctx.tenant;

  await withLoginClient(target, async (client) => {
    await client.query("BEGIN");
    try {
      await writeInitialAdmin(client, { username: adminUsername, email: contactEmail, name }, pendingHash);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  });

  if (pendingHash === null) return;
  // Conditional: if the master password was reset meanwhile, its new hash
  // must not be thrown away. The step then fails and the retry writes it.
  const { count } = await control.tenant.updateMany({
    where: { id: ctx.tenant.id, pendingAdminPasswordHash: pendingHash },
    data: { pendingAdminPasswordHash: null },
  });
  if (count !== 1) {
    throw new ProvisioningError(
      "internal",
      "The master password was changed while the admin account was being created. Retry setup to apply the new one.",
      { retryable: true },
    );
  }
}

// The Master Tenant role (.vibe/memory/role-privilege-management.md). Its key
// stays "owner" (existing databases); it is recognised by its system key.
const MASTER_TENANT_DESCRIPTION =
  "Every tenant privilege, including privileges added later. It cannot be edited, disabled or deleted.";

/**
 * Description: Write the Master Tenant role, the admin user and its role link.
 * Input: The tenant-role client, the admin's names and the pending password hash.
 * Output: Nothing. The role with key "owner" is upserted as Master Tenant
 *   (name, tenant domain, system key master_tenant, active; never back to
 *   "Owner"); an existing admin keeps its row (only a pending hash is applied);
 *   the admin becomes the primary staff account (unless another one already
 *   is) and holds exactly Master Tenant (user_roles is keyed by user_id).
 * Use case: createInitialAdmin.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-16
 */
async function writeInitialAdmin(
  client: Client,
  admin: { username: string; email: string; name: string },
  pendingHash: string | null,
): Promise<void> {
  // Step 1: the Master Tenant role (the rbac migration normally created it already).
  const role = await client.query<{ id: string }>(
    `INSERT INTO roles (id, key, name, description, is_system, domain, system_key, status, updated_at)
     VALUES ($1, 'owner', 'Master Tenant', $2, true, 'tenant', 'master_tenant', 'active', now())
     ON CONFLICT (key) DO UPDATE SET
       name        = EXCLUDED.name,
       description = EXCLUDED.description,
       is_system   = true,
       domain      = 'tenant',
       system_key  = 'master_tenant',
       status      = 'active',
       updated_at  = now()
     RETURNING id`,
    [randomUUID(), MASTER_TENANT_DESCRIPTION],
  );
  const roleId = role.rows[0]?.id as string;

  const existing = await client.query<{ id: string }>(
    "SELECT id FROM users WHERE username = $1 FOR UPDATE",
    [admin.username],
  );
  let userId = existing.rows[0]?.id;
  if (userId) {
    // Written by an earlier attempt. Only a pending hash may replace its password.
    if (pendingHash !== null) {
      await client.query("UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1", [
        userId,
        pendingHash,
      ]);
    }
  } else {
    if (pendingHash === null) {
      throw new ProvisioningError(
        "invalid_state",
        "The admin account's password is no longer on record. Reset the master password, then retry setup.",
      );
    }
    const taken = await client.query("SELECT 1 FROM users WHERE email = $1", [admin.email]);
    if ((taken.rowCount ?? 0) > 0) {
      throw new ProvisioningError(
        "admin_conflict",
        `Another user in the tenant database already has the email ${admin.email}. Change the tenant admin's email or that user's, then retry setup.`,
      );
    }
    userId = randomUUID();
    await client.query(
      `INSERT INTO users (id, email, username, password_hash, name, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'active', now())`,
      [userId, admin.email, admin.username, pendingHash, admin.name],
    );
  }

  // Step 2: the primary staff account (one at most: partial unique index).
  await client.query(
    `UPDATE users SET is_primary = true, updated_at = now()
     WHERE id = $1 AND customer_id IS NULL AND NOT is_primary
       AND NOT EXISTS (SELECT 1 FROM users p WHERE p.is_primary AND p.customer_id IS NULL AND p.id <> $1)`,
    [userId],
  );

  // Step 3: exactly one role — Master Tenant (an upsert on the user's single row).
  await client.query(
    `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
    [userId, roleId],
  );
}

// ---------------------------------------------------------------------------
// register_domain

/**
 * Description: Step register_domain: confirm the subdomain row exists.
 * Input: The step context.
 * Output: Nothing; the row is inserted with the tenant (it reserves the name).
 * Use case: Every plan.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function registerDomain(ctx: StepContext): Promise<void> {
  await subdomainRow(ctx.tenant.id);
}

/**
 * Description: Load the tenant's subdomain row.
 * Input: The tenant id.
 * Output: The row (id, host name, verified time); throws when it is missing.
 * Use case: registerDomain and verifySubdomain.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function subdomainRow(tenantId: string) {
  const row = await getControlDb().tenantDomain.findFirst({
    where: { tenantId, type: "subdomain" },
    select: { id: true, hostname: true, verifiedAt: true },
  });
  if (!row) {
    throw new ProvisioningError(
      "invalid_state",
      "The tenant has no SaaS subdomain on record. Set one by editing the tenant, then retry setup.",
    );
  }
  return row;
}

// ---------------------------------------------------------------------------
// verify

/**
 * Description: Step verify: confirm the tenant is ready to serve.
 * Input: The step context.
 * Output: Nothing. The subdomain resolves, the runtime login works, the admin is
 *   active and holds the Master Tenant role (recognised by its system key), and
 *   the schema is at the latest version.
 * Use case: Every plan (last step).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-16
 */
async function verify(ctx: StepContext): Promise<void> {
  await verifySubdomain(ctx);
  const target = await ctx.target();

  // As the tenant role: the runtime credentials work and the admin exists.
  await withLoginClient(target, async (client) => {
    await client.query("SELECT 1");
    const admin = await client.query(
      `SELECT 1 FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id AND r.system_key = 'master_tenant' AND r.status = 'active'
       WHERE u.username = $1 AND u.status = 'active' AND u.password_hash IS NOT NULL`,
      [ctx.tenant.adminUsername],
    );
    if ((admin.rowCount ?? 0) === 0) {
      throw new ProvisioningError(
        "invalid_state",
        "The tenant admin account is missing from the tenant database or does not hold the Master Tenant role.",
      );
    }
  });

  // The tenant role cannot read `_prisma_migrations` (deliberately), so the
  // schema version is confirmed through the administrative login.
  const migrations = await readTenantMigrations();
  const plan = await withAdminClient(target.database, target.port, async (client) =>
    planMigrations(migrations, (await readAppliedMigrations(client)) ?? []),
  );
  const tenant = await getControlDb().tenant.findUnique({
    where: { id: ctx.tenant.id },
    select: { schemaStatus: true, schemaVersion: true },
  });
  const latest = migrations.at(-1)?.name;
  if (
    !plan.ok ||
    plan.pending.length > 0 ||
    tenant?.schemaStatus !== "current" ||
    tenant.schemaVersion !== latest
  ) {
    throw new ProvisioningError(
      "schema_mismatch",
      `The tenant database is not at the latest schema version (${latest}). Retry setup.`,
    );
  }

  await verifyStorageBucket(ctx.tenant.id);
}

/**
 * Description: Verify the tenant's assigned storage bucket and IAM isolation, if present.
 * Input: Tenant UUID.
 * Output: Nothing; updates verifiedAt on success or records a safe failure message.
 *   Tenants created before storage buckets existed (no active bucket row) are left untouched.
 * Use case: verify step at the end of tenant provisioning.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
async function verifyStorageBucket(tenantId: string): Promise<void> {
  const control = getControlDb();
  const bucket  = await control.tenantBucket.findFirst({
    where: { tenantId, status: { not: "retired" } },
    select: {
      id: true,
      bucketName: true,
      accessKey: true,
      policyName: true,
      secretRef: true,
    },
  });
  if (!bucket) return;

  try {
    const secretKey = await readSecret(bucket.secretRef, "tenant_storage_secret");
    await verifyTenantStorageIsolation(
      tenantId,
      bucket.bucketName,
      bucket.accessKey,
      bucket.policyName,
      secretKey,
    );
    await control.tenantBucket.update({
      where: { id: bucket.id },
      data: { status: "ready", verifiedAt: new Date(), lastError: null },
    });
  } catch (error) {
    const message =
      error instanceof StorageProviderError
        ? error.safeMessage
        : "The tenant storage bucket could not be verified. Retry setup.";
    await control.tenantBucket.update({
      where: { id: bucket.id },
      data: { status: "failed", lastError: message.slice(0, 500) },
    });
    throw new ProvisioningError("internal", message, { cause: error, retryable: true });
  }
}

/**
 * Description: Check the subdomain's DNS and record the result on its row.
 * Input: The step context.
 * Output: Nothing; a failure records the reason and throws a dns error.
 * Use case: verify.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
async function verifySubdomain(ctx: StepContext): Promise<void> {
  const row     = await subdomainRow(ctx.tenant.id);
  const control = getControlDb();
  const result  = await checkSubdomainDns(row.hostname, getEnv().platformBaseDomain, ctx.dnsResolver);
  const now     = new Date();
  if (!result.ok) {
    await control.tenantDomain.update({
      where: { id: row.id },
      data: { lastCheckedAt: now, lastCheckError: result.message.slice(0, 300) },
    });
    throw new ProvisioningError("dns", result.message);
  }
  await control.tenantDomain.update({
    where: { id: row.id },
    data: { status: "active", verifiedAt: row.verifiedAt ?? now, lastCheckedAt: now, lastCheckError: null },
  });
}

// ---------------------------------------------------------------------------

export const STEPS: Record<ProvisioningStep, (ctx: StepContext) => Promise<void>> = {
  create_database_user: createDatabaseUser,
  create_database: createDatabase,
  check_database: checkDatabase,
  grant_privileges: grantPrivileges,
  apply_migrations: applyMigrations,
  create_initial_admin: createInitialAdmin,
  register_domain: registerDomain,
  verify,
};
