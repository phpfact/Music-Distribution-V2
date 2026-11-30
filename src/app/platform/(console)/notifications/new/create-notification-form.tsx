"use client";

import { Send, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import {
  ConfirmDialog,
  Field,
  FormSection,
  Notice,
  SectionedLayout,
  Spinner,
  ToneBadge,
  type SecondaryMenuItem,
} from "@/components/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { ChannelAvailability } from "@/lib/notifications/drivers/contract";
import type {
  IndividualUserOptionItem,
  PickerPage,
  PlatformOwnerOptionItem,
  TenantOptionItem,
} from "@/lib/notifications/recipients";
import {
  ANNOUNCEMENT_STYLE_LABELS,
  ANNOUNCEMENT_STYLES,
  NOTIFICATION_TYPE_LABELS,
  NOTIFICATION_TYPES,
  validateNotificationDescription,
  validateNotificationSubject,
  type AnnouncementStyleValue,
  type ChannelKey,
  type NotificationTypeValue,
} from "@/lib/notifications/types";
import { cn } from "@/lib/utils";
import {
  createNotificationAction,
  searchIndividualUsersPickerAction,
  searchPlatformOwnersPickerAction,
  searchTenantsPickerAction,
} from "../actions";

const MENU_ITEMS: readonly SecondaryMenuItem[] = [
  { id: "details", label: "Notification Details", icon: "mail" },
  { id: "recipients", label: "Recipients & Tenants", icon: "user" },
  { id: "channels", label: "Channel Selection", icon: "send" },
  { id: "announcement", label: "Announcement Options", icon: "bell-ring" },
  { id: "dispatch", label: "Review & Send", icon: "circle-check" },
];

type SelectedIndividualChip = IndividualUserOptionItem;

/**
 * Description: Multi-section Create Notification workspace supporting All/Individual/Multiple Tenants, Platform Owners, Individual Users, and Channel-Independent Dispatch.
 * Input: Server-loaded channel availabilities and initial first page of active tenants and owners.
 * Output: Validated form with Confirmation dialog redirecting to Notification Details on dispatch.
 * Use case: /platform/notifications/new.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function CreateNotificationForm({
  channels,
  initialTenants,
  initialOwners,
}: {
  channels: ChannelAvailability[];
  initialTenants: PickerPage<TenantOptionItem>;
  initialOwners: PickerPage<PlatformOwnerOptionItem>;
}) {
  const router = useRouter();
  const baseId = useId();

  // Notification information
  const [subject, setSubject]                   = useState("");
  const [description, setDescription]           = useState("");
  const [notificationType, setNotificationType] = useState<NotificationTypeValue>("general");

  // Target selection
  const [allTenants, setAllTenants]           = useState(false);
  const [selectedTenants, setSelectedTenants] = useState<TenantOptionItem[]>([]);
  const [tenantQuery, setTenantQuery]         = useState("");
  const [tenantPage, setTenantPage]           = useState<PickerPage<TenantOptionItem>>(initialTenants);
  const [loadingTenants, setLoadingTenants]   = useState(false);

  const [selectedOwners, setSelectedOwners]   = useState<PlatformOwnerOptionItem[]>([]);
  const [ownerQuery, setOwnerQuery]           = useState("");
  const [ownerPage, setOwnerPage]             = useState<PickerPage<PlatformOwnerOptionItem>>(initialOwners);
  const [loadingOwners, setLoadingOwners]     = useState(false);

  const [userScope, setUserScope]               = useState<"platform_owner" | "tenant_staff" | "customer_user">("tenant_staff");
  const [userTenantId, setUserTenantId]         = useState<string>(initialTenants.rows[0]?.id ?? "");
  const [userSearch, setUserSearch]             = useState("");
  const [userPage, setUserPage]                 = useState<PickerPage<IndividualUserOptionItem>>({
    rows: [],
    total: 0,
    page: 1,
    pageCount: 1,
  });
  const [loadingUsers, setLoadingUsers]         = useState(false);
  const [selectedUsers, setSelectedUsers]       = useState<SelectedIndividualChip[]>([]);

  // Channels
  const [selectedChannels, setSelectedChannels] = useState<ChannelKey[]>(() =>
    channels.filter((c) => c.available && !c.comingSoon).map((c) => c.key),
  );

  // Announcement Bar schedule & appearance
  const [annStyle, setAnnStyle]               = useState<AnnouncementStyleValue>("info");
  const [annPriority, setAnnPriority]         = useState("100");
  const [annStartAt, setAnnStartAt]           = useState("");
  const [annEndAt, setAnnEndAt]               = useState("");
  const [annDismissible, setAnnDismissible]   = useState(true);

  // Submission & validation state
  const [fieldErrors, setFieldErrors]         = useState<Record<string, string>>({});
  const [formError, setFormError]             = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen]         = useState(false);
  const [submitting, setSubmitting]           = useState(false);

  const announcementSelected = selectedChannels.includes("announcement_bar");

  async function loadTenantPicker(q: string, pg: number) {
    setLoadingTenants(true);
    try {
      const res = await searchTenantsPickerAction(q, pg);
      if (res.ok) setTenantPage(res.data);
    } finally {
      setLoadingTenants(false);
    }
  }

  async function loadOwnerPicker(q: string, pg: number) {
    setLoadingOwners(true);
    try {
      const res = await searchPlatformOwnersPickerAction(q, pg);
      if (res.ok) setOwnerPage(res.data);
    } finally {
      setLoadingOwners(false);
    }
  }

  async function loadUserPicker(
    scope: "platform_owner" | "tenant_staff" | "customer_user",
    tId: string,
    q: string,
    pg: number,
  ) {
    if (scope !== "platform_owner" && !tId) {
      setUserPage({ rows: [], total: 0, page: 1, pageCount: 1 });
      return;
    }
    setLoadingUsers(true);
    try {
      const res = await searchIndividualUsersPickerAction({
        scope,
        tenantId: scope === "platform_owner" ? null : tId,
        search: q,
        page: pg,
      });
      if (res.ok) setUserPage(res.data);
    } finally {
      setLoadingUsers(false);
    }
  }

  useEffect(() => {
    if (userScope !== "platform_owner" && !userTenantId) return;
    let cancelled = false;
    searchIndividualUsersPickerAction({
      scope: userScope,
      tenantId: userScope === "platform_owner" ? null : userTenantId,
      search: "",
      page: 1,
    })
      .then((res) => {
        if (!cancelled && res.ok) setUserPage(res.data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [userScope, userTenantId]);

  function toggleTenantSelection(item: TenantOptionItem, checked: boolean) {
    setSelectedTenants((prev) =>
      checked ? [...prev.filter((t) => t.id !== item.id), item] : prev.filter((t) => t.id !== item.id),
    );
  }

  function toggleOwnerSelection(item: PlatformOwnerOptionItem, checked: boolean) {
    setSelectedOwners((prev) =>
      checked ? [...prev.filter((o) => o.id !== item.id), item] : prev.filter((o) => o.id !== item.id),
    );
  }

  function toggleUserSelection(item: IndividualUserOptionItem, checked: boolean) {
    const key = `${item.scope}:${item.tenantId ?? "platform"}:${item.userId}`;
    setSelectedUsers((prev) =>
      checked
        ? [...prev.filter((u) => `${u.scope}:${u.tenantId ?? "platform"}:${u.userId}` !== key), item]
        : prev.filter((u) => `${u.scope}:${u.tenantId ?? "platform"}:${u.userId}` !== key),
    );
  }

  function toggleChannel(key: ChannelKey, checked: boolean) {
    setSelectedChannels((prev) =>
      checked ? [...new Set([...prev, key])] : prev.filter((item) => item !== key),
    );
  }

  function validateBeforeConfirm(): boolean {
    const nextErrors: Record<string, string> = {};
    const subjCheck = validateNotificationSubject(subject);
    if (!subjCheck.ok) nextErrors.subject = subjCheck.error;

    const descCheck = validateNotificationDescription(description);
    if (!descCheck.ok) nextErrors.description = descCheck.error;

    if (!allTenants && selectedTenants.length === 0 && selectedOwners.length === 0 && selectedUsers.length === 0) {
      nextErrors.recipients = "Select All Eligible Tenants, at least one tenant, Platform Owner, or individual user.";
    }

    if (selectedChannels.length === 0) {
      nextErrors.channels = "Select at least one active notification channel.";
    }

    if (announcementSelected && annStartAt && annEndAt) {
      if (new Date(annStartAt).getTime() >= new Date(annEndAt).getTime()) {
        nextErrors.announcementEndAt = "Announcement end date must be after the start date.";
      }
    }

    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      setFormError("Please resolve the highlighted validation issues before dispatching.");
      return false;
    }

    setFormError(null);
    return true;
  }

  async function handleConfirmDispatch() {
    if (submitting) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await createNotificationAction({
        subject,
        description,
        notificationType,
        allTenants,
        selectedTenantIds: allTenants ? [] : selectedTenants.map((t) => t.id),
        selectedOwnerIds: selectedOwners.map((o) => o.id),
        selectedUsers: selectedUsers.map((u) => ({
          scope: u.scope,
          tenantId: u.tenantId,
          userId: u.userId,
        })),
        selectedChannels,
        announcementStyle: annStyle,
        announcementPriority: Number(annPriority) || 100,
        announcementStartAt: annStartAt ? new Date(annStartAt).toISOString() : null,
        announcementEndAt: annEndAt ? new Date(annEndAt).toISOString() : null,
        announcementDismissible: annDismissible,
      });

      if (!res.ok) {
        setConfirmOpen(false);
        setFieldErrors(res.fieldErrors ?? {});
        setFormError(res.error);
        return;
      }

      setConfirmOpen(false);
      router.push(`/platform/notifications/${res.notificationId}`);
    } catch {
      setConfirmOpen(false);
      setFormError("Could not dispatch notification. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <SectionedLayout items={MENU_ITEMS} variant="sidebar" label="Compose Steps">
        <div className="space-y-6">
          {formError ? (
            <Notice variant="error" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          ) : null}

          <FormSection
            id="details"
            icon="mail"
            title="Notification Information"
            description="Define the message subject, detailed body, and semantic category."
          >
            <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <Field htmlFor={`${baseId}-subject`} label="Subject" error={fieldErrors.subject} required>
                    <Input
                      id={`${baseId}-subject`}
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Scheduled platform maintenance window this Sunday"
                    />
                  </Field>
                </div>

                <Field
                  htmlFor={`${baseId}-type`}
                  label="Notification Type"
                  error={fieldErrors.notificationType}
                  required
                >
                  <NativeSelect
                    id={`${baseId}-type`}
                    value={notificationType}
                    onChange={(e) => setNotificationType(e.target.value as NotificationTypeValue)}
                  >
                    {NOTIFICATION_TYPES.map((tp) => (
                      <option key={tp} value={tp}>
                        {NOTIFICATION_TYPE_LABELS[tp]}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>

              <Field
                htmlFor={`${baseId}-description`}
                label="Description"
                error={fieldErrors.description}
                required
                hint="Rendered safely into formatted HTML emails with automatic plain-text fallback, push body, software inbox, and announcement strips."
              >
                <Textarea
                  id={`${baseId}-description`}
                  rows={5}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Write the full notification message..."
                />
              </Field>
            </div>
          </FormSection>

          <FormSection
            id="recipients"
            icon="user"
            title="Recipient & Tenant Selection"
            description="Target all active tenants, specific tenants, Platform Owners, and/or eligible individual users. Backend eligibility rules enforce strict tenant isolation."
          >
            <div className="space-y-5">
              {fieldErrors.recipients ? <Notice variant="error">{fieldErrors.recipients}</Notice> : null}

              <Notice variant="info">
                <span className="text-xs">
                  <strong>Eligibility rules:</strong> Selecting tenants delivers <strong>Email</strong>,{" "}
                  <strong>Push Notification</strong>, and <strong>Software Notification</strong> to each tenant&apos;s Primary Admin only, while{" "}
                  <strong>Announcement Bar</strong> appears strictly to Staff inside selected tenants (never Customers or other tenants). Use Individual Users below to include specific Sub-Tenants or Customers explicitly.
                </span>
              </Notice>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-4">
                <div>
                  <Label htmlFor={`${baseId}-all-tenants`} className="text-sm font-medium">
                    All Eligible Active Tenants
                  </Label>
                  <p className="text-xs text-fg-muted">
                    Targets every active provisioned tenant ({initialTenants.total} active).
                  </p>
                </div>
                <Switch
                  id={`${baseId}-all-tenants`}
                  checked={allTenants}
                  onCheckedChange={setAllTenants}
                />
              </div>

              {!allTenants ? (
                <div className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-medium text-fg">
                      Select Tenants ({selectedTenants.length} selected)
                    </h4>
                    <div className="flex items-center gap-2">
                      <Input
                        value={tenantQuery}
                        onChange={(e) => setTenantQuery(e.target.value)}
                        placeholder="Search tenants..."
                        className="h-8 w-48"
                        aria-label="Search eligible tenants"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => loadTenantPicker(tenantQuery, 1)}
                      >
                        Search
                      </Button>
                    </div>
                  </div>

                  {selectedTenants.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedTenants.map((t) => (
                        <Badge key={t.id} variant="secondary" className="gap-1">
                          {t.name}
                          <button
                            type="button"
                            aria-label={`Remove ${t.name}`}
                            onClick={() => toggleTenantSelection(t, false)}
                            className="ml-0.5 rounded hover:text-destructive"
                          >
                            <X aria-hidden="true" className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
                    {loadingTenants ? (
                      <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
                        <Spinner className="size-3.5" /> Searching tenants…
                      </div>
                    ) : tenantPage.rows.length === 0 ? (
                      <p className="p-3 text-xs text-fg-muted">No matching active tenants found.</p>
                    ) : (
                      tenantPage.rows.map((t) => {
                        const checked = selectedTenants.some((s) => s.id === t.id);
                        return (
                          <label
                            key={t.id}
                            className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/30"
                          >
                            <div className="flex items-center gap-2.5">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(c) => toggleTenantSelection(t, Boolean(c))}
                              />
                              <span className="font-medium text-fg">{t.name}</span>
                              <span className="text-fg-subtle">({t.slug})</span>
                            </div>
                            <span className="text-fg-muted">{t.contactEmail}</span>
                          </label>
                        );
                      })
                    )}
                  </div>

                  <div className="flex items-center justify-between text-xs text-fg-muted">
                    <span>
                      Page {tenantPage.page} of {tenantPage.pageCount}
                    </span>
                    <div className="flex gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={tenantPage.page <= 1 || loadingTenants}
                        onClick={() => loadTenantPicker(tenantQuery, tenantPage.page - 1)}
                      >
                        Prev
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={tenantPage.page >= tenantPage.pageCount || loadingTenants}
                        onClick={() => loadTenantPicker(tenantQuery, tenantPage.page + 1)}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="space-y-3 rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-medium text-fg">
                    Select Platform Owners ({selectedOwners.length} selected)
                  </h4>
                  <div className="flex items-center gap-2">
                    <Input
                      value={ownerQuery}
                      onChange={(e) => setOwnerQuery(e.target.value)}
                      placeholder="Search owners..."
                      className="h-8 w-48"
                      aria-label="Search platform owners"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => loadOwnerPicker(ownerQuery, 1)}
                    >
                      Search
                    </Button>
                  </div>
                </div>

                <div className="max-h-44 divide-y divide-border overflow-y-auto rounded-md border border-border">
                  {loadingOwners ? (
                    <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
                      <Spinner className="size-3.5" /> Loading owners…
                    </div>
                  ) : ownerPage.rows.length === 0 ? (
                    <p className="p-3 text-xs text-fg-muted">No active Platform Owners matched.</p>
                  ) : (
                    ownerPage.rows.map((owner) => {
                      const checked = selectedOwners.some((o) => o.id === owner.id);
                      return (
                        <label
                          key={owner.id}
                          className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/30"
                        >
                          <div className="flex items-center gap-2.5">
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(c) => toggleOwnerSelection(owner, Boolean(c))}
                            />
                            <span className="font-medium text-fg">{owner.fullName}</span>
                            <Badge variant="secondary" className="text-[10px]">
                              {owner.roleName}
                            </Badge>
                          </div>
                          <span className="text-fg-muted">{owner.email || owner.username}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-medium text-fg">
                    Individual Users ({selectedUsers.length} selected)
                  </h4>
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect
                      size="sm"
                      value={userScope}
                      onChange={(e) =>
                        setUserScope(e.target.value as "platform_owner" | "tenant_staff" | "customer_user")
                      }
                      aria-label="Individual user scope"
                    >
                      <option value="tenant_staff">Tenant Staff</option>
                      <option value="customer_user">Customers / Sub-Customers</option>
                      <option value="platform_owner">Platform Owners</option>
                    </NativeSelect>

                    {userScope !== "platform_owner" ? (
                      <NativeSelect
                        size="sm"
                        value={userTenantId}
                        onChange={(e) => setUserTenantId(e.target.value)}
                        aria-label="Filter users by tenant"
                      >
                        {initialTenants.rows.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </NativeSelect>
                    ) : null}

                    <Input
                      value={userSearch}
                      onChange={(e) => setUserSearch(e.target.value)}
                      placeholder="Search user..."
                      className="h-8 w-40"
                      aria-label="Search individual users"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => loadUserPicker(userScope, userTenantId, userSearch, 1)}
                    >
                      Find
                    </Button>
                  </div>
                </div>

                {selectedUsers.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedUsers.map((u) => {
                      const k = `${u.scope}:${u.tenantId ?? "platform"}:${u.userId}`;
                      return (
                        <Badge key={k} variant="outline" className="gap-1">
                          {u.displayName} {u.tenantName ? `(${u.tenantName})` : ""}
                          <button
                            type="button"
                            aria-label={`Remove ${u.displayName}`}
                            onClick={() => toggleUserSelection(u, false)}
                            className="ml-0.5 rounded hover:text-destructive"
                          >
                            <X aria-hidden="true" className="size-3" />
                          </button>
                        </Badge>
                      );
                    })}
                  </div>
                ) : null}

                <div className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border">
                  {loadingUsers ? (
                    <div className="flex items-center gap-2 p-3 text-xs text-fg-muted">
                      <Spinner className="size-3.5" /> Searching users…
                    </div>
                  ) : userPage.rows.length === 0 ? (
                    <p className="p-3 text-xs text-fg-muted">
                      No eligible users matched in this scope.
                    </p>
                  ) : (
                    userPage.rows.map((u) => {
                      const k       = `${u.scope}:${u.tenantId ?? "platform"}:${u.userId}`;
                      const checked = selectedUsers.some(
                        (item) => `${item.scope}:${item.tenantId ?? "platform"}:${item.userId}` === k,
                      );
                      return (
                        <label
                          key={k}
                          className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-muted/30"
                        >
                          <div className="flex items-center gap-2.5">
                            <Checkbox
                              checked={checked}
                              onCheckedChange={(c) => toggleUserSelection(u, Boolean(c))}
                            />
                            <span className="font-medium text-fg">{u.displayName}</span>
                            {u.roleName ? (
                              <Badge variant="secondary" className="text-[10px]">
                                {u.roleName}
                              </Badge>
                            ) : null}
                          </div>
                          <span className="text-fg-muted">
                            {u.email || "No email"} {u.customerName ? `· ${u.customerName}` : ""}
                          </span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </FormSection>

          <FormSection
            id="channels"
            icon="send"
            title="Channel Selection"
            description="Choose which independent notification channels to execute. SMS is marked Coming Soon and cannot be selected."
          >
            <div className="space-y-3">
              {fieldErrors.channels ? <Notice variant="error">{fieldErrors.channels}</Notice> : null}

              <div className="grid gap-3 sm:grid-cols-2">
                {channels.map((ch) => {
                  const disabled = ch.comingSoon || !ch.enabled;
                  const checked  = selectedChannels.includes(ch.key);
                  return (
                    <label
                      key={ch.key}
                      className={cn(
                        "flex items-start gap-3 rounded-lg border border-border p-3.5 transition-colors",
                        disabled ? "cursor-not-allowed bg-muted/30 opacity-75" : "cursor-pointer hover:bg-muted/20",
                        checked && !disabled && "border-primary bg-accent-soft/40",
                      )}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(c) => toggleChannel(ch.key, Boolean(c))}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium text-fg">{ch.displayName}</span>
                          {ch.comingSoon ? (
                            <Badge variant="outline">Coming Soon</Badge>
                          ) : !ch.enabled ? (
                            <ToneBadge tone="neutral">Disabled</ToneBadge>
                          ) : !ch.configured ? (
                            <ToneBadge tone="warning">Unconfigured</ToneBadge>
                          ) : (
                            <ToneBadge tone="success">Active</ToneBadge>
                          )}
                        </div>
                        {ch.reason ? <p className="text-xs text-fg-muted">{ch.reason}</p> : null}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </FormSection>

          <FormSection
            id="announcement"
            icon="bell-ring"
            title="Announcement Bar Options"
            description="Applies when Announcement Bar is selected. Only shown on targeted Tenants' Staff Dashboards."
          >
            <div className="space-y-4">
              {!announcementSelected ? (
                <p className="text-xs text-fg-muted">
                  Select <strong>Announcement Bar</strong> above to configure display style, schedule, priority, and dismissibility.
                </p>
              ) : (
                <>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    <Field htmlFor={`${baseId}-ann-style`} label="Display Style">
                      <NativeSelect
                        id={`${baseId}-ann-style`}
                        value={annStyle}
                        onChange={(e) => setAnnStyle(e.target.value as AnnouncementStyleValue)}
                      >
                        {ANNOUNCEMENT_STYLES.map((st) => (
                          <option key={st} value={st}>
                            {ANNOUNCEMENT_STYLE_LABELS[st]}
                          </option>
                        ))}
                      </NativeSelect>
                    </Field>

                    <Field
                      htmlFor={`${baseId}-ann-priority`}
                      label="Priority"
                      error={fieldErrors.announcementPriority}
                    >
                      <Input
                        id={`${baseId}-ann-priority`}
                        type="number"
                        min={1}
                        max={1000}
                        value={annPriority}
                        onChange={(e) => setAnnPriority(e.target.value)}
                      />
                    </Field>

                    <Field
                      htmlFor={`${baseId}-ann-start`}
                      label="Start Date & Time"
                      error={fieldErrors.announcementStartAt}
                    >
                      <Input
                        id={`${baseId}-ann-start`}
                        type="datetime-local"
                        value={annStartAt}
                        onChange={(e) => setAnnStartAt(e.target.value)}
                      />
                    </Field>

                    <Field
                      htmlFor={`${baseId}-ann-end`}
                      label="End Date & Time"
                      error={fieldErrors.announcementEndAt}
                    >
                      <Input
                        id={`${baseId}-ann-end`}
                        type="datetime-local"
                        value={annEndAt}
                        onChange={(e) => setAnnEndAt(e.target.value)}
                      />
                    </Field>
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
                    <div>
                      <Label htmlFor={`${baseId}-ann-dismiss`} className="text-sm font-medium">
                        Allow Staff Dismissal
                      </Label>
                      <p className="text-xs text-fg-muted">
                        When enabled, staff members can dismiss the announcement banner for their own account.
                      </p>
                    </div>
                    <Switch
                      id={`${baseId}-ann-dismiss`}
                      checked={annDismissible}
                      onCheckedChange={setAnnDismissible}
                    />
                  </div>
                </>
              )}
            </div>
          </FormSection>

          <FormSection
            id="dispatch"
            icon="circle-check"
            title="Review & Send Notification"
            description="Verify summary targets and channels before enqueuing delivery."
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 text-xs text-fg-muted">
                <p>
                  <strong className="text-fg">Channels:</strong>{" "}
                  {selectedChannels.length > 0 ? selectedChannels.join(", ") : "None"}
                </p>
                <p>
                  <strong className="text-fg">Targets:</strong>{" "}
                  {allTenants ? "All active tenants" : `${selectedTenants.length} tenant(s)`},{" "}
                  {selectedOwners.length} platform owner(s), {selectedUsers.length} individual user(s).
                </p>
              </div>

              <div className="flex items-center gap-2">
                <Button asChild variant="outline">
                  <Link href="/platform/notifications">Cancel</Link>
                </Button>
                <Button
                  type="button"
                  onClick={() => {
                    if (validateBeforeConfirm()) setConfirmOpen(true);
                  }}
                >
                  <Send aria-hidden="true" className="mr-1.5 size-4" />
                  Create & Dispatch
                </Button>
              </div>
            </div>
          </FormSection>
        </div>
      </SectionedLayout>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => !submitting && setConfirmOpen(false)}
        title="Dispatch Notification?"
        description="Selected channels will run independently in the background queue without blocking one another."
        confirmLabel="Confirm & Send"
        pending={submitting}
        onConfirm={handleConfirmDispatch}
      >
        <div className="space-y-1 rounded-md border border-border bg-muted/30 p-3 text-xs">
          <p className="font-semibold text-fg">{subject}</p>
          <p className="text-fg-muted">
            Type: {NOTIFICATION_TYPE_LABELS[notificationType]} · Channels: {selectedChannels.length}
          </p>
        </div>
      </ConfirmDialog>
    </>
  );
}
