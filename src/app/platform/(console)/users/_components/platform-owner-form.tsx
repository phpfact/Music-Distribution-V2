"use client";

import { useRouter } from "next/navigation";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  ConfirmDialog,
  Field,
  FormActions,
  FormSection,
  Notice,
  PasswordChecklist,
  PasswordInput,
  SectionedLayout,
  SensitiveInput,
  Spinner,
  type SecondaryMenuItem,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { RoleOptionView, SubUserFormState } from "@/components/rbac/types";
import { validateEmail, validateFullName, validateMasterPassword, validatePhone } from "@/lib/tenants/rules";
import { cn } from "@/lib/utils";

const SECTION_DETAILS    = "owner-details";
const SECTION_TWO_FACTOR = "owner-two-factor";

export type PlatformOwnerInitial = {
  fullName: string;
  email: string | null;
  phone: string | null;
  roleId: string;
  status: "active" | "disabled";
};

export type PlatformOwnerFormProps = {
  mode: "create" | "edit";
  roles: readonly RoleOptionView[];
  initial?: PlatformOwnerInitial;
  action: (state: SubUserFormState, formData: FormData) => Promise<SubUserFormState>;
  cancelHref: string;
  twoFactorSection?: ReactNode;
};

const INITIAL_STATE: SubUserFormState = { status: "idle" };

/**
 * Description: Two-column Create and Edit form for Platform Owners with profile, credentials, role, status, and optional 2FA management slot.
 * Input: Form mode, assignable roles, initial owner fields, bound Server Action, cancel link, and optional 2FA section.
 * Output: Accessible, responsive two-column form placing Full Name | Email Address in row 1 and Password | Confirm Password in row 2.
 * Use case: `/platform/users/new` and `/platform/users/[id]/edit`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-24
 * Last modified: 2026-12-02
 */
export function PlatformOwnerForm({
  mode,
  roles,
  initial,
  action,
  cancelHref,
  twoFactorSection,
}: PlatformOwnerFormProps) {
  const router                       = useRouter();
  const [state, dispatch, pending]   = useActionState(action, INITIAL_STATE);

  const [fullName, setFullName]               = useState(initial?.fullName ?? "");
  const [email, setEmail]                     = useState(initial?.email ?? "");
  const [phone, setPhone]                     = useState(initial?.phone ?? "");
  const [roleId, setRoleId]                   = useState(initial?.roleId ?? "");
  const [status, setStatus]                   = useState<"active" | "disabled">(initial?.status ?? "active");
  const [password, setPassword]               = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [confirmLeave, setConfirmLeave] = useState(false);
  const submitting                      = useRef(false);

  // Release submit lock whenever the Server Action resolves with a result state.
  useEffect(() => {
    submitting.current = false;
  }, [state]);

  const menuItems: readonly SecondaryMenuItem[] = twoFactorSection
    ? [
        { id: SECTION_DETAILS, label: "Account Details", icon: "user" },
        { id: SECTION_TWO_FACTOR, label: "Two-Factor Auth", icon: "key-round" },
      ]
    : [{ id: SECTION_DETAILS, label: "Account Details", icon: "user" }];

  /**
   * Description: Resolve whichever error message (client-side or server-side) applies to a field.
   * Input: Field name string.
   * Output: Error text or undefined.
   * Use case: Inline field validation display.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-24
   * Last modified: 2026-12-02
   */
  function errorOf(name: string): string | undefined {
    return (
      clientErrors[name] ||
      (state.status === "error"
        ? state.fieldErrors[name as keyof typeof state.fieldErrors]
        : undefined)
    );
  }

  /**
   * Description: Validate all required fields and optional edit-mode password changes before submission.
   * Input: None (reads React controlled state).
   * Output: True when client validation passes cleanly.
   * Use case: Form submission guard.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-24
   * Last modified: 2026-12-02
   */
  function validate(): boolean {
    const errors: Record<string, string> = {};

    const fnCheck = validateFullName(fullName);
    if (!fnCheck.ok) errors.fullName = fnCheck.error;

    if (!email.trim()) {
      errors.email = "Enter the email address.";
    } else {
      const emCheck = validateEmail(email);
      if (!emCheck.ok) errors.email = emCheck.error;
    }

    if (!phone.trim()) {
      errors.phone = "Enter the mobile number.";
    } else {
      const phCheck = validatePhone(phone);
      if (!phCheck.ok) errors.phone = phCheck.error;
    }

    if (!roleId) {
      errors.roleId = "Select a mandatory role for this platform owner.";
    }

    if (mode === "create" || password || confirmPassword) {
      if (!password) {
        errors.password = "Enter a password.";
      } else {
        const pwCheck = validateMasterPassword(password, email.split("@")[0] || "admin");
        if (!pwCheck.ok) errors.password = pwCheck.error;
      }

      if (!confirmPassword) {
        errors.confirmPassword = "Confirm the password.";
      } else if (password !== confirmPassword) {
        errors.confirmPassword = "The passwords do not match.";
      }
    }

    setClientErrors(errors);
    return Object.keys(errors).length === 0;
  }

  /**
   * Description: Validate and submit Platform Owner form data cleanly without duplicate posts.
   * Input: React FormEvent.
   * Output: Dispatches Server Action with validated fields.
   * Use case: Create and Edit Platform Owner forms.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-24
   * Last modified: 2026-12-02
   */
  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending || submitting.current) return;

    if (!validate()) {
      return;
    }

    submitting.current = true;
    const formData     = new FormData();
    formData.set("fullName", fullName.trim());
    formData.set("email", email.trim());
    formData.set("phone", phone.trim());
    formData.set("roleId", roleId);
    formData.set("status", status);
    if (password) formData.set("password", password);
    if (confirmPassword) formData.set("confirmPassword", confirmPassword);

    startTransition(() => dispatch(formData));
  }

  /**
   * Description: Prompt before discarding unsaved form edits on Cancel.
   * Input: None.
   * Output: Opens ConfirmDialog when dirty, otherwise returns to listing.
   * Use case: Cancel button handler.
   * Author: Mr. Sachin Sharma
   * Created: 2026-11-24
   * Last modified: 2026-12-02
   */
  function handleCancel() {
    const isDirty =
      fullName !== (initial?.fullName ?? "") ||
      email !== (initial?.email ?? "") ||
      phone !== (initial?.phone ?? "") ||
      roleId !== (initial?.roleId ?? "") ||
      status !== (initial?.status ?? "active") ||
      Boolean(password) ||
      Boolean(confirmPassword);

    if (isDirty) {
      setConfirmLeave(true);
      return;
    }
    router.push(cancelHref);
  }

  return (
    <SectionedLayout items={menuItems} label="Form sections">
      <div className="flex flex-col gap-6">
        <form onSubmit={handleSubmit} noValidate aria-busy={pending || undefined} className="flex flex-col gap-6">
          {state.status === "error" && state.formMessage ? (
            <Notice variant="error">{state.formMessage}</Notice>
          ) : null}

          <FormSection
            id={SECTION_DETAILS}
            icon="user"
            title="Account Details & Credentials"
            description="Enter profile details, password credentials, role assignment, and account status."
          >
            {/* Row 1: Full Name (50%) | Email Address (50%) */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="Full Name" htmlFor="owner-fullName" required error={errorOf("fullName")}>
                <Input
                  id="owner-fullName"
                  name="fullName"
                  value={fullName}
                  placeholder="e.g. Jane Doe"
                  onChange={(e) => {
                    setFullName(e.target.value);
                    setClientErrors((cur) => ({ ...cur, fullName: "" }));
                  }}
                  aria-invalid={Boolean(errorOf("fullName"))}
                />
              </Field>

              <Field label="Email Address" htmlFor="owner-email" required error={errorOf("email")}>
                <Input
                  id="owner-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  placeholder="e.g. jane@example.com"
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setClientErrors((cur) => ({ ...cur, email: "" }));
                  }}
                  aria-invalid={Boolean(errorOf("email"))}
                />
              </Field>
            </div>

            {/* Row 2: Password (50%) | Confirm Password (50%) */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field
                label={mode === "create" ? "Password" : "Password"}
                htmlFor="owner-password"
                required={mode === "create"}
                error={errorOf("password")}
              >
                <PasswordInput
                  id="owner-password"
                  name="password"
                  value={password}
                  placeholder={mode === "edit" ? "Leave empty to keep current password" : "Create a strong password"}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    setClientErrors((c) => ({ ...c, password: "" }));
                  }}
                  autoComplete="new-password"
                  hasError={Boolean(errorOf("password"))}
                />
                {password ? (
                  <PasswordChecklist
                    id="owner-password-checklist"
                    password={password}
                    username={email.split("@")[0] || "admin"}
                  />
                ) : null}
              </Field>

              <Field
                label="Confirm Password"
                htmlFor="owner-confirmPassword"
                required={mode === "create" || Boolean(password)}
                error={errorOf("confirmPassword")}
              >
                <PasswordInput
                  id="owner-confirmPassword"
                  name="confirmPassword"
                  value={confirmPassword}
                  placeholder={mode === "edit" ? "Confirm new password" : "Re-enter password"}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setClientErrors((c) => ({ ...c, confirmPassword: "" }));
                  }}
                  autoComplete="new-password"
                  hasError={Boolean(errorOf("confirmPassword"))}
                />
              </Field>
            </div>

            {mode === "edit" ? (
              <div className="rounded-lg border bg-muted/20 p-3 text-xs text-muted-foreground">
                Leave both Password and Confirm Password empty to preserve the existing password.
                Entering a new password updates it and revokes existing active sessions.
              </div>
            ) : null}

            {/* Row 3: Mobile Number (50%) | Select Role (50%) */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field
                label="Mobile Number"
                htmlFor="owner-phone"
                required
                error={errorOf("phone")}
                hint="10-digit mobile number"
              >
                <SensitiveInput
                  id="owner-phone"
                  name="phone"
                  noun="mobile number"
                  inputMode="tel"
                  value={phone}
                  placeholder="e.g. 9876543210"
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setClientErrors((cur) => ({ ...cur, phone: "" }));
                  }}
                  hasError={Boolean(errorOf("phone"))}
                />
              </Field>

              <Field
                label="Select Role"
                htmlFor="owner-roleId"
                required
                error={errorOf("roleId")}
                hint="Role selection is mandatory for platform owner permissions."
              >
                <NativeSelect
                  id="owner-roleId"
                  name="roleId"
                  value={roleId}
                  onChange={(e) => {
                    setRoleId(e.target.value);
                    setClientErrors((c) => ({ ...c, roleId: "" }));
                  }}
                  required
                >
                  <NativeSelectOption value="">Select an assigned role…</NativeSelectOption>
                  {roles.map((r) => (
                    <NativeSelectOption key={r.id} value={r.id}>
                      {r.name} {r.isMaster ? "(Master Admin)" : `(${r.privilegeCount ?? 0} privileges)`}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            </div>

            {/* Row 4: Account Status */}
            <div className="flex flex-col gap-2">
              <Label id="owner-status-label">
                Account Status <span className="text-destructive">*</span>
              </Label>
              <RadioGroup
                value={status}
                onValueChange={(val) => setStatus(val as "active" | "disabled")}
                className="grid gap-2 sm:grid-cols-2"
                aria-labelledby="owner-status-label"
              >
                <Label
                  htmlFor="owner-status-active"
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal transition-colors hover:bg-surface-hover",
                    status === "active"
                      ? "border-primary bg-accent-soft"
                      : "border-border bg-surface-2/30",
                  )}
                >
                  <RadioGroupItem id="owner-status-active" value="active" className="mt-0.5" />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">Active</span>
                    <span className="text-xs text-muted-foreground">
                      Account can immediately log in and access permitted features.
                    </span>
                  </span>
                </Label>

                <Label
                  htmlFor="owner-status-disabled"
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal transition-colors hover:bg-surface-hover",
                    status === "disabled"
                      ? "border-primary bg-accent-soft"
                      : "border-border bg-surface-2/30",
                  )}
                >
                  <RadioGroupItem id="owner-status-disabled" value="disabled" className="mt-0.5" />
                  <span className="flex flex-col gap-0.5">
                    <span className="text-sm font-medium">Inactive / Deactivated</span>
                    <span className="text-xs text-muted-foreground">
                      Account is suspended and cannot log in to the console.
                    </span>
                  </span>
                </Label>
              </RadioGroup>
            </div>
          </FormSection>

          <FormActions>
            <Button type="button" variant="outline" onClick={handleCancel} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? <Spinner className="mr-2" /> : null}
              {mode === "create"
                ? pending
                  ? "Creating Platform Owner…"
                  : "Create Platform Owner"
                : pending
                  ? "Saving Changes…"
                  : "Save Changes"}
            </Button>
          </FormActions>
        </form>

        {twoFactorSection ? (
          <div id={SECTION_TWO_FACTOR} className="scroll-mt-6">
            {twoFactorSection}
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmLeave}
        onClose={() => setConfirmLeave(false)}
        title="Discard unsaved changes?"
        description="You have unsaved changes. Leaving now will lose them."
        confirmLabel="Discard changes"
        confirmVariant="danger"
        onConfirm={() => router.push(cancelHref)}
      />
    </SectionedLayout>
  );
}
