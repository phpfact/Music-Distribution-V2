import "server-only";
/**
 * Live diagnostic health checks for a tenant's PostgreSQL database and MinIO
 * AIStor storage connection (.vibe/memory/tenant-management.md,
 * .vibe/memory/object-storage.md). Read-only and secret-free.
 */
import { getControlDb } from "@/lib/db/control";
import { describeError } from "@/lib/platform-auth/session";
import { testDatabaseLogin } from "@/lib/provisioning";
import { readSecret } from "@/lib/secrets";
import { probeTenantStorageHealth } from "@/lib/storage/buckets";
import { isUuid, type ServiceFailure } from "./common";

export type HealthStatus = "healthy" | "unhealthy";

export type TenantHealthCheckResult =
  | {
      ok: true;
      status: HealthStatus;
      message: string;
      latencyMs: number | null;
      checkedAt: string;
    }
  | ServiceFailure<"not_found">;

const NOT_FOUND: TenantHealthCheckResult = {
  ok: false,
  reason: "not_found",
  message: "This tenant does not exist.",
};

/**
 * Description: Measure one live health check probe and return a uniform result.
 * Input: Async probe callback returning { healthy, message } and optional latency skip.
 * Output: Normalized healthy/unhealthy diagnostic result with elapsed milliseconds.
 * Use case: Shared wrapper for checkTenantDatabaseHealth and checkTenantStorageHealth.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
async function measureProbe(
  probe: () => Promise<{ healthy: boolean; message: string; measureLatency?: boolean }>,
): Promise<Extract<TenantHealthCheckResult, { ok: true }>> {
  const startedAt = performance.now();
  const checkedAt = new Date().toISOString();
  const outcome   = await probe();
  const latencyMs =
    outcome.measureLatency === false ? null : Math.max(1, Math.round(performance.now() - startedAt));
  return {
    ok: true,
    status: outcome.healthy ? "healthy" : "unhealthy",
    message: outcome.message,
    latencyMs,
    checkedAt,
  };
}

/**
 * Description: Test live connectivity to a tenant's PostgreSQL database.
 * Input: Tenant UUID.
 * Output: healthy (SELECT 1 succeeded) or unhealthy with a sanitized error message,
 *   or not_found when the tenant does not exist.
 * Use case: Database Information "Health check" button on /platform/tenants/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function checkTenantDatabaseHealth(id: string): Promise<TenantHealthCheckResult> {
  if (!isUuid(id)) return NOT_FOUND;

  let tenant: {
    databaseName: string | null;
    databaseUser: string | null;
    databasePort: number | null;
    databaseSecretRef: string | null;
  } | null;
  try {
    tenant = await getControlDb().tenant.findUnique({
      where: { id },
      select: {
        databaseName: true,
        databaseUser: true,
        databasePort: true,
        databaseSecretRef: true,
      },
    });
  } catch (error) {
    console.error(`[tenants] control DB unreachable during database health check for ${id}: ${describeError(error)}`);
    return {
      ok: true,
      status: "unhealthy",
      message: "The control-plane database could not be reached to load connection details.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!tenant) return NOT_FOUND;

  const { databaseName, databaseUser, databasePort, databaseSecretRef } = tenant;
  if (!databaseName || !databaseUser || databasePort === null || !databaseSecretRef) {
    return {
      ok: true,
      status: "unhealthy",
      message: "Tenant database credentials are not configured yet.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }

  return measureProbe(async () => {
    let password: string;
    try {
      password = await readSecret(databaseSecretRef, "tenant_database_password");
    } catch (error) {
      console.error(`[tenants] could not decrypt database secret for health check on ${id}: ${describeError(error)}`);
      return {
        healthy: false,
        message: "Stored database credentials could not be decrypted.",
        measureLatency: false,
      };
    }

    const login = await testDatabaseLogin({
      database: databaseName,
      user: databaseUser,
      password,
      port: databasePort,
    });
    return login.ok
      ? { healthy: true, message: "Connected to the tenant PostgreSQL database (SELECT 1 ok)." }
      : { healthy: false, message: login.message };
  });
}

/**
 * Description: Test live connectivity and IAM isolation with MinIO AIStor for a tenant.
 * Input: Tenant UUID.
 * Output: healthy or unhealthy with diagnostic details and latency, or not_found.
 * Use case: Storage Information "Health check" button on /platform/tenants/[id].
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export async function checkTenantStorageHealth(id: string): Promise<TenantHealthCheckResult> {
  if (!isUuid(id)) return NOT_FOUND;

  let tenant: {
    status: string;
    buckets: {
      bucketName: string;
      accessKey: string;
      secretRef: string;
      policyName: string;
    }[];
  } | null;
  try {
    tenant = await getControlDb().tenant.findUnique({
      where: { id },
      select: {
        status: true,
        buckets: {
          where: { status: { not: "retired" } },
          take: 1,
          select: {
            bucketName: true,
            accessKey: true,
            secretRef: true,
            policyName: true,
          },
        },
      },
    });
  } catch (error) {
    console.error(`[tenants] control DB unreachable during storage health check for ${id}: ${describeError(error)}`);
    return {
      ok: true,
      status: "unhealthy",
      message: "The control-plane database could not be reached to load storage details.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!tenant) return NOT_FOUND;

  return measureProbe(() =>
    probeTenantStorageHealth({
      tenantId: id,
      tenantStatus: tenant.status,
      bucket: tenant.buckets[0] ?? null,
    }),
  );
}
