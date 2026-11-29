import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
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
 * Description: One summary figure of the dashboard and the tenant directory.
 * Input: The label, the icon, the figure (or null when unknown), an optional
 *   note and the figure's details (calculation and records).
 * Output: A card inside a `<dl>`: the label as `<dt>`, the figure and note as
 *   `<dd>`. With details, the figure is a button that opens the details dialog.
 * Use case: "Total tenants", "Active", "Suspended", "Pending setup" and the
 *   dashboard widgets; every shown figure can be verified record by record.
 * Author: Mr. Sachin Sharma
 * Created: 2026-10-15
 * Last modified: 2026-10-15
 */
export function StatCard({ label, icon, value, note, details }: StatCardProps) {
  // The number as text, formatted with thousands separators.
  const figure = value === null ? null : NUMBER_FORMAT.format(value);

  return (
    <Card className="relative min-w-0 gap-0 overflow-hidden p-3.5 shadow-xs sm:p-4">
      <div className="flex items-center justify-between gap-2.5">
        <dt className="text-xs font-medium text-fg-muted truncate sm:text-sm">{label}</dt>
        <span data-slot="stat-card-icon" className="grid size-7 shrink-0 place-items-center rounded-lg bg-accent-soft text-primary sm:size-8">
          <Icon name={icon} className="size-4" />
        </span>
      </div>
      <dd className="mt-2 sm:mt-2.5">
        {figure === null ? (
          <>
            {/* No figure: a dash for the eye, "No data" for screen readers. */}
            <span aria-hidden="true" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              —
            </span>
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
            className="text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl"
          >
            {figure}
          </CountDetails>
        ) : (
          <span className="text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">{figure}</span>
        )}
        {note ? <div className="mt-1 text-[11px] leading-4 text-fg-subtle truncate sm:text-xs">{note}</div> : null}
      </dd>
    </Card>
  );
}
