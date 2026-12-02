/**
 * Display formatting for the tenant screens. Pure: the same input gives the
 * same text on the server and in the browser, whatever their time zones, so
 * dates are written in UTC and say so when they include a time.
 */

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

const TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

/**
 * Description: Parse an ISO date string.
 * Input: The ISO text.
 * Output: The Date, or null when the text is not a date.
 * Use case: formatDate and formatDateTime.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function parse(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Description: Format a date for display (UTC).
 * Input: The ISO text.
 * Output: "14 Oct 2026"; "—" for a value that is not a date.
 * Use case: Directory, details and count dialogs.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function formatDate(iso: string): string {
  const date = parse(iso);
  return date ? DATE_FORMAT.format(date) : "—";
}

/**
 * Description: Format a date and time for display (UTC, labelled).
 * Input: The ISO text.
 * Output: "14 Oct 2026, 07:03 UTC"; "—" for a value that is not a date.
 * Use case: Details page (history, domain checks, suspension).
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function formatDateTime(iso: string): string {
  const date = parse(iso);
  return date ? `${DATE_FORMAT.format(date)}, ${TIME_FORMAT.format(date)} UTC` : "—";
}

/**
 * Description: Format a count with thousands separators.
 * Input: The number.
 * Output: "1,234".
 * Use case: Tenant screens.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function formatCount(value: number): string {
  return NUMBER_FORMAT.format(value);
}

/**
 * Description: Tell whether a host only resolves on a developer's machine.
 * Input: The host.
 * Output: True for localhost, *.localhost and *.test (served over plain HTTP).
 * Use case: tenantSiteUrl.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
function isLocalHost(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".test");
}

/**
 * Description: Build the address a tenant host opens at.
 * Input: The tenant host and the console request's host and forwarded scheme.
 * Output: The URL with the console request's scheme and port carried over
 *   ("acme.localhost" from "127.0.0.1:3000" → "http://acme.localhost:3000").
 * Use case: The active subdomain link on the details page.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-14
 * Last modified: 2026-10-15
 */
export function tenantSiteUrl(
  host: string,
  request: { host: string | null; forwardedProto: string | null },
): string {
  const proto  = request.forwardedProto?.split(",")[0]?.trim().toLowerCase();
  const scheme = proto === "http" || proto === "https" ? proto : isLocalHost(host) ? "http" : "https";
  // "[::1]:3000" and "127.0.0.1:3000" both end in ":<port>".
  const port        = request.host?.match(/:([0-9]{1,5})$/)?.[1];
  const defaultPort = scheme === "https" ? "443" : "80";
  return port && port !== defaultPort ? `${scheme}://${host}:${port}` : `${scheme}://${host}`;
}

/**
 * Description: Validate and normalize a tenant domain host into a safe external HTTP/HTTPS website URL.
 * Input: Raw domain host (or URL) and console request host/scheme context.
 * Output: Validated `http://` or `https://` URL string, or null if invalid or unsafe protocol/format.
 * Use case: Clickable domain links in Tenant Management listing opening cleanly in a new tab.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function safeTenantWebsiteUrl(
  domain: string | null | undefined,
  request: { host: string | null; forwardedProto: string | null },
): string | null {
  if (typeof domain !== "string") return null;
  const trimmed = domain.trim();
  if (!trimmed || trimmed.startsWith("//")) return null;
  if (/[\s\u0000-\u001F\u007F\\@?#;]/.test(trimmed)) return null;

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed);
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname.length > 253 ||
    hostname.includes("..") ||
    !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(hostname)
  ) {
    return null;
  }

  // If explicit port or explicit http/https scheme was supplied, validate normalized origin directly.
  if (hasScheme) {
    return parsed.origin;
  }

  const candidate = tenantSiteUrl(hostname, request);
  try {
    const validated = new URL(candidate);
    if (validated.protocol !== "http:" && validated.protocol !== "https:") return null;
    return validated.href;
  } catch {
    return null;
  }
}
