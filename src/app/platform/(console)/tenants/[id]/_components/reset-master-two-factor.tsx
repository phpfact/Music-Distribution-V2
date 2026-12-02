"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "../../../_components/confirm-dialog";
import { Icon } from "../../../_components/icons";
import { useTenantFlash } from "../../_components/tenant-flash";
import { resetTenantMasterTwoFactorAction } from "../../manage-actions";

type ResetMasterTwoFactorProps = {
  tenantId: string;
  tenantName: string;
};

/**
 * Description: Provide a confirmed recovery action for Platform Owners to disable a Tenant Master Admin's 2FA on lockout.
 * Input: Target tenant ID and tenant display name.
 * Output: Outline button opening ConfirmDialog and dispatching `resetTenantMasterTwoFactorAction`.
 * Use case: Login Information card on `/platform/tenants/[id]` when Master Tenant 2FA is active.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-02
 * Last modified: 2026-12-02
 */
export function ResetMasterTwoFactor({ tenantId, tenantName }: ResetMasterTwoFactorProps) {
  const router           = useRouter();
  const { show }         = useTenantFlash();
  const [open, setOpen]  = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [pending, start]        = useTransition();

  /**
   * Description: Execute confirmed Tenant Master 2FA disablement on backend and refresh page state.
   * Input: None.
   * Output: Closes dialog cleanly or shows error inside ConfirmDialog.
   * Use case: ConfirmDialog onConfirm handler.
   * Author: Mr. Sachin Sharma
   * Created: 2026-12-02
   * Last modified: 2026-12-02
   */
  function handleConfirm() {
    setError(null);
    start(async () => {
      const result = await resetTenantMasterTwoFactorAction(tenantId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOpen(false);
      show(`Two-factor authentication has been reset for ${tenantName}.`);
      router.refresh();
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Icon name="shield-check" className="mr-1.5 size-3.5" />
        Reset 2FA
      </Button>

      <ConfirmDialog
        open={open}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
        title="Reset Tenant Master 2FA?"
        description={`This disables Two-Factor Authentication for ${tenantName}'s primary tenant administrator so they can sign in and re-enroll a new authenticator.`}
        confirmLabel="Reset 2FA"
        confirmVariant="danger"
        pending={pending}
        error={error}
        onConfirm={handleConfirm}
      />
    </>
  );
}
