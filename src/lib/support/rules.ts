/**
 * Client-safe validation rules, domain types, status transition rules, and
 * formatting utilities for the Support Ticket & Live Chat system
 * (.vibe/memory/support-tickets.md).
 *
 * Pure module: no `server-only`, no `node:` imports, no database access so both
 * client components and server services enforce the exact same validation.
 */

export const SUPPORT_CONFIG_SCOPES = ["platform", "tenant"] as const;
export type SupportConfigScopeValue = (typeof SUPPORT_CONFIG_SCOPES)[number];

export const SUPPORT_FIELD_TYPES = ["dropdown", "text", "textarea", "number", "date"] as const;
export type SupportFieldTypeValue = (typeof SUPPORT_FIELD_TYPES)[number];

export const SUPPORT_TICKET_STATUSES = [
  "new",
  "pending",
  "in_progress",
  "settled",
  "rejected",
] as const;
export type SupportTicketStatusValue = (typeof SUPPORT_TICKET_STATUSES)[number];

export const SUPPORT_CREATOR_TYPES = [
  "tenant_admin",
  "sub_tenant",
  "customer",
  "sub_customer",
] as const;
export type SupportCreatorTypeValue = (typeof SUPPORT_CREATOR_TYPES)[number];

export const SUPPORT_PARTICIPANT_TYPES = [
  "platform_owner",
  "tenant_user",
  "customer_user",
  "system",
] as const;
export type SupportParticipantTypeValue = (typeof SUPPORT_PARTICIPANT_TYPES)[number];

export const SUPPORT_DELIVERY_STATES = ["sending", "sent", "delivered", "read", "failed"] as const;
export type SupportDeliveryStateValue = (typeof SUPPORT_DELIVERY_STATES)[number];

export const SYSTEM_DROPDOWN_FIELD_KEYS = ["priority", "ticket_type", "department"] as const;
export type SystemDropdownFieldKey = (typeof SYSTEM_DROPDOWN_FIELD_KEYS)[number];

export const OPTION_COLOR_TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type OptionColorTone = (typeof OPTION_COLOR_TONES)[number];

export const SUPPORT_STATUS_LABELS: Record<SupportTicketStatusValue, string> = {
  new: "New",
  pending: "Pending",
  in_progress: "In Progress",
  settled: "Settled",
  rejected: "Rejected",
};

export const SUPPORT_STATUS_TONES: Record<SupportTicketStatusValue, OptionColorTone> = {
  new: "info",
  pending: "warning",
  in_progress: "info",
  settled: "success",
  rejected: "danger",
};

export const ALLOWED_STATUS_TRANSITIONS: Record<
  SupportTicketStatusValue,
  readonly SupportTicketStatusValue[]
> = {
  new: ["pending", "in_progress", "settled", "rejected"],
  pending: ["in_progress", "settled", "rejected"],
  in_progress: ["pending", "settled", "rejected"],
  settled: ["in_progress", "pending"],
  rejected: [],
};

export const SUPPORT_FIELD_TYPE_LABELS: Record<SupportFieldTypeValue, string> = {
  dropdown: "Dropdown",
  text: "Text",
  textarea: "Textarea",
  number: "Number",
  date: "Date",
};

export const SUPPORT_CREATOR_TYPE_LABELS: Record<SupportCreatorTypeValue, string> = {
  tenant_admin: "Tenant Admin",
  sub_tenant: "Sub-Tenant",
  customer: "Customer",
  sub_customer: "Sub-Customer",
};

export const ALLOWED_IMAGE_MIME_CATALOG = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export const ALLOWED_FILE_EXTENSION_CATALOG = [
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "csv",
  "txt",
  "zip",
] as const;

export const SUPPORT_SUBJECT_MIN = 3;
export const SUPPORT_SUBJECT_MAX = 255;
export const SUPPORT_DESCRIPTION_MIN = 5;
export const SUPPORT_DESCRIPTION_MAX = 10_000;
export const SUPPORT_MESSAGE_MAX = 5_000;
export const SUPPORT_REASON_MAX = 2_000;
export const SUPPORT_CATEGORY_NAME_MIN = 2;
export const SUPPORT_CATEGORY_NAME_MAX = 120;
export const SUPPORT_FIELD_LABEL_MIN = 2;
export const SUPPORT_FIELD_LABEL_MAX = 120;
export const SUPPORT_OPTION_LABEL_MIN = 1;
export const SUPPORT_OPTION_LABEL_MAX = 120;
export const SUPPORT_MAX_ATTACHMENT_BYTES_MIN = 1024 * 64; // 64 KB
export const SUPPORT_MAX_ATTACHMENT_BYTES_MAX = 50 * 1024 * 1024; // 50 MB
export const SUPPORT_MAX_ATTACHMENTS_MIN = 1;
export const SUPPORT_MAX_ATTACHMENTS_MAX = 10;

const CONTROL_CHARS_INLINE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_TEXT   = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const FIELD_KEY_PATTERN    = /^[a-z][a-z0-9_]{1,79}$/;
const ISO_DATE_PATTERN     = /^\d{4}-\d{2}-\d{2}$/;

export type RuleResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Description: Build a clean URL/storage-safe slug from a human label.
 * Input: Raw label text.
 * Output: Lower-case hyphenated slug (max 110 chars).
 * Use case: Category slugs, option values, and custom field keys.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function slugifySupportKey(raw: string, separator: "-" | "_" = "-"): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, separator)
    .replace(new RegExp(`^\\${separator}+|\\${separator}+$`, "g"), "");
  return cleaned.slice(0, 110);
}

/**
 * Description: Validate a Support Category payload.
 * Input: Raw name, optional description, displayOrder, isActive.
 * Output: Normalized category input or field error message.
 * Use case: Platform & Tenant Support Category forms and server services.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateCategoryInput(raw: {
  name: unknown;
  description?: unknown;
  displayOrder?: unknown;
  isActive?: unknown;
}):
  | {
      ok: true;
      value: {
        name: string;
        slug: string;
        description: string | null;
        displayOrder: number;
        isActive: boolean;
      };
    }
  | { ok: false; fieldErrors: Partial<Record<"name" | "description" | "displayOrder", string>>; error: string } {
  const fieldErrors: Partial<Record<"name" | "description" | "displayOrder", string>> = {};
  const nameRaw = typeof raw.name === "string" ? raw.name.trim().replace(/\s+/g, " ") : "";
  if (
    nameRaw.length < SUPPORT_CATEGORY_NAME_MIN ||
    nameRaw.length > SUPPORT_CATEGORY_NAME_MAX ||
    CONTROL_CHARS_INLINE.test(nameRaw)
  ) {
    fieldErrors.name = `Category name must be ${SUPPORT_CATEGORY_NAME_MIN}–${SUPPORT_CATEGORY_NAME_MAX} characters.`;
  }

  const slug = slugifySupportKey(nameRaw, "-") || `cat-${Date.now()}`;

  let description: string | null = null;
  if (typeof raw.description === "string") {
    const trimmedDesc = raw.description.trim();
    if (trimmedDesc.length > 0) {
      if (trimmedDesc.length > 500 || CONTROL_CHARS_TEXT.test(trimmedDesc)) {
        fieldErrors.description = "Description must be at most 500 valid characters.";
      } else {
        description = trimmedDesc;
      }
    }
  }

  const orderRaw     = raw.displayOrder === undefined || raw.displayOrder === null || raw.displayOrder === "" ? 0 : Number(raw.displayOrder);
  const displayOrder = Number.isInteger(orderRaw) && orderRaw >= 0 && orderRaw <= 10_000 ? orderRaw : -1;
  if (displayOrder === -1) {
    fieldErrors.displayOrder = "Display order must be a whole number between 0 and 10,000.";
  }

  const isActive = typeof raw.isActive === "boolean" ? raw.isActive : true;

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors, error: "Check the highlighted category fields." };
  }

  return {
    ok: true,
    value: {
      name: nameRaw,
      slug,
      description,
      displayOrder,
      isActive,
    },
  };
}

/**
 * Description: Validate a configurable Support Form Field payload.
 * Input: Field label, fieldKey (optional on create — derived if omitted), fieldType, flags, displayOrder, helpText.
 * Output: Validated field payload or field errors.
 * Use case: Dynamic Field Management in Platform & Tenant Support Settings.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateFormFieldInput(raw: {
  label: unknown;
  fieldKey?: unknown;
  fieldType: unknown;
  isRequired?: unknown;
  isActive?: unknown;
  displayOrder?: unknown;
  helpText?: unknown;
}):
  | {
      ok: true;
      value: {
        label: string;
        fieldKey: string;
        fieldType: SupportFieldTypeValue;
        isRequired: boolean;
        isActive: boolean;
        displayOrder: number;
        helpText: string | null;
      };
    }
  | {
      ok: false;
      fieldErrors: Partial<Record<"label" | "fieldKey" | "fieldType" | "displayOrder" | "helpText", string>>;
      error: string;
    } {
  const fieldErrors: Partial<Record<"label" | "fieldKey" | "fieldType" | "displayOrder" | "helpText", string>> = {};

  const label = typeof raw.label === "string" ? raw.label.trim().replace(/\s+/g, " ") : "";
  if (label.length < SUPPORT_FIELD_LABEL_MIN || label.length > SUPPORT_FIELD_LABEL_MAX || CONTROL_CHARS_INLINE.test(label)) {
    fieldErrors.label = `Field label must be ${SUPPORT_FIELD_LABEL_MIN}–${SUPPORT_FIELD_LABEL_MAX} characters.`;
  }

  const derivedKey  = slugifySupportKey(label, "_");
  const rawKeyInput = typeof raw.fieldKey === "string" && raw.fieldKey.trim() ? raw.fieldKey.trim().toLowerCase() : derivedKey;
  const fieldKey    = rawKeyInput.startsWith("cf_") || (SYSTEM_DROPDOWN_FIELD_KEYS as readonly string[]).includes(rawKeyInput)
    ? rawKeyInput
    : `cf_${rawKeyInput}`.slice(0, 80);

  if (!FIELD_KEY_PATTERN.test(fieldKey) || fieldKey === "subject" || fieldKey === "description" || fieldKey === "category") {
    fieldErrors.fieldKey = "Field key must start with a letter and use lowercase letters, digits, or underscores only.";
  }

  const fieldType = SUPPORT_FIELD_TYPES.find((item) => item === raw.fieldType);
  if (!fieldType) {
    fieldErrors.fieldType = "Select a valid field type.";
  }

  const orderRaw     = raw.displayOrder === undefined || raw.displayOrder === null || raw.displayOrder === "" ? 100 : Number(raw.displayOrder);
  const displayOrder = Number.isInteger(orderRaw) && orderRaw >= 0 && orderRaw <= 10_000 ? orderRaw : -1;
  if (displayOrder === -1) {
    fieldErrors.displayOrder = "Display order must be a whole number between 0 and 10,000.";
  }

  let helpText: string | null = null;
  if (typeof raw.helpText === "string" && raw.helpText.trim().length > 0) {
    const trimmed = raw.helpText.trim();
    if (trimmed.length > 300 || CONTROL_CHARS_INLINE.test(trimmed)) {
      fieldErrors.helpText = "Help text must be at most 300 characters without control characters.";
    } else {
      helpText = trimmed;
    }
  }

  const isRequired = raw.isRequired === true || raw.isRequired === "true";
  const isActive   = typeof raw.isActive === "boolean" ? raw.isActive : true;

  if (Object.keys(fieldErrors).length > 0 || !fieldType) {
    return { ok: false, fieldErrors, error: "Check the highlighted field settings." };
  }

  return {
    ok: true,
    value: {
      label,
      fieldKey,
      fieldType,
      isRequired,
      isActive,
      displayOrder,
      helpText,
    },
  };
}

/**
 * Description: Validate a dropdown option for a configurable dropdown field.
 * Input: Label, optional value, optional colorTone, isDefault, isActive, displayOrder.
 * Output: Validated option payload or field errors.
 * Use case: Managing Priority, Ticket Type, Support Department, and custom dropdown options.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateFieldOptionInput(raw: {
  label: unknown;
  value?: unknown;
  colorTone?: unknown;
  isDefault?: unknown;
  isActive?: unknown;
  displayOrder?: unknown;
}):
  | {
      ok: true;
      value: {
        label: string;
        value: string;
        colorTone: OptionColorTone;
        isDefault: boolean;
        isActive: boolean;
        displayOrder: number;
      };
    }
  | {
      ok: false;
      fieldErrors: Partial<Record<"label" | "value" | "displayOrder", string>>;
      error: string;
    } {
  const fieldErrors: Partial<Record<"label" | "value" | "displayOrder", string>> = {};

  const label = typeof raw.label === "string" ? raw.label.trim().replace(/\s+/g, " ") : "";
  if (label.length < SUPPORT_OPTION_LABEL_MIN || label.length > SUPPORT_OPTION_LABEL_MAX || CONTROL_CHARS_INLINE.test(label)) {
    fieldErrors.label = `Option label must be ${SUPPORT_OPTION_LABEL_MIN}–${SUPPORT_OPTION_LABEL_MAX} characters.`;
  }

  const valRaw = typeof raw.value === "string" && raw.value.trim() ? raw.value.trim() : label;
  const value  = slugifySupportKey(valRaw, "-");
  if (!value || value.length > 120) {
    fieldErrors.value = "Option value must contain letters or digits (max 120 chars).";
  }

  const colorTone    = OPTION_COLOR_TONES.find((t) => t === raw.colorTone) ?? "neutral";
  const isDefault    = raw.isDefault === true || raw.isDefault === "true";
  const isActive     = typeof raw.isActive === "boolean" ? raw.isActive : true;
  const orderRaw     = raw.displayOrder === undefined || raw.displayOrder === null || raw.displayOrder === "" ? 10 : Number(raw.displayOrder);
  const displayOrder = Number.isInteger(orderRaw) && orderRaw >= 0 && orderRaw <= 10_000 ? orderRaw : -1;
  if (displayOrder === -1) {
    fieldErrors.displayOrder = "Display order must be a whole number between 0 and 10,000.";
  }

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors, error: "Check the highlighted option fields." };
  }

  return {
    ok: true,
    value: {
      label,
      value,
      colorTone,
      isDefault,
      isActive,
      displayOrder,
    },
  };
}

/**
 * Description: Validate configurable Support Attachment policy settings.
 * Input: Image MIME array, file extension array, max size in MB or bytes, max attachments per message.
 * Output: Validated settings payload or error.
 * Use case: Support Configuration attachment settings form & server action.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateSupportSettingsInput(raw: {
  allowedImageMimeTypes: unknown;
  allowedFileExtensions: unknown;
  maxAttachmentSizeBytes: unknown;
  maxAttachmentsPerMessage: unknown;
}): RuleResult<{
  allowedImageMimeTypes: string[];
  allowedFileExtensions: string[];
  maxAttachmentSizeBytes: number;
  maxAttachmentsPerMessage: number;
}> {
  const imagesRaw = Array.isArray(raw.allowedImageMimeTypes) ? raw.allowedImageMimeTypes : [];
  const allowedImageMimeTypes = [
    ...new Set(
      imagesRaw.filter(
        (m): m is string =>
          typeof m === "string" && (ALLOWED_IMAGE_MIME_CATALOG as readonly string[]).includes(m),
      ),
    ),
  ];

  const extsRaw = Array.isArray(raw.allowedFileExtensions) ? raw.allowedFileExtensions : [];
  const allowedFileExtensions = [
    ...new Set(
      extsRaw
        .map((e) => (typeof e === "string" ? e.trim().toLowerCase().replace(/^\./, "") : ""))
        .filter((e) => (ALLOWED_FILE_EXTENSION_CATALOG as readonly string[]).includes(e)),
    ),
  ];

  const maxSize = Number(raw.maxAttachmentSizeBytes);
  if (
    !Number.isInteger(maxSize) ||
    maxSize < SUPPORT_MAX_ATTACHMENT_BYTES_MIN ||
    maxSize > SUPPORT_MAX_ATTACHMENT_BYTES_MAX
  ) {
    return {
      ok: false,
      error: "Maximum attachment size must be between 64 KB and 50 MB.",
    };
  }

  const maxCount = Number(raw.maxAttachmentsPerMessage);
  if (
    !Number.isInteger(maxCount) ||
    maxCount < SUPPORT_MAX_ATTACHMENTS_MIN ||
    maxCount > SUPPORT_MAX_ATTACHMENTS_MAX
  ) {
    return {
      ok: false,
      error: `Maximum attachments per message must be between ${SUPPORT_MAX_ATTACHMENTS_MIN} and ${SUPPORT_MAX_ATTACHMENTS_MAX}.`,
    };
  }

  return {
    ok: true,
    value: {
      allowedImageMimeTypes,
      allowedFileExtensions,
      maxAttachmentSizeBytes: maxSize,
      maxAttachmentsPerMessage: maxCount,
    },
  };
}

export type ActiveSupportOptionDTO = {
  id: string;
  label: string;
  value: string;
  colorTone: string | null;
  isDefault: boolean;
  displayOrder: number;
};

export type ActiveSupportFieldDTO = {
  id: string;
  fieldKey: string;
  label: string;
  fieldType: SupportFieldTypeValue;
  isSystem: boolean;
  isRequired: boolean;
  displayOrder: number;
  helpText: string | null;
  options: ActiveSupportOptionDTO[];
};

export type ActiveSupportCategoryDTO = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  displayOrder: number;
};

export type SupportSettingsDTO = {
  allowedImageMimeTypes: string[];
  allowedFileExtensions: string[];
  maxAttachmentSizeBytes: number;
  maxAttachmentsPerMessage: number;
};

export type ActiveSupportFormConfig = {
  scope: SupportConfigScopeValue;
  tenantId: string | null;
  categories: ActiveSupportCategoryDTO[];
  fields: ActiveSupportFieldDTO[];
  settings: SupportSettingsDTO;
};

export type ValidatedDynamicFieldEntry = {
  fieldId: string;
  fieldKey: string;
  fieldLabel: string;
  fieldType: SupportFieldTypeValue;
  optionId: string | null;
  valueText: string | null;
  displayValue: string;
};

/**
 * Description: Validate a ticket creation submission dynamically against the currently active form configuration.
 * Input: ActiveSupportFormConfig and raw submission (`subject`, `description`, `categoryId`, `fields` map).
 * Output: Normalized validated fields (plus resolved system option IDs) or per-field errors.
 * Use case: Shared client pre-submit validation and authoritative backend ticket creation validation.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateDynamicTicketSubmission(
  config: ActiveSupportFormConfig,
  raw: {
    subject: unknown;
    description: unknown;
    categoryId: unknown;
    fields: Record<string, unknown>;
  },
):
  | {
      ok: true;
      value: {
        subject: string;
        description: string;
        category: ActiveSupportCategoryDTO;
        priorityOption: ActiveSupportOptionDTO | null;
        ticketTypeOption: ActiveSupportOptionDTO | null;
        departmentOption: ActiveSupportOptionDTO | null;
        customFieldValues: ValidatedDynamicFieldEntry[];
      };
    }
  | {
      ok: false;
      fieldErrors: Record<string, string>;
      error: string;
    } {
  const fieldErrors: Record<string, string> = {};

  // Step 1: Validate core subject & description.
  const subject = typeof raw.subject === "string" ? raw.subject.trim().replace(/\s+/g, " ") : "";
  if (!subject) {
    fieldErrors.subject = "Enter a ticket subject.";
  } else if (CONTROL_CHARS_INLINE.test(subject)) {
    fieldErrors.subject = "Remove invalid control characters from the subject.";
  } else if (subject.length < SUPPORT_SUBJECT_MIN || subject.length > SUPPORT_SUBJECT_MAX) {
    fieldErrors.subject = `Subject must be between ${SUPPORT_SUBJECT_MIN} and ${SUPPORT_SUBJECT_MAX} characters.`;
  }

  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  if (!description) {
    fieldErrors.description = "Enter a detailed description of your request.";
  } else if (CONTROL_CHARS_TEXT.test(description)) {
    fieldErrors.description = "Remove invalid control characters from the description.";
  } else if (description.length < SUPPORT_DESCRIPTION_MIN || description.length > SUPPORT_DESCRIPTION_MAX) {
    fieldErrors.description = `Description must be between ${SUPPORT_DESCRIPTION_MIN} and ${SUPPORT_DESCRIPTION_MAX} characters.`;
  }

  // Step 2: Validate Category strictly against active categories in this config.
  const categoryId = typeof raw.categoryId === "string" ? raw.categoryId.trim() : "";
  const category   = config.categories.find((c) => c.id === categoryId);
  if (!category) {
    fieldErrors.categoryId = "Select an active support category.";
  }

  // Step 3: Validate every active configurable field according to its configured type, required flag & active options.
  let priorityOption: ActiveSupportOptionDTO | null = null;
  let ticketTypeOption: ActiveSupportOptionDTO | null = null;
  let departmentOption: ActiveSupportOptionDTO | null = null;
  const customFieldValues: ValidatedDynamicFieldEntry[] = [];

  for (const field of config.fields) {
    const rawVal = raw.fields[field.fieldKey];
    const strVal = typeof rawVal === "string" ? rawVal.trim() : typeof rawVal === "number" ? String(rawVal) : "";

    if (field.fieldType === "dropdown") {
      if (!strVal) {
        if (field.isRequired) {
          fieldErrors[field.fieldKey] = `Select a valid ${field.label}.`;
        }
        continue;
      }
      const option = field.options.find((opt) => opt.id === strVal || opt.value === strVal);
      if (!option) {
        fieldErrors[field.fieldKey] = `Selected ${field.label} option is inactive or invalid.`;
        continue;
      }
      if (field.fieldKey === "priority") priorityOption = option;
      else if (field.fieldKey === "ticket_type") ticketTypeOption = option;
      else if (field.fieldKey === "department") departmentOption = option;
      else {
        customFieldValues.push({
          fieldId: field.id,
          fieldKey: field.fieldKey,
          fieldLabel: field.label,
          fieldType: field.fieldType,
          optionId: option.id,
          valueText: option.value,
          displayValue: option.label,
        });
      }
      continue;
    }

    if (!strVal) {
      if (field.isRequired) {
        fieldErrors[field.fieldKey] = `${field.label} is required.`;
      }
      continue;
    }

    if (field.fieldType === "text") {
      if (strVal.length > 500 || CONTROL_CHARS_INLINE.test(strVal)) {
        fieldErrors[field.fieldKey] = `${field.label} must be at most 500 valid characters.`;
        continue;
      }
    } else if (field.fieldType === "textarea") {
      if (strVal.length > 4000 || CONTROL_CHARS_TEXT.test(strVal)) {
        fieldErrors[field.fieldKey] = `${field.label} must be at most 4000 valid characters.`;
        continue;
      }
    } else if (field.fieldType === "number") {
      const parsed = Number(strVal);
      if (!Number.isFinite(parsed)) {
        fieldErrors[field.fieldKey] = `${field.label} must be a valid number.`;
        continue;
      }
    } else if (field.fieldType === "date") {
      if (!ISO_DATE_PATTERN.test(strVal) || Number.isNaN(new Date(`${strVal}T00:00:00Z`).getTime())) {
        fieldErrors[field.fieldKey] = `${field.label} must be a valid date (YYYY-MM-DD).`;
        continue;
      }
    }

    customFieldValues.push({
      fieldId: field.id,
      fieldKey: field.fieldKey,
      fieldLabel: field.label,
      fieldType: field.fieldType,
      optionId: null,
      valueText: strVal,
      displayValue: strVal,
    });
  }

  if (Object.keys(fieldErrors).length > 0 || !category) {
    return { ok: false, fieldErrors, error: "Please correct the highlighted fields." };
  }

  return {
    ok: true,
    value: {
      subject,
      description,
      category,
      priorityOption,
      ticketTypeOption,
      departmentOption,
      customFieldValues,
    },
  };
}

/**
 * Description: Validate a chat message text body (when sent with or without attachments).
 * Input: Raw body string and count of attached files.
 * Output: Trimmed plain text message or validation error.
 * Use case: Message composer (client) and message POST endpoint (server).
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateMessageBody(raw: unknown, attachmentCount = 0): RuleResult<string> {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (CONTROL_CHARS_TEXT.test(text)) {
    return { ok: false, error: "Remove invalid control characters from your message." };
  }
  if (text.length === 0 && attachmentCount === 0) {
    return { ok: false, error: "Enter a message or attach a file before sending." };
  }
  if (text.length > SUPPORT_MESSAGE_MAX) {
    return { ok: false, error: `Message cannot exceed ${SUPPORT_MESSAGE_MAX} characters.` };
  }
  return { ok: true, value: text };
}

/**
 * Description: Check whether a status transition is allowed and whether a reason/summary is required.
 * Input: Current ticket status, target status, and optional reason/summary text.
 * Output: Validated reason or error explaining why the transition is rejected.
 * Use case: Platform Owner & Tenant Admin status management actions.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function validateStatusTransition(input: {
  currentStatus: SupportTicketStatusValue;
  targetStatus: SupportTicketStatusValue;
  reason?: unknown;
  isReopen?: boolean;
}): RuleResult<{ reason: string | null; isReopen: boolean }> {
  const reasonText = typeof input.reason === "string" ? input.reason.trim() : "";
  if (CONTROL_CHARS_TEXT.test(reasonText)) {
    return { ok: false, error: "Remove invalid control characters from the explanation." };
  }
  if (reasonText.length > SUPPORT_REASON_MAX) {
    return { ok: false, error: `Explanation must be at most ${SUPPORT_REASON_MAX} characters.` };
  }

  if (input.currentStatus === "rejected") {
    return { ok: false, error: "Rejected tickets are permanently closed and cannot be modified." };
  }

  if (input.currentStatus === "settled") {
    if (!input.isReopen || (input.targetStatus !== "in_progress" && input.targetStatus !== "pending")) {
      return { ok: false, error: "Settled tickets can only be changed via an explicit Reopen action." };
    }
    if (!reasonText) {
      return { ok: false, error: "Provide a clear reason to reopen a settled ticket." };
    }
    return { ok: true, value: { reason: reasonText, isReopen: true } };
  }

  if (input.targetStatus === input.currentStatus) {
    return { ok: false, error: `Ticket is already ${SUPPORT_STATUS_LABELS[input.currentStatus]}.` };
  }

  if (input.targetStatus === "new") {
    return { ok: false, error: "Tickets cannot be transitioned back to New." };
  }

  if (input.targetStatus === "settled" && !reasonText) {
    return { ok: false, error: "A resolution summary is required before settling a ticket." };
  }

  if (input.targetStatus === "rejected" && !reasonText) {
    return { ok: false, error: "A rejection reason is required before rejecting a ticket." };
  }

  return { ok: true, value: { reason: reasonText || null, isReopen: false } };
}

/**
 * Description: Sanitize a client-supplied filename for safe display & Content-Disposition headers.
 * Input: Raw filename string.
 * Output: Clean single-line basename capped at 180 chars.
 * Use case: Attachment upload metadata storage and download headers.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function sanitizeAttachmentFilename(raw: string): string {
  const base = raw
    .split(/[\\/]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "_")
    .trim() || "attachment";
  return base.slice(0, 180);
}

/**
 * Description: Format a byte count into human-readable file size text.
 * Input: Byte count (number or bigint).
 * Output: Formatted size string (e.g., "245 KB", "1.8 MB").
 * Use case: Attachment cards, previews, and settings hints.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export function formatAttachmentSize(bytesInput: number | bigint): string {
  const bytes = typeof bytesInput === "bigint" ? Number(bytesInput) : bytesInput;
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
