import "server-only";
/**
 * Live diagnostic health checks for a tenant's PostgreSQL database, MinIO
 * AIStor storage connection, testing domain (SaaS subdomain), and live domain
 * (custom domain) (.vibe/memory/tenant-management.md,
 * .vibe/memory/object-storage.md). Read-only and secret-free.
 */
import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getControlDb } from "@/lib/db/control";
import { checkSubdomainDns, type DnsResolver } from "@/lib/domains/dns";
import { subdomainHost } from "@/lib/domains/rules";
import { getEnv } from "@/lib/env";
import { describeError } from "@/lib/platform-auth/session";
import { testDatabaseLogin } from "@/lib/provisioning";
import { readSecret } from "@/lib/secrets";
import { probeTenantStorageHealth } from "@/lib/storage/buckets";
import { withTimeout } from "@/lib/with-timeout";
import { isUuid, type ServiceFailure } from "./common";

export type HealthStatus        = "healthy" | "unhealthy";
export type ServiceHealthStatus = "healthy" | "unhealthy" | "unknown";
export type TenantHealthService = "database" | "storage" | "testing_domain" | "live_domain";

export type TenantHealthCheckResult =
  | {
      ok: true;
      status: HealthStatus;
      message: string;
      latencyMs: number | null;
      checkedAt: string;
    }
  | ServiceFailure<"not_found">;

export type TenantServiceHealthProbeResult =
  | {
      ok: true;
      status: ServiceHealthStatus;
      message: string;
      latencyMs: number | null;
      checkedAt: string;
    }
  | ServiceFailure<"not_found">;

export type TenantServiceHealthResult =
  | {
      ok: true;
      service: TenantHealthService;
      status: ServiceHealthStatus;
      message: string;
      latencyMs: number | null;
      checkedAt: string;
    }
  | ServiceFailure<"not_found">;

export type DomainHttpProbeOutcome =
  | { ok: true; statusCode: number; protocol: "http" | "https" }
  | { ok: false; reason: "tls" | "timeout" | "unreachable" | "blocked"; message: string };

export type DomainHealthDeps = {
  dnsResolver?: DnsResolver;
  httpProbe?: (target: {
    host: string;
    useLocalLoopback: boolean;
    localPort: number;
    resolvedAddresses?: readonly string[];
  }) => Promise<DomainHttpProbeOutcome>;
  localPort?: number;
};

const HTTP_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_APP_PORT      = 3000;

const TLS_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_SSL_WRONG_VERSION_NUMBER",
]);

const TIMEOUT_ERROR_CODES = new Set(["ETIMEDOUT", "ESOCKETTIMEDOUT", "ABORT_ERR"]);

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
  const outcome = await measureServiceProbe(async () => {
    const res = await probe();
    return {
      status: res.healthy ? "healthy" : "unhealthy",
      message: res.message,
      measureLatency: res.measureLatency,
    };
  });
  return {
    ok: true,
    status: outcome.status === "healthy" ? "healthy" : "unhealthy",
    message: outcome.message,
    latencyMs: outcome.latencyMs,
    checkedAt: outcome.checkedAt,
  };
}

/**
 * Description: Measure one 3-state service health probe with elapsed milliseconds.
 * Input: Async probe callback returning { status, message } and optional latency skip.
 * Output: Normalized healthy/unhealthy/unknown diagnostic result with elapsed milliseconds.
 * Use case: Domain health checks and unified 4-service health wrapper.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
async function measureServiceProbe(
  probe: () => Promise<{ status: ServiceHealthStatus; message: string; measureLatency?: boolean }>,
): Promise<Extract<TenantServiceHealthProbeResult, { ok: true }>> {
  const startedAt = performance.now();
  const checkedAt = new Date().toISOString();
  const outcome   = await probe();
  const latencyMs =
    outcome.measureLatency === false ? null : Math.max(1, Math.round(performance.now() - startedAt));
  return {
    ok: true,
    status: outcome.status,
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

// ---------------------------------------------------------------------------
// Domain health checks (Testing Domain = SaaS subdomain; Live Domain = Custom)

/**
 * Description: Tell whether a base domain or host runs locally in development.
 * Input: Hostname or PLATFORM_BASE_DOMAIN.
 * Output: True for localhost, *.localhost, and *.test.
 * Use case: checkTenantTestingDomainHealth and checkTenantLiveDomainHealth.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function isLocalDomainHost(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".test");
}

/**
 * Description: Resolve the HTTP port used by this Next.js server for local domain probes.
 * Input: Optional explicit override from test deps.
 * Output: Valid TCP port (1-65535), defaulting to PORT or 3000.
 * Use case: Local *.localhost loopback HTTP health probes.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function resolveLocalAppPort(override?: number): number {
  if (override && Number.isInteger(override) && override >= 1 && override <= 65535) {
    return override;
  }
  const raw  = process.env.PORT?.trim();
  const port = raw ? Number(raw) : DEFAULT_APP_PORT;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_APP_PORT;
}

/**
 * Description: Check whether an IP address is disallowed for outbound domain health checks.
 * Input: IP string and whether private/loopback targets are allowed (dev/test vs prod).
 * Output: True when the IP must be blocked (SSRF guard against metadata/internal networks).
 * Use case: Live and production domain DNS resolution before HTTP requests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function isBlockedTargetIp(ip: string, allowPrivateAndLoopback: boolean): boolean {
  const cleaned = ip.trim().toLowerCase().split("%")[0] ?? "";
  const version = isIP(cleaned);
  if (version === 0) return true;

  if (version === 6) {
    if (cleaned.startsWith("::ffff:")) {
      const mapped = cleaned.slice("::ffff:".length);
      if (isIP(mapped) === 4) return isBlockedTargetIp(mapped, allowPrivateAndLoopback);
    }
    if (cleaned === "::" || cleaned === "0:0:0:0:0:0:0:0") return true;
    if (cleaned.startsWith("fe80:") || cleaned.startsWith("fe9") || cleaned.startsWith("fea") || cleaned.startsWith("feb")) {
      return true;
    }
    if (cleaned.startsWith("ff")) return true;
    if (!allowPrivateAndLoopback) {
      if (cleaned === "::1" || cleaned === "0:0:0:0:0:0:0:1") return true;
      if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true;
    }
    return false;
  }

  const octets = cleaned.split(".").map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = octets as [number, number, number, number];
  // Always block unspecified, link-local / cloud metadata (169.254.0.0/16), multicast, and reserved.
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a >= 224) return true;

  if (!allowPrivateAndLoopback) {
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Description: Extract an error code from a Node network/TLS error or its cause.
 * Input: Unknown thrown error.
 * Output: Error code string or empty string.
 * Use case: Classifying TLS, timeout, and connectivity failures safely.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
function networkErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  if ("cause" in error) return networkErrorCode((error as { cause: unknown }).cause);
  return "";
}

/**
 * Description: Execute one bounded HTTP/HTTPS GET request without following redirects.
 * Input: Protocol, target hostname/port/Host header, optional pinned IP, and timeout.
 * Output: HTTP status code; rejects on timeout or socket/TLS error.
 * Use case: defaultDomainHttpProbe.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
async function performSingleHttpRequest(options: {
  protocol: "http" | "https";
  hostname: string;
  port: number;
  hostHeader: string;
  pinnedIp?: string;
  timeoutMs: number;
}): Promise<number> {
  const { protocol, hostname, port, hostHeader, pinnedIp, timeoutMs } = options;
  const transport = protocol === "https" ? https : http;
  const family    = pinnedIp ? (isIP(pinnedIp) === 6 ? 6 : 4) : undefined;

  return withTimeout(
    () =>
      new Promise<number>((resolve, reject) => {
        const requestOptions: https.RequestOptions = {
          hostname,
          port,
          path: "/",
          method: "GET",
          timeout: timeoutMs,
          headers: {
            Host: hostHeader,
            Accept: "text/html,application/json;q=0.9,*/*;q=0.8",
            "User-Agent": "MusicDistribution-HealthCheck/1.0",
            Connection: "close",
          },
          ...(protocol === "https" ? { servername: hostname, rejectUnauthorized: true } : {}),
          ...(pinnedIp && family
            ? {
                lookup: (_h, _opts, callback) => {
                  callback(null, pinnedIp, family);
                },
              }
            : {}),
        };

        const req = transport.request(requestOptions, (res) => {
          const status = res.statusCode ?? 0;
          res.resume();
          resolve(status);
        });

        req.on("timeout", () => {
          const err = new Error("Domain health check timed out") as Error & { code?: string };
          err.code = "ETIMEDOUT";
          req.destroy(err);
        });

        req.on("error", (error) => {
          reject(error);
        });

        req.end();
      }),
    timeoutMs + 250,
    () => {
      const err = new Error("Domain health check timed out") as Error & { code?: string };
      err.code = "ETIMEDOUT";
      return err;
    },
  );
}

/**
 * Description: Run a live HTTP/HTTPS health probe for a tenant domain.
 * Input: Target host, whether local loopback routing applies, local port, and resolved IPs.
 * Output: HTTP status code & protocol, or a safe categorized failure reason.
 * Use case: Production default probe for Testing Domain and Live Domain health checks.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
async function defaultDomainHttpProbe(target: {
  host: string;
  useLocalLoopback: boolean;
  localPort: number;
  resolvedAddresses?: readonly string[];
}): Promise<DomainHttpProbeOutcome> {
  if (target.useLocalLoopback) {
    const hostHeader = target.localPort === 80 ? target.host : `${target.host}:${target.localPort}`;
    try {
      const statusCode = await performSingleHttpRequest({
        protocol: "http",
        hostname: "127.0.0.1",
        port: target.localPort,
        hostHeader,
        pinnedIp: "127.0.0.1",
        timeoutMs: HTTP_PROBE_TIMEOUT_MS,
      });
      return { ok: true, statusCode, protocol: "http" };
    } catch (error) {
      const code = networkErrorCode(error);
      if (TIMEOUT_ERROR_CODES.has(code)) {
        return { ok: false, reason: "timeout", message: "The testing domain request timed out." };
      }
      return { ok: false, reason: "unreachable", message: "Could not reach the testing domain over HTTP." };
    }
  }

  const allowPrivateAndLoopback = getEnv().nodeEnv !== "production";
  const addresses = target.resolvedAddresses ?? [];
  const safeIp = addresses.find((ip) => !isBlockedTargetIp(ip, allowPrivateAndLoopback));
  if (!safeIp) {
    return {
      ok: false,
      reason: "blocked",
      message: "Domain resolved to an unsupported or restricted IP address.",
    };
  }

  try {
    const statusCode = await performSingleHttpRequest({
      protocol: "https",
      hostname: target.host,
      port: 443,
      hostHeader: target.host,
      pinnedIp: safeIp,
      timeoutMs: HTTP_PROBE_TIMEOUT_MS,
    });
    return { ok: true, statusCode, protocol: "https" };
  } catch (httpsError) {
    const code = networkErrorCode(httpsError);
    if (TLS_ERROR_CODES.has(code)) {
      return {
        ok: false,
        reason: "tls",
        message: "TLS/SSL certificate validation failed for this domain.",
      };
    }
    if (TIMEOUT_ERROR_CODES.has(code)) {
      return {
        ok: false,
        reason: "timeout",
        message: "Domain health check timed out waiting for an HTTPS response.",
      };
    }
    if (code === "ECONNREFUSED") {
      try {
        const statusCode = await performSingleHttpRequest({
          protocol: "http",
          hostname: target.host,
          port: 80,
          hostHeader: target.host,
          pinnedIp: safeIp,
          timeoutMs: HTTP_PROBE_TIMEOUT_MS,
        });
        return { ok: true, statusCode, protocol: "http" };
      } catch (httpError) {
        const httpCode = networkErrorCode(httpError);
        if (TIMEOUT_ERROR_CODES.has(httpCode)) {
          return {
            ok: false,
            reason: "timeout",
            message: "Domain health check timed out waiting for a response.",
          };
        }
        return {
          ok: false,
          reason: "unreachable",
          message: "Could not establish an HTTPS or HTTP connection to this domain.",
        };
      }
    }
    return {
      ok: false,
      reason: "unreachable",
      message: "Could not establish a connection to this domain.",
    };
  }
}

/**
 * Description: Resolve a public/live hostname to IP addresses with timeout protection.
 * Input: Hostname and optional test DNS resolver.
 * Output: List of resolved IP strings, or a safe diagnostic failure message.
 * Use case: checkTenantTestingDomainHealth (non-localhost) and checkTenantLiveDomainHealth.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
async function resolveDomainAddresses(
  host: string,
  resolver?: DnsResolver,
): Promise<{ ok: true; addresses: string[] } | { ok: false; message: string }> {
  try {
    const addresses = resolver
      ? await resolver.lookup(host)
      : await withTimeout(
          () => dnsLookup(host, { all: true }).then((entries) => entries.map((entry) => entry.address)),
          HTTP_PROBE_TIMEOUT_MS,
          () => {
            const err = new Error("DNS query timed out") as Error & { code?: string };
            err.code = "ETIMEDOUT";
            return err;
          },
        );
    if (addresses.length === 0) {
      return { ok: false, message: `${host} does not resolve to an IP address in DNS.` };
    }
    return { ok: true, addresses };
  } catch (error) {
    const code = networkErrorCode(error);
    if (code === "ETIMEOUT" || code === "ETIMEDOUT") {
      return { ok: false, message: `DNS lookup for ${host} timed out.` };
    }
    return { ok: false, message: `${host} could not be resolved in DNS.` };
  }
}

/**
 * Description: Test live DNS and HTTP availability of a tenant's testing domain (SaaS subdomain).
 * Input: Tenant UUID and optional DNS/HTTP probe dependencies for tests.
 * Output: healthy, unhealthy, or unknown status with sanitized diagnostic message and latency, or not_found.
 * Use case: Tenant Management Health column "Testing Domain" check.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function checkTenantTestingDomainHealth(
  id: string,
  deps: DomainHealthDeps = {},
): Promise<TenantServiceHealthProbeResult> {
  if (!isUuid(id)) return NOT_FOUND;

  let tenant: {
    status: string;
    domains: {
      hostname: string;
      status: string;
    }[];
  } | null;
  try {
    tenant = await getControlDb().tenant.findUnique({
      where: { id },
      select: {
        status: true,
        domains: {
          where: { type: "subdomain" },
          take: 1,
          select: { hostname: true, status: true },
        },
      },
    });
  } catch (error) {
    console.error(`[tenants] control DB unreachable during testing domain check for ${id}: ${describeError(error)}`);
    return {
      ok: true,
      status: "unhealthy",
      message: "The control-plane database could not be reached to load testing domain details.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!tenant) return NOT_FOUND;

  const subdomain = tenant.domains[0] ?? null;
  if (!subdomain) {
    return {
      ok: true,
      status: "unhealthy",
      message: "No testing domain (SaaS subdomain) is configured for this tenant.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }

  const { platformBaseDomain } = getEnv();
  const fullHost               = subdomainHost(subdomain.hostname, platformBaseDomain);
  const useLocalLoopback       = isLocalDomainHost(platformBaseDomain);
  const localPort              = resolveLocalAppPort(deps.localPort);
  const probeHttp              = deps.httpProbe ?? defaultDomainHttpProbe;

  return measureServiceProbe(async () => {
    const dns = await checkSubdomainDns(subdomain.hostname, platformBaseDomain, deps.dnsResolver);
    if (!dns.ok) {
      return { status: "unhealthy", message: dns.message };
    }

    let resolvedAddresses: string[] | undefined;
    if (!useLocalLoopback) {
      const resolved = await resolveDomainAddresses(fullHost, deps.dnsResolver);
      if (!resolved.ok) {
        return { status: "unhealthy", message: resolved.message };
      }
      resolvedAddresses = resolved.addresses;
    }

    const httpResult = await probeHttp({
      host: fullHost,
      useLocalLoopback,
      localPort,
      resolvedAddresses,
    });
    if (!httpResult.ok) {
      return { status: "unhealthy", message: httpResult.message };
    }
    if (httpResult.statusCode < 200 || httpResult.statusCode >= 400) {
      return {
        status: "unhealthy",
        message: `Testing domain (${fullHost}) returned HTTP ${httpResult.statusCode}.`,
      };
    }

    if (subdomain.status === "failed") {
      return {
        status: "unhealthy",
        message: `Testing domain (${fullHost}) verification is marked failed.`,
      };
    }
    if (subdomain.status !== "active") {
      return {
        status: "unknown",
        message: `Testing domain (${fullHost}) responded (HTTP ${httpResult.statusCode}), awaiting setup verification.`,
      };
    }
    if (tenant.status === "suspended") {
      return {
        status: "healthy",
        message: `Testing domain (${fullHost}) is reachable (HTTP ${httpResult.statusCode}; workspace suspended).`,
      };
    }
    return {
      status: "healthy",
      message: `Testing domain (${fullHost}) is reachable and responding (HTTP ${httpResult.statusCode}).`,
    };
  });
}

/**
 * Description: Test live DNS and HTTP availability of a tenant's live domain (custom domain).
 * Input: Tenant UUID and optional DNS/HTTP probe dependencies for tests.
 * Output: healthy, unhealthy, or unknown (when unconfigured/pending) with latency, or not_found.
 * Use case: Tenant Management Health column "Live Domain" check.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function checkTenantLiveDomainHealth(
  id: string,
  deps: DomainHealthDeps = {},
): Promise<TenantServiceHealthProbeResult> {
  if (!isUuid(id)) return NOT_FOUND;

  let tenant: {
    status: string;
    domains: {
      hostname: string;
      status: string;
    }[];
  } | null;
  try {
    tenant = await getControlDb().tenant.findUnique({
      where: { id },
      select: {
        status: true,
        domains: {
          where: { type: "custom" },
          take: 1,
          select: { hostname: true, status: true },
        },
      },
    });
  } catch (error) {
    console.error(`[tenants] control DB unreachable during live domain check for ${id}: ${describeError(error)}`);
    return {
      ok: true,
      status: "unhealthy",
      message: "The control-plane database could not be reached to load live domain details.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!tenant) return NOT_FOUND;

  const custom = tenant.domains[0] ?? null;
  if (!custom) {
    return {
      ok: true,
      status: "unknown",
      message: "No live domain is configured for this tenant.",
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    };
  }

  const probeHttp = deps.httpProbe ?? defaultDomainHttpProbe;
  const localPort = resolveLocalAppPort(deps.localPort);

  return measureServiceProbe(async () => {
    const resolved = await resolveDomainAddresses(custom.hostname, deps.dnsResolver);
    if (!resolved.ok) {
      return { status: "unhealthy", message: resolved.message };
    }

    const httpResult = await probeHttp({
      host: custom.hostname,
      useLocalLoopback: false,
      localPort,
      resolvedAddresses: resolved.addresses,
    });
    if (!httpResult.ok) {
      return { status: "unhealthy", message: httpResult.message };
    }
    if (httpResult.statusCode < 200 || httpResult.statusCode >= 400) {
      const pendingHint =
        httpResult.statusCode === 404 && custom.status !== "active"
          ? " DNS ownership verification is still pending."
          : "";
      return {
        status: "unhealthy",
        message: `Live domain (${custom.hostname}) returned HTTP ${httpResult.statusCode}.${pendingHint}`,
      };
    }

    if (custom.status === "failed") {
      return {
        status: "unhealthy",
        message: `Live domain (${custom.hostname}) verification is marked failed.`,
      };
    }
    if (custom.status !== "active") {
      return {
        status: "unknown",
        message: `Live domain (${custom.hostname}) responded (HTTP ${httpResult.statusCode}), awaiting DNS verification.`,
      };
    }
    if (tenant.status === "suspended") {
      return {
        status: "healthy",
        message: `Live domain (${custom.hostname}) is reachable (HTTP ${httpResult.statusCode}; workspace suspended).`,
      };
    }
    return {
      status: "healthy",
      message: `Live domain (${custom.hostname}) is reachable and responding (HTTP ${httpResult.statusCode}).`,
    };
  });
}

/**
 * Description: Run one live health check for a specific tenant service independently.
 * Input: Tenant UUID, target service key, and optional test dependencies.
 * Output: Normalized 3-state health result tagged with the service key, or not_found.
 * Use case: POST /platform/tenants/[id]/health endpoint.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-01
 * Last modified: 2026-12-01
 */
export async function checkTenantServiceHealth(
  id: string,
  service: TenantHealthService,
  deps: DomainHealthDeps = {},
): Promise<TenantServiceHealthResult> {
  const result: TenantServiceHealthProbeResult =
    service === "database"
      ? await checkTenantDatabaseHealth(id)
      : service === "storage"
        ? await checkTenantStorageHealth(id)
        : service === "testing_domain"
          ? await checkTenantTestingDomainHealth(id, deps)
          : await checkTenantLiveDomainHealth(id, deps);

  if (!result.ok) return result;
  return { ...result, service };
}
