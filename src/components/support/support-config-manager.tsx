"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, Lock, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type {
  SupportCategoryAdminView,
  SupportFieldAdminView,
  SupportOptionAdminView,
} from "@/lib/support/config-service";
import {
  ALLOWED_FILE_EXTENSION_CATALOG,
  ALLOWED_IMAGE_MIME_CATALOG,
  OPTION_COLOR_TONES,
  SUPPORT_FIELD_TYPES,
  SUPPORT_FIELD_TYPE_LABELS,
  type OptionColorTone,
  type SupportConfigScopeValue,
  type SupportFieldTypeValue,
  type SupportSettingsDTO,
} from "@/lib/support/rules";
import { ConfirmDialog } from "@/app/platform/(console)/_components/confirm-dialog";
import { EmptyState } from "@/app/platform/(console)/_components/empty-state";
import { Field } from "@/app/platform/(console)/_components/field";
import { Notice } from "@/app/platform/(console)/_components/notice";
import { SectionedLayout, type SecondaryMenuItem } from "@/app/platform/(console)/_components/secondary-menu";
import { Spinner } from "@/app/platform/(console)/_components/spinner";
import { SupportToneBadge } from "./support-badges";

export type ConfigMutationResult = { ok: true } | { ok: false; error: string };

export type SupportConfigActionHandlers = {
  createCategory: (input: { name: string; description: string; isActive: boolean }) => Promise<ConfigMutationResult>;
  updateCategory: (id: string, input: { name: string; description: string; isActive: boolean }) => Promise<ConfigMutationResult>;
  toggleCategory: (id: string, isActive: boolean) => Promise<ConfigMutationResult>;
  deleteCategory: (id: string) => Promise<ConfigMutationResult>;
  reorderCategories: (orderedIds: string[]) => Promise<ConfigMutationResult>;
  createField: (input: {
    label: string;
    fieldType: SupportFieldTypeValue;
    isRequired: boolean;
    helpText: string;
    isActive: boolean;
  }) => Promise<ConfigMutationResult>;
  updateField: (
    id: string,
    input: { label: string; isRequired: boolean; helpText: string; isActive: boolean },
  ) => Promise<ConfigMutationResult>;
  toggleField: (id: string, isActive: boolean) => Promise<ConfigMutationResult>;
  deleteField: (id: string) => Promise<ConfigMutationResult>;
  reorderFields: (orderedIds: string[]) => Promise<ConfigMutationResult>;
  createOption: (
    fieldId: string,
    input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
  ) => Promise<ConfigMutationResult>;
  updateOption: (
    optionId: string,
    input: { label: string; colorTone: OptionColorTone; isDefault: boolean; isActive: boolean },
  ) => Promise<ConfigMutationResult>;
  toggleOption: (optionId: string, isActive: boolean) => Promise<ConfigMutationResult>;
  deleteOption: (optionId: string) => Promise<ConfigMutationResult>;
  reorderOptions: (fieldId: string, orderedIds: string[]) => Promise<ConfigMutationResult>;
  updateSettings: (input: {
    maxAttachmentSizeBytes: number;
    maxAttachmentsPerMessage: number;
    allowedImageMimeTypes: string[];
    allowedFileExtensions: string[];
  }) => Promise<ConfigMutationResult>;
};

const SECTIONS: readonly SecondaryMenuItem[] = [
  { id: "categories", label: "Categories", icon: "layout-grid" },
  { id: "fields", label: "Form Fields & Options", icon: "settings" },
  { id: "attachments", label: "Attachment Policy", icon: "upload" },
];

function swapOrder(ids: string[], index: number, direction: -1 | 1): string[] | null {
  const target = index + direction;
  if (target < 0 || target >= ids.length) return null;
  const copy = [...ids];
  const a    = copy[index]!;
  copy[index] = copy[target]!;
  copy[target] = a;
  return copy;
}

/**
 * Description: Enterprise Support Configuration interface for Categories, Dynamic Fields, Dropdown Options, and Attachment Settings.
 * Input: Scope (`platform` vs `tenant`), current categories/fields/settings snapshot, and typed Server Action handlers.
 * Output: Accessible SectionedLayout management UI with CRUD modals, ordering, active switches, search, usage counters, and safe delete protection.
 * Use case: Shared by `/platform/support/settings` (Scenario 1) and `/tenant/support/settings` (Scenario 2 exclusive config).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function SupportConfigManager({
  scope,
  categories,
  fields,
  settings,
  actions,
}: {
  scope: SupportConfigScopeValue;
  categories: SupportCategoryAdminView[];
  fields: SupportFieldAdminView[];
  settings: SupportSettingsDTO;
  actions: SupportConfigActionHandlers;
}) {
  const router = useRouter();
  const baseId = useId();

  const [banner, setBanner]           = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const [busyKey, setBusyKey]         = useState<string | null>(null);
  const [categoryQuery, setCategoryQuery] = useState("");

  // Category modal state
  const [catDialogOpen, setCatDialogOpen]     = useState(false);
  const [editingCat, setEditingCat]           = useState<SupportCategoryAdminView | null>(null);
  const [catName, setCatName]                 = useState("");
  const [catDesc, setCatDesc]                 = useState("");
  const [catActive, setCatActive]             = useState(true);
  const [catModalError, setCatModalError]     = useState<string | null>(null);

  // Field modal state
  const [fieldDialogOpen, setFieldDialogOpen] = useState(false);
  const [editingField, setEditingField]       = useState<SupportFieldAdminView | null>(null);
  const [fieldLabel, setFieldLabel]           = useState("");
  const [fieldType, setFieldType]             = useState<SupportFieldTypeValue>("dropdown");
  const [fieldRequired, setFieldRequired]     = useState(false);
  const [fieldHelpText, setFieldHelpText]     = useState("");
  const [fieldActive, setFieldActive]         = useState(true);
  const [fieldModalError, setFieldModalError] = useState<string | null>(null);

  // Option modal state
  const [optDialogOpen, setOptDialogOpen]     = useState(false);
  const [optFieldTarget, setOptFieldTarget]   = useState<SupportFieldAdminView | null>(null);
  const [editingOption, setEditingOption]     = useState<SupportOptionAdminView | null>(null);
  const [optLabel, setOptLabel]               = useState("");
  const [optTone, setOptTone]                 = useState<OptionColorTone>("neutral");
  const [optDefault, setOptDefault]           = useState(false);
  const [optActive, setOptActive]             = useState(true);
  const [optModalError, setOptModalError]     = useState<string | null>(null);

  // Delete confirm modal
  const [deleteTarget, setDeleteTarget]       = useState<
    | { kind: "category"; id: string; label: string }
    | { kind: "field"; id: string; label: string }
    | { kind: "option"; id: string; label: string }
    | null
  >(null);
  const [deleteError, setDeleteError]         = useState<string | null>(null);

  // Attachment settings local form
  const [maxSizeMb, setMaxSizeMb] = useState(() =>
    String(Math.round((settings.maxAttachmentSizeBytes / (1024 * 1024)) * 10) / 10),
  );
  const [maxPerMsg, setMaxPerMsg]   = useState(() => String(settings.maxAttachmentsPerMessage));
  const [allowedMimes, setAllowedMimes] = useState<string[]>(settings.allowedImageMimeTypes);
  const [allowedExts, setAllowedExts]   = useState<string[]>(settings.allowedFileExtensions);

  const filteredCategories = useMemo(() => {
    const q = categoryQuery.trim().toLowerCase();
    if (!q) return categories;
    return categories.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.description && c.description.toLowerCase().includes(q)) ||
        c.slug.toLowerCase().includes(q),
    );
  }, [categories, categoryQuery]);

  async function runMutation(key: string, fn: () => Promise<ConfigMutationResult>, successMsg: string) {
    setBanner(null);
    setBusyKey(key);
    try {
      const res = await fn();
      if (!res.ok) {
        setBanner({ variant: "error", text: res.error });
        return false;
      }
      setBanner({ variant: "success", text: successMsg });
      router.refresh();
      return true;
    } catch {
      setBanner({ variant: "error", text: "Unexpected error updating configuration." });
      return false;
    } finally {
      setBusyKey(null);
    }
  }

  function openNewCategory() {
    setEditingCat(null);
    setCatName("");
    setCatDesc("");
    setCatActive(true);
    setCatModalError(null);
    setCatDialogOpen(true);
  }

  function openEditCategory(cat: SupportCategoryAdminView) {
    setEditingCat(cat);
    setCatName(cat.name);
    setCatDesc(cat.description ?? "");
    setCatActive(cat.isActive);
    setCatModalError(null);
    setCatDialogOpen(true);
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    setCatModalError(null);
    setBusyKey("save-category");
    try {
      const res = editingCat
        ? await actions.updateCategory(editingCat.id, { name: catName, description: catDesc, isActive: catActive })
        : await actions.createCategory({ name: catName, description: catDesc, isActive: catActive });
      if (!res.ok) {
        setCatModalError(res.error);
        return;
      }
      setCatDialogOpen(false);
      setBanner({
        variant: "success",
        text: editingCat ? "Support category updated." : "Support category added.",
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  function openNewField() {
    setEditingField(null);
    setFieldLabel("");
    setFieldType("dropdown");
    setFieldRequired(false);
    setFieldHelpText("");
    setFieldActive(true);
    setFieldModalError(null);
    setFieldDialogOpen(true);
  }

  function openEditField(f: SupportFieldAdminView) {
    setEditingField(f);
    setFieldLabel(f.label);
    setFieldType(f.fieldType);
    setFieldRequired(f.isRequired);
    setFieldHelpText(f.helpText ?? "");
    setFieldActive(f.isActive);
    setFieldModalError(null);
    setFieldDialogOpen(true);
  }

  async function handleSaveField(e: FormEvent) {
    e.preventDefault();
    setFieldModalError(null);
    setBusyKey("save-field");
    try {
      const res = editingField
        ? await actions.updateField(editingField.id, {
            label: fieldLabel,
            isRequired: fieldRequired,
            helpText: fieldHelpText,
            isActive: fieldActive,
          })
        : await actions.createField({
            label: fieldLabel,
            fieldType,
            isRequired: fieldRequired,
            helpText: fieldHelpText,
            isActive: fieldActive,
          });
      if (!res.ok) {
        setFieldModalError(res.error);
        return;
      }
      setFieldDialogOpen(false);
      setBanner({
        variant: "success",
        text: editingField ? "Support form field updated." : "Custom support form field created.",
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  function openNewOption(field: SupportFieldAdminView) {
    setOptFieldTarget(field);
    setEditingOption(null);
    setOptLabel("");
    setOptTone("neutral");
    setOptDefault(false);
    setOptActive(true);
    setOptModalError(null);
    setOptDialogOpen(true);
  }

  function openEditOption(field: SupportFieldAdminView, option: SupportOptionAdminView) {
    setOptFieldTarget(field);
    setEditingOption(option);
    setOptLabel(option.label);
    const tone: OptionColorTone =
      option.colorTone === "info" ||
      option.colorTone === "success" ||
      option.colorTone === "warning" ||
      option.colorTone === "danger"
        ? option.colorTone
        : "neutral";
    setOptTone(tone);
    setOptDefault(option.isDefault);
    setOptActive(option.isActive);
    setOptModalError(null);
    setOptDialogOpen(true);
  }

  async function handleSaveOption(e: FormEvent) {
    e.preventDefault();
    if (!optFieldTarget) return;
    setOptModalError(null);
    setBusyKey("save-option");
    try {
      const res = editingOption
        ? await actions.updateOption(editingOption.id, {
            label: optLabel,
            colorTone: optTone,
            isDefault: optDefault,
            isActive: optActive,
          })
        : await actions.createOption(optFieldTarget.id, {
            label: optLabel,
            colorTone: optTone,
            isDefault: optDefault,
            isActive: optActive,
          });
      if (!res.ok) {
        setOptModalError(res.error);
        return;
      }
      setOptDialogOpen(false);
      setBanner({
        variant: "success",
        text: editingOption ? "Dropdown option updated." : "Dropdown option added.",
      });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleteError(null);
    setBusyKey("confirm-delete");
    try {
      const res =
        deleteTarget.kind === "category"
          ? await actions.deleteCategory(deleteTarget.id)
          : deleteTarget.kind === "field"
            ? await actions.deleteField(deleteTarget.id)
            : await actions.deleteOption(deleteTarget.id);
      if (!res.ok) {
        setDeleteError(res.error);
        return;
      }
      setDeleteTarget(null);
      setBanner({ variant: "success", text: `Deleted "${deleteTarget.label}".` });
      router.refresh();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    const sizeNum  = Number(maxSizeMb);
    const countNum = Number(maxPerMsg);
    if (!Number.isFinite(sizeNum) || sizeNum < 0.1 || sizeNum > 50) {
      setBanner({ variant: "error", text: "Max attachment size must be between 0.1 MB and 50 MB." });
      return;
    }
    if (!Number.isInteger(countNum) || countNum < 1 || countNum > 10) {
      setBanner({ variant: "error", text: "Max attachments per message must be an integer between 1 and 10." });
      return;
    }
    await runMutation(
      "save-settings",
      () =>
        actions.updateSettings({
          maxAttachmentSizeBytes: Math.round(sizeNum * 1024 * 1024),
          maxAttachmentsPerMessage: countNum,
          allowedImageMimeTypes: allowedMimes,
          allowedFileExtensions: allowedExts,
        }),
      "Attachment policy updated cleanly.",
    );
  }

  return (
    <SectionedLayout items={SECTIONS} variant="sidebar" label="Configuration">
      <div className="flex flex-col gap-6">
        <Notice variant="info">
          {scope === "platform"
            ? "Platform Support Configuration applies dynamically to support tickets raised by Tenant Admins. Deactivated or reordered options update new ticket forms immediately while preserving all existing tickets' historical values."
            : "Tenant Exclusive Support Configuration applies ONLY to Sub-Tenant, Customer, and Sub-Customer tickets within this workspace domain. Changes never affect other tenants."}
        </Notice>

        {banner ? (
          <Notice variant={banner.variant} onDismiss={() => setBanner(null)}>
            {banner.text}
          </Notice>
        ) : null}

        {/* Section 1: Support Categories */}
        <section id="categories" aria-labelledby={`${baseId}-cat-heading`}>
          <Card className="shadow-xs">
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle id={`${baseId}-cat-heading`}>Support Categories</CardTitle>
                <CardDescription>
                  Manage ticket categories, active visibility, and display order. Used categories cannot be hard-deleted.
                </CardDescription>
              </div>
              <Button type="button" onClick={openNewCategory} className="gap-1.5 self-start sm:self-auto">
                <Plus aria-hidden="true" className="size-4" />
                Add Category
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="relative max-w-sm">
                <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-muted" />
                <Input
                  type="search"
                  value={categoryQuery}
                  onChange={(e) => setCategoryQuery(e.target.value)}
                  placeholder="Search categories by name or description..."
                  aria-label="Search categories"
                  className="pl-9"
                />
              </div>

              {filteredCategories.length === 0 ? (
                <EmptyState
                  icon="layout-grid"
                  size="sm"
                  title="No matching categories"
                  description={
                    categoryQuery
                      ? "Clear your category search filter to view all configured support categories."
                      : "Create your first support category so users can select it when opening a ticket."
                  }
                  action={
                    categoryQuery ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => setCategoryQuery("")}>
                        Clear search
                      </Button>
                    ) : (
                      <Button type="button" size="sm" onClick={openNewCategory}>
                        Add Category
                      </Button>
                    )
                  }
                />
              ) : (
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Support categories list"
                  className="overflow-x-auto rounded-lg border border-border"
                >
                  <table className="w-full border-collapse text-left text-sm">
                    <thead className="border-b border-border bg-muted/40 text-xs uppercase text-fg-muted">
                      <tr>
                        <th scope="col" className="px-3 py-2.5">Order</th>
                        <th scope="col" className="px-3 py-2.5">Category</th>
                        <th scope="col" className="px-3 py-2.5">Usage</th>
                        <th scope="col" className="px-3 py-2.5">Status</th>
                        <th scope="col" className="px-3 py-2.5">Updated</th>
                        <th scope="col" className="px-3 py-2.5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredCategories.map((cat) => {
                        const globalIndex = categories.findIndex((x) => x.id === cat.id);
                        const canReorder  = !categoryQuery.trim();
                        return (
                          <tr key={cat.id} className="hover:bg-muted/20">
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1">
                                <span className="w-6 text-xs tabular-nums text-fg-muted">{cat.displayOrder}</span>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={!canReorder || globalIndex <= 0 || busyKey !== null}
                                  aria-label={`Move ${cat.name} up`}
                                  onClick={() => {
                                    const next = swapOrder(categories.map((c) => c.id), globalIndex, -1);
                                    if (next) void runMutation("reorder-cats", () => actions.reorderCategories(next), "Category order updated.");
                                  }}
                                >
                                  <ArrowUp aria-hidden="true" className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={!canReorder || globalIndex === categories.length - 1 || busyKey !== null}
                                  aria-label={`Move ${cat.name} down`}
                                  onClick={() => {
                                    const next = swapOrder(categories.map((c) => c.id), globalIndex, 1);
                                    if (next) void runMutation("reorder-cats", () => actions.reorderCategories(next), "Category order updated.");
                                  }}
                                >
                                  <ArrowDown aria-hidden="true" className="size-3.5" />
                                </Button>
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <p className="font-medium text-fg">{cat.name}</p>
                              {cat.description ? (
                                <p className="max-w-md truncate text-xs text-fg-muted" title={cat.description}>
                                  {cat.description}
                                </p>
                              ) : null}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-xs tabular-nums text-fg-muted">
                              {cat.usageCount} {cat.usageCount === 1 ? "ticket" : "tickets"}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <Switch
                                  checked={cat.isActive}
                                  disabled={busyKey !== null}
                                  aria-label={`Toggle ${cat.name} active state`}
                                  onCheckedChange={(checked) =>
                                    void runMutation(
                                      `cat-toggle-${cat.id}`,
                                      () => actions.toggleCategory(cat.id, checked),
                                      `${cat.name} ${checked ? "activated" : "deactivated"}.`,
                                    )
                                  }
                                />
                                <Badge variant={cat.isActive ? "success" : "secondary"}>
                                  {cat.isActive ? "Active" : "Inactive"}
                                </Badge>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-xs text-fg-muted">
                              {new Date(cat.updatedAt).toLocaleDateString()}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap text-right">
                              <div className="flex justify-end gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Edit ${cat.name}`}
                                  onClick={() => openEditCategory(cat)}
                                >
                                  <Pencil aria-hidden="true" className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  disabled={cat.usageCount > 0}
                                  title={
                                    cat.usageCount > 0
                                      ? "Referenced by existing tickets — deactivate instead of deleting."
                                      : `Delete ${cat.name}`
                                  }
                                  aria-label={`Delete ${cat.name}`}
                                  onClick={() => {
                                    setDeleteError(null);
                                    setDeleteTarget({ kind: "category", id: cat.id, label: cat.name });
                                  }}
                                  className="text-destructive hover:text-destructive disabled:opacity-40"
                                >
                                  <Trash2 aria-hidden="true" className="size-3.5" />
                                </Button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        {/* Section 2: Configurable Form Fields & Dropdown Options */}
        <section id="fields" aria-labelledby={`${baseId}-fields-heading`}>
          <Card className="shadow-xs">
            <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle id={`${baseId}-fields-heading`}>Dynamic Form Fields & Dropdown Options</CardTitle>
                <CardDescription>
                  Configure Priority, Ticket Type, Support Department, and add custom Dropdown, Text, Textarea, Number, or Date fields.
                </CardDescription>
              </div>
              <Button type="button" onClick={openNewField} className="gap-1.5 self-start sm:self-auto">
                <Plus aria-hidden="true" className="size-4" />
                Add Custom Field
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {fields.map((field, fIdx) => (
                <div key={field.id} className="rounded-lg border border-border bg-card p-4 shadow-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-fg">{field.label}</h3>
                        <Badge variant="outline" className="font-mono text-[11px]">
                          {field.fieldKey}
                        </Badge>
                        <Badge variant="secondary" className="text-[11px]">
                          {SUPPORT_FIELD_TYPE_LABELS[field.fieldType]}
                        </Badge>
                        {field.isRequired ? <Badge variant="warning">Required</Badge> : <Badge variant="outline">Optional</Badge>}
                        {field.isSystem ? (
                          <Badge variant="secondary" className="gap-1 text-[11px]">
                            <Lock aria-hidden="true" className="size-3" />
                            System
                          </Badge>
                        ) : null}
                      </div>
                      {field.helpText ? <p className="text-xs text-fg-muted">{field.helpText}</p> : null}
                      <p className="text-xs text-fg-muted">
                        Historical usage: {field.usageCount} {field.usageCount === 1 ? "ticket" : "tickets"}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={fIdx <= 0 || busyKey !== null}
                        aria-label={`Move ${field.label} up`}
                        onClick={() => {
                          const next = swapOrder(fields.map((x) => x.id), fIdx, -1);
                          if (next) void runMutation("reorder-fields", () => actions.reorderFields(next), "Field order updated.");
                        }}
                      >
                        <ArrowUp aria-hidden="true" className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={fIdx === fields.length - 1 || busyKey !== null}
                        aria-label={`Move ${field.label} down`}
                        onClick={() => {
                          const next = swapOrder(fields.map((x) => x.id), fIdx, 1);
                          if (next) void runMutation("reorder-fields", () => actions.reorderFields(next), "Field order updated.");
                        }}
                      >
                        <ArrowDown aria-hidden="true" className="size-3.5" />
                      </Button>
                      <Switch
                        checked={field.isActive}
                        disabled={busyKey !== null}
                        aria-label={`Toggle ${field.label} active state`}
                        onCheckedChange={(checked) =>
                          void runMutation(
                            `field-toggle-${field.id}`,
                            () => actions.toggleField(field.id, checked),
                            `${field.label} ${checked ? "activated" : "deactivated"}.`,
                          )
                        }
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit field ${field.label}`}
                        onClick={() => openEditField(field)}
                      >
                        <Pencil aria-hidden="true" className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={field.isSystem || field.usageCount > 0}
                        title={
                          field.isSystem
                            ? "Core system fields cannot be deleted (deactivate instead)."
                            : field.usageCount > 0
                              ? "Field is referenced by existing tickets — deactivate instead."
                              : `Delete ${field.label}`
                        }
                        aria-label={`Delete field ${field.label}`}
                        onClick={() => {
                          setDeleteError(null);
                          setDeleteTarget({ kind: "field", id: field.id, label: field.label });
                        }}
                        className="text-destructive hover:text-destructive disabled:opacity-40"
                      >
                        <Trash2 aria-hidden="true" className="size-3.5" />
                      </Button>
                    </div>
                  </div>

                  {field.fieldType === "dropdown" ? (
                    <div className="mt-4 border-t border-border pt-3">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
                          Dropdown Options ({field.options.length})
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openNewOption(field)}
                          className="h-7 gap-1 px-2.5 text-xs"
                        >
                          <Plus aria-hidden="true" className="size-3.5" />
                          Add Option
                        </Button>
                      </div>

                      {field.options.length === 0 ? (
                        <p className="rounded border border-dashed border-border p-3 text-xs text-fg-muted">
                          No options added yet. Add at least one active option so users can choose a value.
                        </p>
                      ) : (
                        <div className="overflow-x-auto rounded border border-border">
                          <table className="w-full border-collapse text-left text-xs">
                            <thead className="border-b border-border bg-muted/35 text-[11px] uppercase text-fg-muted">
                              <tr>
                                <th scope="col" className="px-2.5 py-2">Order</th>
                                <th scope="col" className="px-2.5 py-2">Option Label</th>
                                <th scope="col" className="px-2.5 py-2">Key Value</th>
                                <th scope="col" className="px-2.5 py-2">Default</th>
                                <th scope="col" className="px-2.5 py-2">Usage</th>
                                <th scope="col" className="px-2.5 py-2">Status</th>
                                <th scope="col" className="px-2.5 py-2 text-right">Actions</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                              {field.options.map((opt, optIdx) => (
                                <tr key={opt.id} className="hover:bg-muted/20">
                                  <td className="px-2.5 py-1.5 whitespace-nowrap">
                                    <div className="flex items-center gap-0.5">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={optIdx <= 0 || busyKey !== null}
                                        aria-label={`Move option ${opt.label} up`}
                                        onClick={() => {
                                          const next = swapOrder(field.options.map((o) => o.id), optIdx, -1);
                                          if (next) void runMutation("reorder-opts", () => actions.reorderOptions(field.id, next), "Option order updated.");
                                        }}
                                      >
                                        <ArrowUp aria-hidden="true" className="size-3" />
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={optIdx === field.options.length - 1 || busyKey !== null}
                                        aria-label={`Move option ${opt.label} down`}
                                        onClick={() => {
                                          const next = swapOrder(field.options.map((o) => o.id), optIdx, 1);
                                          if (next) void runMutation("reorder-opts", () => actions.reorderOptions(field.id, next), "Option order updated.");
                                        }}
                                      >
                                        <ArrowDown aria-hidden="true" className="size-3" />
                                      </Button>
                                    </div>
                                  </td>
                                  <td className="px-2.5 py-1.5">
                                    <SupportToneBadge label={opt.label} tone={opt.colorTone} />
                                  </td>
                                  <td className="px-2.5 py-1.5 font-mono text-[11px] text-fg-muted">
                                    {opt.value}
                                  </td>
                                  <td className="px-2.5 py-1.5">
                                    {opt.isDefault ? <Badge variant="secondary">Default</Badge> : "—"}
                                  </td>
                                  <td className="px-2.5 py-1.5 tabular-nums text-fg-muted">{opt.usageCount}</td>
                                  <td className="px-2.5 py-1.5 whitespace-nowrap">
                                    <Switch
                                      checked={opt.isActive}
                                      disabled={busyKey !== null}
                                      aria-label={`Toggle option ${opt.label} active state`}
                                      onCheckedChange={(checked) =>
                                        void runMutation(
                                          `opt-toggle-${opt.id}`,
                                          () => actions.toggleOption(opt.id, checked),
                                          `Option "${opt.label}" ${checked ? "activated" : "deactivated"}.`,
                                        )
                                      }
                                    />
                                  </td>
                                  <td className="px-2.5 py-1.5 whitespace-nowrap text-right">
                                    <div className="flex justify-end gap-1">
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={`Edit option ${opt.label}`}
                                        onClick={() => openEditOption(field, opt)}
                                      >
                                        <Pencil aria-hidden="true" className="size-3" />
                                      </Button>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-sm"
                                        disabled={opt.usageCount > 0}
                                        title={
                                          opt.usageCount > 0
                                            ? "Option used in existing tickets — deactivate instead."
                                            : `Delete ${opt.label}`
                                        }
                                        aria-label={`Delete option ${opt.label}`}
                                        onClick={() => {
                                          setDeleteError(null);
                                          setDeleteTarget({ kind: "option", id: opt.id, label: opt.label });
                                        }}
                                        className="text-destructive hover:text-destructive disabled:opacity-40"
                                      >
                                        <Trash2 aria-hidden="true" className="size-3" />
                                      </Button>
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ))}
            </CardContent>
          </Card>
        </section>

        {/* Section 3: Attachment Policy */}
        <section id="attachments" aria-labelledby={`${baseId}-att-heading`}>
          <Card className="shadow-xs">
            <CardHeader>
              <CardTitle id={`${baseId}-att-heading`}>Attachment Upload Policy</CardTitle>
              <CardDescription>
                Control maximum file size, maximum files per ticket/message, and allowed image and document formats.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveSettings} className="flex flex-col gap-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    htmlFor={`${baseId}-max-size`}
                    label="Max File Size (MB)"
                    required
                    hint="Between 0.1 MB and 50 MB per attachment."
                  >
                    <Input
                      id={`${baseId}-max-size`}
                      type="number"
                      step="0.5"
                      min="0.1"
                      max="50"
                      value={maxSizeMb}
                      onChange={(e) => setMaxSizeMb(e.target.value)}
                    />
                  </Field>

                  <Field
                    htmlFor={`${baseId}-max-count`}
                    label="Max Attachments Per Submission"
                    required
                    hint="Between 1 and 10 files per ticket or reply."
                  >
                    <Input
                      id={`${baseId}-max-count`}
                      type="number"
                      step="1"
                      min="1"
                      max="10"
                      value={maxPerMsg}
                      onChange={(e) => setMaxPerMsg(e.target.value)}
                    />
                  </Field>
                </div>

                <fieldset className="flex flex-col gap-2">
                  <legend className="text-sm font-medium text-fg">Allowed Image Formats</legend>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {ALLOWED_IMAGE_MIME_CATALOG.map((mime) => {
                      const checked = allowedMimes.includes(mime);
                      return (
                        <label key={mime} className="inline-flex items-center gap-2 text-xs font-medium text-fg">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) => {
                              setAllowedMimes((prev) =>
                                v ? [...new Set([...prev, mime])] : prev.filter((x) => x !== mime),
                              );
                            }}
                          />
                          {mime.replace("image/", "").toUpperCase()}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <fieldset className="flex flex-col gap-2">
                  <legend className="text-sm font-medium text-fg">Allowed Document Extensions</legend>
                  <div className="flex flex-wrap gap-4 pt-1">
                    {ALLOWED_FILE_EXTENSION_CATALOG.map((ext) => {
                      const checked = allowedExts.includes(ext);
                      return (
                        <label key={ext} className="inline-flex items-center gap-2 text-xs font-medium text-fg">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(v) => {
                              setAllowedExts((prev) =>
                                v ? [...new Set([...prev, ext])] : prev.filter((x) => x !== ext),
                              );
                            }}
                          />
                          .{ext}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                <div className="flex justify-end border-t border-border pt-4">
                  <Button type="submit" disabled={busyKey === "save-settings"}>
                    {busyKey === "save-settings" ? (
                      <>
                        <Spinner className="mr-2 size-4" />
                        Saving Policy...
                      </>
                    ) : (
                      "Save Attachment Policy"
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </section>
      </div>

      {/* Category Modal */}
      <Dialog open={catDialogOpen} onOpenChange={(open) => busyKey === null && setCatDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingCat ? "Edit Support Category" : "Add Support Category"}</DialogTitle>
            <DialogDescription>
              Active categories become available immediately in new support ticket forms.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveCategory} className="flex flex-col gap-4">
            {catModalError ? <Notice variant="error">{catModalError}</Notice> : null}
            <Field htmlFor={`${baseId}-cat-name`} label="Category Name" required>
              <Input
                id={`${baseId}-cat-name`}
                required
                value={catName}
                onChange={(e) => setCatName(e.target.value)}
                placeholder="e.g. Royalty Discrepancy"
              />
            </Field>
            <Field htmlFor={`${baseId}-cat-desc`} label="Description (Optional)">
              <Textarea
                id={`${baseId}-cat-desc`}
                rows={3}
                value={catDesc}
                onChange={(e) => setCatDesc(e.target.value)}
                placeholder="Short description shown as helper text in the category selector..."
              />
            </Field>
            <div className="flex items-center justify-between rounded-md border border-border p-3">
              <Label htmlFor={`${baseId}-cat-active`}>Visible on new ticket forms</Label>
              <Switch id={`${baseId}-cat-active`} checked={catActive} onCheckedChange={setCatActive} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCatDialogOpen(false)} disabled={busyKey !== null}>
                Cancel
              </Button>
              <Button type="submit" disabled={busyKey !== null}>
                {busyKey === "save-category" ? "Saving..." : editingCat ? "Save Changes" : "Create Category"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Field Modal */}
      <Dialog open={fieldDialogOpen} onOpenChange={(open) => busyKey === null && setFieldDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingField ? `Edit Field: ${editingField.label}` : "Add Custom Ticket Field"}</DialogTitle>
            <DialogDescription>
              Custom fields render automatically in the dynamic support ticket creation form with server validation.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveField} className="flex flex-col gap-4">
            {fieldModalError ? <Notice variant="error">{fieldModalError}</Notice> : null}
            <Field htmlFor={`${baseId}-f-label`} label="Field Label" required>
              <Input
                id={`${baseId}-f-label`}
                required
                value={fieldLabel}
                onChange={(e) => setFieldLabel(e.target.value)}
                placeholder="e.g. Transaction Reference ID"
              />
            </Field>

            {!editingField ? (
              <Field htmlFor={`${baseId}-f-type`} label="Field Type" required>
                <select
                  id={`${baseId}-f-type`}
                  value={fieldType}
                  onChange={(e) => setFieldType(e.target.value as SupportFieldTypeValue)}
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-fg"
                >
                  {SUPPORT_FIELD_TYPES.map((ft) => (
                    <option key={ft} value={ft}>
                      {SUPPORT_FIELD_TYPE_LABELS[ft]}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <Field htmlFor={`${baseId}-f-help`} label="Help Text (Optional)">
              <Input
                id={`${baseId}-f-help`}
                value={fieldHelpText}
                onChange={(e) => setFieldHelpText(e.target.value)}
                placeholder="Short instruction shown beneath the field..."
              />
            </Field>

            <div className="flex items-center justify-between rounded-md border border-border p-3">
              <Label htmlFor={`${baseId}-f-req`}>Mandatory field</Label>
              <Switch id={`${baseId}-f-req`} checked={fieldRequired} onCheckedChange={setFieldRequired} />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border p-3">
              <Label htmlFor={`${baseId}-f-act`}>Active on new forms</Label>
              <Switch id={`${baseId}-f-act`} checked={fieldActive} onCheckedChange={setFieldActive} />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setFieldDialogOpen(false)} disabled={busyKey !== null}>
                Cancel
              </Button>
              <Button type="submit" disabled={busyKey !== null}>
                {busyKey === "save-field" ? "Saving..." : editingField ? "Save Changes" : "Create Field"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dropdown Option Modal */}
      <Dialog open={optDialogOpen} onOpenChange={(open) => busyKey === null && setOptDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingOption ? `Edit Option (${optFieldTarget?.label})` : `Add Option (${optFieldTarget?.label})`}
            </DialogTitle>
            <DialogDescription>
              Option labels and tones appear dynamically in the support dropdown without any code changes.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveOption} className="flex flex-col gap-4">
            {optModalError ? <Notice variant="error">{optModalError}</Notice> : null}
            <Field htmlFor={`${baseId}-opt-label`} label="Option Label" required>
              <Input
                id={`${baseId}-opt-label`}
                required
                value={optLabel}
                onChange={(e) => setOptLabel(e.target.value)}
                placeholder="e.g. Critical"
              />
            </Field>

            <Field htmlFor={`${baseId}-opt-tone`} label="Badge Color Tone" required>
              <select
                id={`${baseId}-opt-tone`}
                value={optTone}
                onChange={(e) => setOptTone(e.target.value as OptionColorTone)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-fg"
              >
                {OPTION_COLOR_TONES.map((t) => (
                  <option key={t} value={t}>
                    {t.charAt(0).toUpperCase() + t.slice(1)}
                  </option>
                ))}
              </select>
            </Field>

            <div className="flex items-center justify-between rounded-md border border-border p-3">
              <Label htmlFor={`${baseId}-opt-default`}>Pre-selected default option</Label>
              <Switch id={`${baseId}-opt-default`} checked={optDefault} onCheckedChange={setOptDefault} />
            </div>

            <div className="flex items-center justify-between rounded-md border border-border p-3">
              <Label htmlFor={`${baseId}-opt-active`}>Active in dropdown</Label>
              <Switch id={`${baseId}-opt-active`} checked={optActive} onCheckedChange={setOptActive} />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOptDialogOpen(false)} disabled={busyKey !== null}>
                Cancel
              </Button>
              <Button type="submit" disabled={busyKey !== null}>
                {busyKey === "save-option" ? "Saving..." : editingOption ? "Save Option" : "Add Option"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Safe Delete Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => !busyKey && setDeleteTarget(null)}
        title={`Delete "${deleteTarget?.label ?? ""}"?`}
        description="Unused items are permanently removed. Items referenced by historical tickets remain protected and should be deactivated instead."
        confirmLabel="Delete"
        confirmVariant="danger"
        pending={busyKey === "confirm-delete"}
        error={deleteError}
        onConfirm={() => void handleConfirmDelete()}
      />
    </SectionedLayout>
  );
}
