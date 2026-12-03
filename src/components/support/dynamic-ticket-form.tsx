"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect, type SearchableSelectOption } from "@/components/shared/searchable-select";
import { describedBy, Field } from "@/app/platform/(console)/_components/field";
import { Notice } from "@/app/platform/(console)/_components/notice";
import { Spinner } from "@/app/platform/(console)/_components/spinner";
import type { ActiveSupportFieldDTO, ActiveSupportFormConfig } from "@/lib/support/rules";
import {
  formatAttachmentSize,
  SUPPORT_DESCRIPTION_MAX,
  SUPPORT_DESCRIPTION_MIN,
  SUPPORT_SUBJECT_MAX,
  SUPPORT_SUBJECT_MIN,
  validateDynamicTicketSubmission,
} from "@/lib/support/rules";
import {
  AttachmentPickerButton,
  AttachmentPreviewStrip,
  useSupportAttachmentQueue,
  type PendingAttachmentItem,
} from "./attachment-uploader";

export type CreateTicketFormActionResult =
  | { ok: true; ticketId: string; ticketNumber: string }
  | { ok: false; error: string; fieldErrors?: Record<string, string> };

/**
 * Description: Configuration-driven dynamic support ticket creation form.
 * Input: Panel (`tenant` | `customer`), active Support Form Config, submit action, and navigation hrefs.
 * Output: Accessible, validated form rendering active categories, custom fields by type, multi-attachments with progress, and idempotent submit.
 * Use case: Tenant Support Center (`/tenant/support/new`) and Customer Portal (`/customer/support/new`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function DynamicTicketForm({
  panel,
  config,
  scopeNotice,
  cancelHref,
  ticketDetailBasePath,
  submitAction,
}: {
  panel: "tenant" | "customer";
  config: ActiveSupportFormConfig;
  scopeNotice?: string;
  cancelHref: string;
  ticketDetailBasePath: string;
  submitAction: (payload: {
    clientSubmissionKey: string;
    subject: string;
    categoryId: string;
    description: string;
    fieldValues: Record<string, string>;
    attachmentIds: string[];
  }) => Promise<CreateTicketFormActionResult>;
}) {
  const router = useRouter();
  const baseId = useId();

  const initialFieldValues = useMemo(() => {
    const map: Record<string, string> = {};
    for (const field of config.fields) {
      if (field.fieldType === "dropdown") {
        const def = field.options.find((opt) => opt.isDefault);
        if (def) map[field.fieldKey] = def.value;
      } else {
        map[field.fieldKey] = "";
      }
    }
    return map;
  }, [config.fields]);

  const [subject, setSubject]         = useState("");
  const [categoryId, setCategoryId]   = useState(() => config.categories[0]?.id ?? "");
  const [description, setDescription] = useState("");
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(initialFieldValues);
  const [attachments, setAttachments] = useState<PendingAttachmentItem[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError]     = useState<string | null>(null);
  const [successInfo, setSuccessInfo] = useState<{ ticketId: string; ticketNumber: string } | null>(null);
  const [submitting, setSubmitting]   = useState(false);

  const clientSubmissionKeyRef = useRef<string>(crypto.randomUUID());
  const subjectInputRef        = useRef<HTMLInputElement | null>(null);
  const categoryBtnRef         = useRef<HTMLButtonElement | null>(null);
  const descriptionRef         = useRef<HTMLTextAreaElement | null>(null);
  const dynamicRefs            = useRef<Record<string, HTMLElement | null>>({});

  const { acceptAttr, queueFiles, removeItem } = useSupportAttachmentQueue({
    panel,
    settings: config.settings,
    disabled: submitting,
  });

  const categoryOptions: SearchableSelectOption[] = useMemo(
    () =>
      config.categories.map((cat) => ({
        value: cat.id,
        label: cat.name,
        description: cat.description ?? undefined,
      })),
    [config.categories],
  );

  const hasUploadingAttachments = attachments.some((a) => a.status === "uploading");
  const hasFailedAttachments    = attachments.some((a) => a.status === "error");

  function clearError(key: string) {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function focusFirstInvalid(errors: Record<string, string>) {
    if (errors.subject) {
      subjectInputRef.current?.focus();
      return;
    }
    if (errors.categoryId) {
      categoryBtnRef.current?.focus();
      return;
    }
    for (const f of config.fields) {
      if (errors[f.fieldKey]) {
        dynamicRefs.current[f.fieldKey]?.focus();
        return;
      }
    }
    if (errors.description) {
      descriptionRef.current?.focus();
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || successInfo) return;
    setFormError(null);

    if (hasUploadingAttachments) {
      setFormError("Please wait until all selected attachments finish uploading.");
      return;
    }
    if (hasFailedAttachments) {
      setFormError("Remove or replace failed attachment(s) before submitting your ticket.");
      return;
    }

    const validation = validateDynamicTicketSubmission(config, {
      subject,
      categoryId,
      description,
      fields: fieldValues,
    });

    if (!validation.ok) {
      setFieldErrors(validation.fieldErrors);
      setFormError("Please review the highlighted fields before submitting.");
      focusFirstInvalid(validation.fieldErrors);
      return;
    }

    setFieldErrors({});
    setSubmitting(true);
    try {
      const attachmentIds = attachments
        .filter((a) => a.status === "uploaded" && a.uploaded)
        .map((a) => a.uploaded!.id);

      const res = await submitAction({
        clientSubmissionKey: clientSubmissionKeyRef.current,
        subject: validation.value.subject,
        categoryId: validation.value.category.id,
        description: validation.value.description,
        fieldValues,
        attachmentIds,
      });

      if (!res.ok) {
        if (res.fieldErrors) {
          setFieldErrors(res.fieldErrors);
          focusFirstInvalid(res.fieldErrors);
        }
        setFormError(res.error);
        return;
      }

      setSuccessInfo({ ticketId: res.ticketId, ticketNumber: res.ticketNumber });
      router.push(`${ticketDetailBasePath}/${res.ticketId}`);
      router.refresh();
    } catch {
      setFormError("Could not submit support ticket due to a network error. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  function renderDynamicField(field: ActiveSupportFieldDTO) {
    const controlId = `${baseId}-field-${field.fieldKey}`;
    const value     = fieldValues[field.fieldKey] ?? "";
    const error     = fieldErrors[field.fieldKey];

    if (field.fieldType === "dropdown") {
      const opts: SearchableSelectOption[] = field.options.map((opt) => ({
        value: opt.value,
        label: opt.label,
      }));
      return (
        <Field
          key={field.id}
          htmlFor={controlId}
          label={field.label}
          required={field.isRequired}
          hint={field.helpText ?? undefined}
          error={error}
        >
          <SearchableSelect
            ref={(el) => {
              dynamicRefs.current[field.fieldKey] = el;
            }}
            id={controlId}
            options={opts}
            value={value}
            onValueChange={(next) => {
              setFieldValues((prev) => ({ ...prev, [field.fieldKey]: next }));
              clearError(field.fieldKey);
            }}
            placeholder={`Select ${field.label.toLowerCase()}`}
            searchPlaceholder={`Search ${field.label.toLowerCase()}...`}
            invalid={Boolean(error)}
            required={field.isRequired}
            disabled={submitting}
            {...describedBy(controlId, { hint: field.helpText, error })}
          />
        </Field>
      );
    }

    if (field.fieldType === "textarea") {
      return (
        <div key={field.id} className="sm:col-span-2">
          <Field
            htmlFor={controlId}
            label={field.label}
            required={field.isRequired}
            hint={field.helpText ?? undefined}
            error={error}
          >
            <Textarea
              ref={(el) => {
                dynamicRefs.current[field.fieldKey] = el;
              }}
              id={controlId}
              rows={3}
              value={value}
              placeholder={`Enter ${field.label.toLowerCase()}...`}
              disabled={submitting}
              onChange={(e) => {
                setFieldValues((prev) => ({ ...prev, [field.fieldKey]: e.target.value }));
                clearError(field.fieldKey);
              }}
              {...describedBy(controlId, { hint: field.helpText, error })}
            />
          </Field>
        </div>
      );
    }

    const inputType =
      field.fieldType === "number" ? "number" : field.fieldType === "date" ? "date" : "text";

    return (
      <Field
        key={field.id}
        htmlFor={controlId}
        label={field.label}
        required={field.isRequired}
        hint={field.helpText ?? undefined}
        error={error}
      >
        <Input
          ref={(el) => {
            dynamicRefs.current[field.fieldKey] = el;
          }}
          id={controlId}
          type={inputType}
          step={inputType === "number" ? "any" : undefined}
          value={value}
          placeholder={field.fieldType === "date" ? undefined : `Enter ${field.label.toLowerCase()}`}
          disabled={submitting}
          onChange={(e) => {
            setFieldValues((prev) => ({ ...prev, [field.fieldKey]: e.target.value }));
            clearError(field.fieldKey);
          }}
          {...describedBy(controlId, { hint: field.helpText, error })}
        />
      </Field>
    );
  }

  return (
    <Card className="shadow-xs">
      <CardHeader>
        <CardTitle>Ticket Details</CardTitle>
        <CardDescription>
          Provide accurate details so our support team can investigate and respond quickly.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {scopeNotice ? (
          <div className="mb-5">
            <Notice variant="info">{scopeNotice}</Notice>
          </div>
        ) : null}

        {successInfo ? (
          <Notice variant="success" title={`Support ticket ${successInfo.ticketNumber} created`}>
            Redirecting you to your live ticket conversation...
          </Notice>
        ) : null}

        {formError ? (
          <div className="mb-5">
            <Notice variant="error" title="Could not create support ticket" onDismiss={() => setFormError(null)}>
              {formError}
            </Notice>
          </div>
        ) : null}

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field
                htmlFor={`${baseId}-subject`}
                label="Subject"
                required
                hint={`Concise summary (${SUPPORT_SUBJECT_MIN}-${SUPPORT_SUBJECT_MAX} characters).`}
                error={fieldErrors.subject}
              >
                <Input
                  ref={subjectInputRef}
                  id={`${baseId}-subject`}
                  type="text"
                  maxLength={SUPPORT_SUBJECT_MAX}
                  value={subject}
                  disabled={submitting}
                  placeholder="Briefly describe your request"
                  onChange={(e) => {
                    setSubject(e.target.value);
                    clearError("subject");
                  }}
                  {...describedBy(`${baseId}-subject`, { hint: true, error: fieldErrors.subject })}
                />
              </Field>
            </div>

            <Field
              htmlFor={`${baseId}-category`}
              label="Category"
              required
              hint="Choose the closest topic from currently active support categories."
              error={fieldErrors.categoryId}
            >
              <SearchableSelect
                ref={categoryBtnRef}
                id={`${baseId}-category`}
                options={categoryOptions}
                value={categoryId}
                onValueChange={(next) => {
                  setCategoryId(next);
                  clearError("categoryId");
                }}
                placeholder="Select support category"
                searchPlaceholder="Search categories..."
                emptyText="No active categories available."
                invalid={Boolean(fieldErrors.categoryId)}
                required
                disabled={submitting}
                {...describedBy(`${baseId}-category`, { hint: true, error: fieldErrors.categoryId })}
              />
            </Field>

            {config.fields.map((field) => renderDynamicField(field))}
          </div>

          <Field
            htmlFor={`${baseId}-description`}
            label="Description"
            required
            hint={`Explain all relevant steps, IDs, or expected outcome (${description.length}/${SUPPORT_DESCRIPTION_MAX} chars; min ${SUPPORT_DESCRIPTION_MIN}).`}
            error={fieldErrors.description}
          >
            <Textarea
              ref={descriptionRef}
              id={`${baseId}-description`}
              rows={6}
              maxLength={SUPPORT_DESCRIPTION_MAX}
              value={description}
              disabled={submitting}
              placeholder="Include timestamps, reference IDs, or steps to reproduce..."
              onChange={(e) => {
                setDescription(e.target.value);
                clearError("description");
              }}
              {...describedBy(`${baseId}-description`, { hint: true, error: fieldErrors.description })}
            />
          </Field>

          <div className="flex flex-col gap-3 rounded-lg border border-dashed border-border bg-muted/25 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-medium text-fg">File & Image Attachments (Optional)</p>
                <p className="text-xs text-fg-muted">
                  Up to {config.settings.maxAttachmentsPerMessage} attachments, max{" "}
                  {formatAttachmentSize(config.settings.maxAttachmentSizeBytes)} per file.
                </p>
              </div>
              <AttachmentPickerButton
                accept={acceptAttr}
                disabled={submitting || attachments.length >= config.settings.maxAttachmentsPerMessage}
                onFilesSelected={(files) =>
                  queueFiles(files, attachments, setAttachments, (msg) => setFormError(msg))
                }
                label="Add Files or Images"
              />
            </div>

            <AttachmentPreviewStrip
              panel={panel}
              items={attachments}
              disabled={submitting}
              onRemove={(item) => void removeItem(item, setAttachments)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-border pt-4">
            <Button type="button" variant="outline" asChild disabled={submitting}>
              <Link href={cancelHref}>Cancel</Link>
            </Button>
            <Button
              type="submit"
              disabled={submitting || hasUploadingAttachments || categoryOptions.length === 0}
              className="min-w-36"
            >
              {submitting ? (
                <>
                  <Spinner className="mr-2 size-4" />
                  Creating Ticket...
                </>
              ) : (
                "Submit Support Ticket"
              )}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
