/**
 * Platform Owner panel shared date-range parsing, validation, and UTC boundary
 * calculation.
 *
 * Every Platform Owner screen stores and renders dates in UTC calendar days,
 * so user-picked YYYY-MM-DD dates convert to half-open UTC timestamp intervals
 * `[startOfDayUTC, startOfNextDayUTC)` — inclusive of records created up to
 * 23:59:59.999Z on End Date without midnight-cutoff bugs.
 */

export type DateRangeInput = {
  from?: string;
  to?: string;
};

export type DateRangeFilter = {
  from: string;
  to: string;
};

export type DateRangeBounds = {
  gte?: Date;
  lt?: Date;
};

export type DateRangeValidationResult =
  | {
      ok: true;
      value: DateRangeFilter;
      bounds: DateRangeBounds;
    }
  | {
      ok: false;
      error: string;
      field: "from" | "to" | "range";
    };

export const EMPTY_DATE_RANGE: DateRangeFilter = {
  from: "",
  to: "",
};

type CalendarDateParts = {
  year: number;
  month: number;
  day: number;
  iso: string;
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const UTC_DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * Description: Parses and validates a calendar date string in strict YYYY-MM-DD form without timezone drift or overflow (e.g. rejects 2026-02-30).
 * Input: Unknown query/input value representing a calendar date.
 * Output: Normalized numeric year, month, day, and canonical ISO calendar string, or null when invalid or empty.
 * Use case: Shared parser for URL search params and DateRangeFilter client/server validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function parseCalendarDate(raw: unknown): CalendarDateParts | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const match = DATE_PATTERN.exec(trimmed);
  if (!match) return null;

  const year  = Number(match[1]);
  const month = Number(match[2]);
  const day   = Number(match[3]);
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  // Construct explicitly from integer parts so local timezone never shifts the day.
  const utc = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day, iso: trimmed };
}

/**
 * Description: Converts parsed calendar parts to 00:00:00.000Z of that UTC calendar date.
 * Input: Validated CalendarDateParts object.
 * Output: UTC Date representing the inclusive lower bound of the selected start day.
 * Use case: Building `[gte, lt)` database range predicates.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function toUtcStartOfDay(parts: CalendarDateParts): Date {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0));
}

/**
 * Description: Converts parsed calendar parts to 00:00:00.000Z of the day immediately after that UTC calendar date.
 * Input: Validated CalendarDateParts object.
 * Output: UTC Date representing the exclusive upper bound so all timestamps on End Date up to 23:59:59.999Z match `< lt`.
 * Use case: Ensuring End Date filtering is inclusive across the full calendar day.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function toUtcNextDayStart(parts: CalendarDateParts): Date {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1, 0, 0, 0, 0));
}

/**
 * Description: Reads the first scalar string value from Next.js URL searchParams entries.
 * Input: Raw search parameter value (`string | string[] | undefined`).
 * Output: Trimmed string when present, or empty string.
 * Use case: Normalizing `from` and `to` query parameters in server pages and list query parsers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function pickQueryString(value: string | string[] | undefined): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
}

/**
 * Description: Validates a user-provided Start Date / End Date pair and produces half-open UTC bounds when valid.
 * Input: Optional `from` and `to` strings (`""` allowed on either or both sides).
 * Output: Discriminated validation result containing normalized values + UTC bounds, or a field-specific user-friendly error message.
 * Use case: Client-side filter form validation before navigation and server-side query guardrails.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function validateDateRange(input: DateRangeInput): DateRangeValidationResult {
  const rawFrom = typeof input.from === "string" ? input.from.trim() : "";
  const rawTo   = typeof input.to === "string" ? input.to.trim() : "";

  const fromParts = rawFrom ? parseCalendarDate(rawFrom) : null;
  if (rawFrom && !fromParts) {
    return { ok: false, error: "Enter a valid start date.", field: "from" };
  }

  const toParts = rawTo ? parseCalendarDate(rawTo) : null;
  if (rawTo && !toParts) {
    return { ok: false, error: "Enter a valid end date.", field: "to" };
  }

  if (fromParts && toParts && fromParts.iso > toParts.iso) {
    return {
      ok: false,
      error: "Start Date cannot be later than End Date.",
      field: "range",
    };
  }

  const bounds: DateRangeBounds = {};
  if (fromParts) bounds.gte = toUtcStartOfDay(fromParts);
  if (toParts) bounds.lt = toUtcNextDayStart(toParts);

  return {
    ok: true,
    value: {
      from: fromParts?.iso ?? "",
      to: toParts?.iso ?? "",
    },
    bounds,
  };
}

/**
 * Description: Parses `from` and `to` URL search parameters into a guaranteed-valid DateRangeFilter (defaulting to unrestricted empty dates when missing or invalid).
 * Input: Search parameter map with optional `from` and `to` entries.
 * Output: Validated `DateRangeFilter` (`{ from: "", to: "" }` if omitted, malformed, or inverted).
 * Use case: Parsing SSR `searchParams` without applying any automatic default date cutoff or letting invalid URL values reach database queries.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function parseDateRangeParams(params: {
  from?: string | string[];
  to?: string | string[];
}): DateRangeFilter {
  const from = pickQueryString(params.from);
  const to   = pickQueryString(params.to);
  const checked = validateDateRange({ from, to });
  if (!checked.ok) {
    // Drop malformed individual params cleanly without losing an adjacent valid side unless inverted.
    if (checked.field === "from") {
      const onlyTo = validateDateRange({ from: "", to });
      return onlyTo.ok ? onlyTo.value : EMPTY_DATE_RANGE;
    }
    if (checked.field === "to") {
      const onlyFrom = validateDateRange({ from, to: "" });
      return onlyFrom.ok ? onlyFrom.value : EMPTY_DATE_RANGE;
    }
    return EMPTY_DATE_RANGE;
  }
  return checked.value;
}

/**
 * Description: Converts a `DateRangeFilter` into half-open UTC query bounds (`gte`, `lt`) or undefined when unrestricted.
 * Input: Optional partial `DateRangeFilter`.
 * Output: `{ gte?: Date; lt?: Date }` when at least one valid bound exists and the range is valid, or undefined.
 * Use case: Translating list/summary date filters into Prisma `DateTimeFilter` objects or SQL bounds.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function toUtcDateRangeBounds(
  range?: Partial<DateRangeFilter> | null,
): DateRangeBounds | undefined {
  if (!range) return undefined;
  const checked = validateDateRange({ from: range.from, to: range.to });
  if (!checked.ok) return undefined;
  if (!checked.bounds.gte && !checked.bounds.lt) return undefined;
  return checked.bounds;
}

/**
 * Description: Reports whether at least one valid date boundary (`from` or `to`) is currently active.
 * Input: Optional partial `DateRangeFilter`.
 * Output: Boolean indicating whether date filtering is active.
 * Use case: Controlling active filter badge state, toolbar clear-filter checks, and subtitle phrasing.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function hasDateRangeFilter(range?: Partial<DateRangeFilter> | null): boolean {
  return Boolean(toUtcDateRangeBounds(range));
}

/**
 * Description: Writes or clears normalized `from` and `to` parameters on a `URLSearchParams` instance.
 * Input: Target `URLSearchParams` and optional `DateRangeFilter`.
 * Output: Mutates `search` in place with valid non-empty date params or deletes empty keys.
 * Use case: Keeping URL query state consistent across search, status filters, role filters, and pagination links.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function applyDateRangeSearchParams(
  search: URLSearchParams,
  range?: Partial<DateRangeFilter> | null,
): void {
  const checked = validateDateRange({ from: range?.from, to: range?.to });
  if (!checked.ok) {
    search.delete("from");
    search.delete("to");
    return;
  }
  if (checked.value.from) search.set("from", checked.value.from);
  else search.delete("from");

  if (checked.value.to) search.set("to", checked.value.to);
  else search.delete("to");
}

/**
 * Description: Formats an ISO YYYY-MM-DD calendar date in UTC for compact display in the UI.
 * Input: ISO calendar string `YYYY-MM-DD`.
 * Output: Formatted UTC date string (e.g., `"15 Nov 2026"`), or original trimmed value if unparseable.
 * Use case: Rendering active date filter chips/buttons and aria descriptions cleanly.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function formatCalendarDate(iso: string): string {
  const parts = parseCalendarDate(iso);
  if (!parts) return iso.trim();
  return UTC_DATE_FORMATTER.format(toUtcStartOfDay(parts));
}

/**
 * Description: Builds a human-readable summary label for an active date-range filter.
 * Input: Normalized `DateRangeFilter`.
 * Output: Compact label (`"01 Nov 2026 – 15 Nov 2026"`, `"From 01 Nov 2026"`, `"Up to 15 Nov 2026"`, or `""` when empty).
 * Use case: Showing selected dates beside the Filter button across Platform Owner views.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function formatDateRangeSummary(range?: Partial<DateRangeFilter> | null): string {
  if (!range) return "";
  const checked = validateDateRange({ from: range.from, to: range.to });
  if (!checked.ok) return "";
  const { from, to } = checked.value;
  if (from && to) {
    return from === to
      ? formatCalendarDate(from)
      : `${formatCalendarDate(from)} – ${formatCalendarDate(to)}`;
  }
  if (from) return `From ${formatCalendarDate(from)}`;
  if (to) return `Up to ${formatCalendarDate(to)}`;
  return "";
}
