"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { SearchableSelect } from "@/components/shared/searchable-select";
import { type StorageMode, validateBucketName } from "@/lib/storage/rules";
import { ConfirmDialog } from "../../../_components/confirm-dialog";
import { describedBy, Field } from "../../../_components/field";
import { Icon } from "../../../_components/icons";
import { ModeSwitch } from "../../../_components/mode-switch";
import { Spinner } from "../../../_components/spinner";
import { useTenantFlash } from "../../_components/tenant-flash";
import type { AssignTenantBucketActionResult } from "../../action-types";
import {
  assignTenantBucketAction,
  listAvailableBucketsAction,
} from "../../actions";

const ACTION_FAILED = "The storage bucket could not be assigned right now. Try again.";

type AssignStorageBucketProps = {
  tenantId: string;
  tenantName: string;
  variant?: "default" | "outline";
};

/**
 * Description: Open a modal dialog to create or claim a storage bucket for an
 *   existing tenant that does not yet have a dedicated MinIO bucket.
 * Input: The tenant id, tenant name and optional button variant.
 * Output: Trigger button + ConfirmDialog with Automatic (default) and Manual
 *   existing-bucket assignment modes, backed by platform.tenants.storage.
 * Use case: /platform/tenants/[id] Storage Information section when storage === null.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-28
 * Last modified: 2026-11-28
 */
export function AssignStorageBucket({
  tenantId,
  tenantName,
  variant = "outline",
}: AssignStorageBucketProps) {
  const router         = useRouter();
  const flash          = useTenantFlash();
  const modeId         = useId();
  const bucketSelectId = useId();

  const [open, setOpen]               = useState(false);
  const [mode, setMode]               = useState<StorageMode>("auto");
  const [bucketName, setBucketName]   = useState("");
  const [fieldError, setFieldError]   = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, startTransition]    = useTransition();

  function openDialog() {
    setMode("auto");
    setBucketName("");
    setFieldError(null);
    setActionError(null);
    setOpen(true);
  }

  function closeDialog() {
    if (pending) return;
    setOpen(false);
  }

  function handleModeChange(next: StorageMode) {
    setMode(next);
    setFieldError(null);
    setActionError(null);
  }

  function handleConfirm() {
    if (pending) return;
    setFieldError(null);
    setActionError(null);

    if (mode === "manual") {
      const check = validateBucketName(bucketName);
      if (!check.ok) {
        setFieldError(check.error);
        return;
      }
    }

    startTransition(async () => {
      let result: AssignTenantBucketActionResult;
      try {
        result = await assignTenantBucketAction(
          tenantId,
          mode,
          mode === "manual" ? bucketName : "",
        );
      } catch {
        setActionError(ACTION_FAILED);
        return;
      }

      if (!result.ok) {
        if (result.field === "bucketName") {
          setFieldError(result.message);
        } else {
          setActionError(result.message);
        }
        return;
      }

      setOpen(false);
      flash.show(
        result.assignmentMode === "automatic"
          ? `Storage bucket "${result.bucketName}" created and assigned.`
          : `Storage bucket "${result.bucketName}" assigned.`,
      );
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant={variant}
        size="sm"
        onClick={openDialog}
      >
        <Icon name="hard-drive" className="size-4" />
        Assign storage bucket
      </Button>

      <ConfirmDialog
        open={open}
        onClose={closeDialog}
        title="Assign storage bucket"
        description={
          <>
            Assign one exclusive MinIO S3 storage bucket and isolated IAM
            credentials to <span className="font-medium text-fg">{tenantName}</span>.
          </>
        }
        confirmLabel={pending ? "Assigning…" : "Assign bucket"}
        pending={pending}
        error={actionError}
        onConfirm={handleConfirm}
      >
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium text-fg">Assignment mode</span>
            <div>
              <ModeSwitch
                id={modeId}
                value={mode}
                onChange={handleModeChange}
                label="Storage assignment mode"
                autoLabel="Automatic"
                manualLabel="Manual"
                disabled={pending}
              />
            </div>
          </div>

          {mode === "manual" ? (
            <Field
              label="Existing available bucket"
              htmlFor={bucketSelectId}
              required
              error={fieldError}
              hint="Only unassigned, untagged existing buckets appear here."
            >
              <SearchableSelect
                id={bucketSelectId}
                options={bucketName ? [{ value: bucketName, label: bucketName }] : []}
                loadOptions={listAvailableBucketsAction}
                value={bucketName}
                onValueChange={(next) => {
                  setBucketName(next);
                  setFieldError(null);
                  setActionError(null);
                }}
                placeholder="Select an existing bucket…"
                searchPlaceholder="Search buckets by name…"
                emptyText="No eligible unassigned buckets available."
                disabled={pending}
                invalid={Boolean(fieldError)}
                required
                aria-describedby={
                  describedBy(bucketSelectId, {
                    hint: true,
                    error: fieldError,
                  })["aria-describedby"]
                }
              />
            </Field>
          ) : (
            <div className="flex items-start gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3.5 text-sm">
              <Icon name="wand" className="mt-0.5 size-4 shrink-0 text-primary" />
              <div className="min-w-0 flex-1 text-fg-muted">
                A new private bucket (<span className="font-mono text-xs text-fg">md-t-…</span>)
                and dedicated read/write IAM credentials will be provisioned and
                verified immediately.
              </div>
            </div>
          )}

          {pending ? (
            <p className="flex items-center gap-2 text-xs text-fg-muted">
              <Spinner size="sm" />
              Provisioning storage isolation in MinIO…
            </p>
          ) : null}
        </div>
      </ConfirmDialog>
    </>
  );
}
