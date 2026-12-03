"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { Plus, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { SupportTicketListItem } from "@/lib/support/ticket-service";
import { SUPPORT_STATUS_LABELS, SUPPORT_TICKET_STATUSES } from "@/lib/support/rules";
import { DateRangeFilter } from "@/app/platform/(console)/_components/date-range-filter";
import { EmptyState } from "@/app/platform/(console)/_components/empty-state";
import {
  SupportCreatorTypeBadge,
  SupportStatusBadge,
  SupportToneBadge,
} from "./support-badges";
import { useOptionalSupportRealtime } from "./support-realtime-provider";

export type SupportTicketTableFilters = {
  search?: string;
  status?: string;
  categoryId?: string;
  priorityOptionId?: string;
  assignedOwnerId?: string;
  assignedToMe?: boolean;
  unassignedOnly?: boolean;
  awaitingResponse?: boolean;
  from?: string;
  to?: string;
  sortBy?: "createdAt" | "updatedAt" | "lastMessageAt";
  sortDir?: "asc" | "desc";
};

function buildPageHref(
  basePath: string,
  filters: SupportTicketTableFilters,
  nextPage: number,
): string {
  const qs = new URLSearchParams();
  if (filters.search) qs.set("q", filters.search);
  if (filters.status) qs.set("status", filters.status);
  if (filters.categoryId) qs.set("categoryId", filters.categoryId);
  if (filters.priorityOptionId) qs.set("priority", filters.priorityOptionId);
  if (filters.assignedOwnerId) qs.set("assignedOwnerId", filters.assignedOwnerId);
  if (filters.assignedToMe) qs.set("assigned", "me");
  if (filters.unassignedOnly) qs.set("assigned", "unassigned");
  if (filters.awaitingResponse) qs.set("awaiting", "1");
  if (filters.from) qs.set("from", filters.from);
  if (filters.to) qs.set("to", filters.to);
  if (filters.sortBy && filters.sortBy !== "lastMessageAt") qs.set("sortBy", filters.sortBy);
  if (filters.sortDir && filters.sortDir !== "desc") qs.set("sortDir", filters.sortDir);
  if (nextPage > 1) qs.set("page", String(nextPage));
  const s = qs.toString();
  return s ? `${basePath}?${s}` : basePath;
}

/**
 * Description: Reusable filterable, sortable, paginated Support Tickets directory table.
 * Input: Panel listing paths, visibility columns, ticket rows, totals, active URL filters, and filter options.
 * Output: Accessible search/filter bar, DateRangeFilter, responsive table, live WS refresh, EmptyState, and pagination.
 * Use case: Platform `/platform/support/tickets`, Tenant `/tenant/support`, and Customer `/customer/support`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportTicketsTable({
  basePath,
  detailBasePath,
  newTicketHref,
  showTenantColumn = false,
  showCreatorColumn = false,
  rows,
  total,
  page,
  pageSize,
  totalPages,
  filterOptions,
  currentFilters,
}: {
  basePath: string;
  detailBasePath: string;
  newTicketHref?: string;
  showTenantColumn?: boolean;
  showCreatorColumn?: boolean;
  rows: SupportTicketListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filterOptions: {
    categories: Array<{ id: string; name: string }>;
    priorities: Array<{ id: string; label: string }>;
    owners?: Array<{ id: string; name: string }>;
  };
  currentFilters: SupportTicketTableFilters;
}) {
  const router                = useRouter();
  const rt                    = useOptionalSupportRealtime();
  const subscribeGlobalEvents = rt?.subscribeGlobalEvents;
  const timer                 = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!subscribeGlobalEvents) return;
    return subscribeGlobalEvents((ev) => {
      if (
        ev.type === "UnreadCountUpdated" ||
        ev.type === "TicketAssigned" ||
        ev.type === "TicketStatusChanged"
      ) {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => router.refresh(), 350);
      }
    });
  }, [subscribeGlobalEvents, router]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const hasFilters = Boolean(
    currentFilters.search ||
      currentFilters.status ||
      currentFilters.categoryId ||
      currentFilters.priorityOptionId ||
      currentFilters.assignedOwnerId ||
      currentFilters.assignedToMe ||
      currentFilters.unassignedOnly ||
      currentFilters.awaitingResponse ||
      currentFilters.from ||
      currentFilters.to,
  );

  const preservedParams: Record<string, string | undefined> = {
    q: currentFilters.search,
    status: currentFilters.status,
    categoryId: currentFilters.categoryId,
    priority: currentFilters.priorityOptionId,
    assignedOwnerId: currentFilters.assignedOwnerId,
    assigned: currentFilters.assignedToMe ? "me" : currentFilters.unassignedOnly ? "unassigned" : undefined,
    awaiting: currentFilters.awaitingResponse ? "1" : undefined,
    sortBy: currentFilters.sortBy,
    sortDir: currentFilters.sortDir,
  };

  return (
    <Card className="shadow-xs">
      <CardContent className="flex flex-col gap-4 pt-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <search className="flex-1">
            <form action={basePath} method="GET" className="flex flex-wrap items-end gap-2.5">
              {currentFilters.from ? <input type="hidden" name="from" value={currentFilters.from} /> : null}
              {currentFilters.to ? <input type="hidden" name="to" value={currentFilters.to} /> : null}

              <div className="min-w-52 flex-1 sm:max-w-xs">
                <label htmlFor="ticket-search" className="mb-1 block text-xs font-medium text-fg-muted">
                  Search
                </label>
                <div className="relative">
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-fg-muted" />
                  <Input
                    id="ticket-search"
                    type="search"
                    name="q"
                    defaultValue={currentFilters.search ?? ""}
                    placeholder="Ticket #, subject, user..."
                    className="h-9 pl-8 text-sm"
                  />
                </div>
              </div>

              <div className="min-w-36">
                <label htmlFor="filter-status" className="mb-1 block text-xs font-medium text-fg-muted">
                  Status
                </label>
                <select
                  id="filter-status"
                  name="status"
                  defaultValue={currentFilters.status ?? ""}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-fg"
                >
                  <option value="">All Statuses</option>
                  {SUPPORT_TICKET_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {SUPPORT_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-40">
                <label htmlFor="filter-category" className="mb-1 block text-xs font-medium text-fg-muted">
                  Category
                </label>
                <select
                  id="filter-category"
                  name="categoryId"
                  defaultValue={currentFilters.categoryId ?? ""}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-fg"
                >
                  <option value="">All Categories</option>
                  {filterOptions.categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {filterOptions.priorities.length > 0 ? (
                <div className="min-w-36">
                  <label htmlFor="filter-priority" className="mb-1 block text-xs font-medium text-fg-muted">
                    Priority
                  </label>
                  <select
                    id="filter-priority"
                    name="priority"
                    defaultValue={currentFilters.priorityOptionId ?? ""}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-fg"
                  >
                    <option value="">All Priorities</option>
                    {filterOptions.priorities.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {filterOptions.owners && filterOptions.owners.length > 0 ? (
                <div className="min-w-40">
                  <label htmlFor="filter-owner" className="mb-1 block text-xs font-medium text-fg-muted">
                    Assigned To
                  </label>
                  <select
                    id="filter-owner"
                    name="assignedOwnerId"
                    defaultValue={currentFilters.assignedOwnerId ?? ""}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-fg"
                  >
                    <option value="">Anyone</option>
                    {filterOptions.owners.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              <div className="min-w-36">
                <label htmlFor="filter-sort" className="mb-1 block text-xs font-medium text-fg-muted">
                  Sort By
                </label>
                <select
                  id="filter-sort"
                  name="sortBy"
                  defaultValue={currentFilters.sortBy ?? "lastMessageAt"}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-fg"
                >
                  <option value="lastMessageAt">Last Message</option>
                  <option value="updatedAt">Last Updated</option>
                  <option value="createdAt">Created Date</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <Button type="submit" size="sm" className="h-9">
                  Apply
                </Button>
                {hasFilters ? (
                  <Button type="button" variant="ghost" size="sm" asChild className="h-9">
                    <Link href={basePath}>Reset</Link>
                  </Button>
                ) : null}
              </div>
            </form>
          </search>

          <div className="flex flex-wrap items-center gap-2">
            <DateRangeFilter
              basePath={basePath}
              from={currentFilters.from}
              to={currentFilters.to}
              preservedParams={preservedParams}
            />
            {newTicketHref ? (
              <Button asChild size="sm" className="h-9 gap-1.5">
                <Link href={newTicketHref}>
                  <Plus aria-hidden="true" className="size-4" />
                  New Ticket
                </Link>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-muted">
          <span>
            Showing {rows.length === 0 ? 0 : (page - 1) * pageSize + 1}–{(page - 1) * pageSize + rows.length} of{" "}
            {total} {total === 1 ? "ticket" : "tickets"}
          </span>
        </div>

        {rows.length === 0 ? (
          <EmptyState
            icon="life-buoy"
            title={hasFilters ? "No support tickets match these filters" : "No support tickets yet"}
            description={
              hasFilters
                ? "Try clearing your search or adjusting date/status filters to view other tickets."
                : newTicketHref
                  ? "Need help with your account, payouts, or technical questions? Open your first support ticket."
                  : "Support requests submitted by Tenants, Sub-Tenants, and Customers will appear here."
            }
            action={
              hasFilters ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={basePath}>Clear all filters</Link>
                </Button>
              ) : newTicketHref ? (
                <Button asChild size="sm">
                  <Link href={newTicketHref}>Create Support Ticket</Link>
                </Button>
              ) : null
            }
          />
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Support tickets directory"
            className="overflow-x-auto rounded-lg border border-border"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-border bg-muted/40 text-xs uppercase text-fg-muted">
                <tr>
                  <th scope="col" className="px-3.5 py-2.5">Ticket</th>
                  <th scope="col" className="px-3.5 py-2.5">Subject</th>
                  {showTenantColumn ? <th scope="col" className="px-3.5 py-2.5">Tenant</th> : null}
                  {showCreatorColumn ? <th scope="col" className="px-3.5 py-2.5">Creator</th> : null}
                  <th scope="col" className="px-3.5 py-2.5">Category</th>
                  <th scope="col" className="px-3.5 py-2.5">Priority</th>
                  <th scope="col" className="px-3.5 py-2.5">Assigned Support</th>
                  <th scope="col" className="px-3.5 py-2.5">Status</th>
                  <th scope="col" className="px-3.5 py-2.5">Activity</th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className={cn(
                      "transition-colors hover:bg-muted/25",
                      row.unreadCount > 0 ? "bg-primary/[0.03]" : undefined,
                    )}
                  >
                    <td className="px-3.5 py-3 align-top whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <Link
                          href={`${detailBasePath}/${row.id}`}
                          className="font-mono text-xs font-semibold text-primary hover:underline"
                        >
                          {row.ticketNumber}
                        </Link>
                        {row.unreadCount > 0 ? (
                          <Badge variant="default" className="h-5 min-w-5 justify-center rounded-full px-1.5 text-[10px]">
                            {row.unreadCount}
                          </Badge>
                        ) : null}
                      </div>
                    </td>

                    <td className="max-w-xs px-3.5 py-3 align-top">
                      <Link
                        href={`${detailBasePath}/${row.id}`}
                        className="line-clamp-1 font-medium text-fg hover:text-primary hover:underline"
                      >
                        {row.subject}
                      </Link>
                      {row.lastMessagePreview ? (
                        <p className="mt-0.5 line-clamp-1 text-xs text-fg-muted">
                          {row.lastMessagePreview}
                        </p>
                      ) : null}
                    </td>

                    {showTenantColumn ? (
                      <td className="px-3.5 py-3 align-top">
                        <p className="text-xs font-medium text-fg">{row.tenantName}</p>
                        <p className="text-[11px] text-fg-muted">{row.tenantDomain}</p>
                      </td>
                    ) : null}

                    {showCreatorColumn ? (
                      <td className="px-3.5 py-3 align-top">
                        <p className="text-xs font-medium text-fg">{row.creatorName}</p>
                        <div className="mt-0.5">
                          <SupportCreatorTypeBadge creatorType={row.creatorType} />
                        </div>
                      </td>
                    ) : null}

                    <td className="px-3.5 py-3 align-top text-xs text-fg whitespace-nowrap">
                      {row.categoryName}
                    </td>

                    <td className="px-3.5 py-3 align-top whitespace-nowrap">
                      {row.priorityName ? (
                        <SupportToneBadge label={row.priorityName} tone={row.priorityTone} />
                      ) : (
                        <span className="text-xs text-fg-muted">—</span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top text-xs whitespace-nowrap">
                      {row.assignedOwnerName ? (
                        <span className="font-medium text-fg">{row.assignedOwnerName}</span>
                      ) : row.assignedTenantStaffName ? (
                        <span className="font-medium text-fg">{row.assignedTenantStaffName} (Staff)</span>
                      ) : (
                        <span className="text-fg-muted">Unassigned</span>
                      )}
                    </td>

                    <td className="px-3.5 py-3 align-top whitespace-nowrap">
                      <SupportStatusBadge status={row.status} />
                    </td>

                    <td className="px-3.5 py-3 align-top text-[11px] text-fg-muted whitespace-nowrap">
                      <p>Created: {new Date(row.createdAt).toLocaleDateString()}</p>
                      <p>
                        Last msg:{" "}
                        {row.lastMessageAt
                          ? new Date(row.lastMessageAt).toLocaleString([], {
                              month: "short",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "—"}
                      </p>
                    </td>

                    <td className="px-3.5 py-3 align-top text-right whitespace-nowrap">
                      <Button asChild variant="outline" size="sm">
                        <Link href={`${detailBasePath}/${row.id}`}>Open Chat</Link>
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 ? (
          <nav aria-label="Ticket list pagination" className="flex items-center justify-between border-t border-border pt-3">
            <span className="text-xs text-fg-muted">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              {page > 1 ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={buildPageHref(basePath, currentFilters, page - 1)}>Previous</Link>
                </Button>
              ) : (
                <Button type="button" variant="outline" size="sm" disabled>
                  Previous
                </Button>
              )}
              {page < totalPages ? (
                <Button asChild variant="outline" size="sm">
                  <Link href={buildPageHref(basePath, currentFilters, page + 1)}>Next</Link>
                </Button>
              ) : (
                <Button type="button" variant="outline" size="sm" disabled>
                  Next
                </Button>
              )}
            </div>
          </nav>
        ) : null}
      </CardContent>
    </Card>
  );
}
