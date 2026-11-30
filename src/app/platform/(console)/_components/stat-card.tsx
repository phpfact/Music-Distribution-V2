import type { ReactNode } from "react";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CountDetails } from "./count-details";
import { Icon, type IconName } from "./icons";

/** What the figure's details dialog shows (see CountDetails). */
export type StatCardDetails = {
  /** The dialog title, e.g. "Active tenants". */
  title: ReactNode;
  /** One sentence under the title. */
  description?: ReactNode;
  /** How the figure is calculated, in plain words. */
  calculation: ReactNode;
  /** The records behind the figure; mounted only while the dialog is open. */
  records: ReactNode;
};

type StatCardProps = {
  label: string;
  icon: IconName;
  /** The figure; null shows a dash (the note says why), never a made-up 0. */
  value: number | null;
  /** The small line under the figure. */
  note?: ReactNode;
  /**
   * The figure's supporting records. Required by CLAUDE.md for every count
   * that is shown; omitted only when there is no figure (value null).
   */
  details?: StatCardDetails;
};

const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

/**
 * Description: One independent summary metric card for dashboards and management directories.
 * Input: The label, the icon, the figure (or null when unknown), an optional
 *   note and the figure's details (calculation and records).
 * Output: A card inside a `<dl>`: the label as `<dt>`, the figure and note as
 *   `<dd>`. With details, the figure is a button that opens the details dialog.
 * Use case: "Total tenants", "Active", "Suspended", "Pending setup", notification
 *   counts, RBAC summaries and dashboard metrics; every shown figure can be verified record by record.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-11-30
 */
export function StatCard({ label, icon, value, note, details }: StatCardProps) {
  // The number as text, formatted with thousands separators.
  const figure = value === null ? null : NUMBER_FORMAT.format(value);

  return (
    <Card className="@container/card h-full min-w-0 justify-between gap-2.5 py-4 shadow-xs">
      <CardHeader className="grid-rows-1 items-center gap-2 px-4">
        <CardTitle className="min-w-0 text-sm font-medium text-fg">
          <dt className="truncate" title={label}>
            {label}
          </dt>
        </CardTitle>
        <CardAction className="row-span-1 self-center">
          <span
            data-slot="stat-card-icon"
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-primary"
          >
            <Icon name={icon} className="size-4" />
          </span>
        </CardAction>
      </CardHeader>

      <CardContent className="px-4">
        <dd className="flex min-w-0 flex-col gap-1">
          <span className="min-w-0 break-words text-2xl font-semibold tracking-tight tabular-nums text-fg @[210px]/card:text-3xl">
            {figure === null ? (
              <>
                {/* No figure: a dash for the eye, "No data" for screen readers. */}
                <span aria-hidden="true">—</span>
                <span className="sr-only">No data</span>
              </>
            ) : details ? (
              // A figure with details: pressing it opens the calculation and the records.
              <CountDetails
                label={`${label}: ${figure}. Show the records behind this figure.`}
                title={details.title}
                description={details.description}
                calculation={details.calculation}
                records={details.records}
                className="text-2xl font-semibold tracking-tight tabular-nums @[210px]/card:text-3xl"
              >
                {figure}
              </CountDetails>
            ) : (
              figure
            )}
          </span>
          {note ? <span className="min-w-0 truncate text-xs text-fg-subtle">{note}</span> : null}
        </dd>
      </CardContent>
    </Card>
  );
}
