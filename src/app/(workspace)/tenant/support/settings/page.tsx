import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { SupportConfigManager } from "@/components/support/support-config-manager";
import { PageHeader } from "@/app/platform/(console)/_components/page-header";
import { requireTenantAccess } from "@/lib/authz/workspace";
import { resolveTenantSupportActor } from "@/lib/support/auth";
import { getAdminSupportConfiguration } from "@/lib/support/config-service";
import { TENANT_DASHBOARD_PATH, TENANT_SUPPORT_PATH } from "../../navigation";
import {
  tenantCreateCategoryAction,
  tenantCreateFieldAction,
  tenantCreateOptionAction,
  tenantDeleteCategoryAction,
  tenantDeleteFieldAction,
  tenantDeleteOptionAction,
  tenantReorderCategoriesAction,
  tenantReorderFieldsAction,
  tenantReorderOptionsAction,
  tenantToggleCategoryAction,
  tenantToggleFieldAction,
  tenantToggleOptionAction,
  tenantUpdateCategoryAction,
  tenantUpdateFieldAction,
  tenantUpdateOptionAction,
  tenantUpdateSettingsAction,
} from "../actions";

export const metadata: Metadata = { title: "Tenant Support Configuration" };

/**
 * Description: Tenant-exclusive Support Configuration page managing dropdowns, categories, fields, and attachments for Sub-Tenants, Customers, and Sub-Customers on this tenant's domain only.
 * Input: None.
 * Output: Protected SupportConfigManager scoped strictly to `("tenant", actor.tenantId)`.
 * Use case: `/tenant/support/settings`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function TenantSupportSettingsPage() {
  const area = await requireTenantAccess();
  if (!area.authz.can("tenant.support.config")) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const actor = await resolveTenantSupportActor();
  if (!actor || !actor.canConfig) {
    return (
      <div className="px-4 lg:px-6">
        <AccessDenied homeHref={TENANT_DASHBOARD_PATH} />
      </div>
    );
  }

  const config = await getAdminSupportConfiguration("tenant", actor.tenantId);

  return (
    <div className="flex flex-col gap-6 px-4 lg:px-6">
      <PageHeader
        backHref={TENANT_SUPPORT_PATH}
        backLabel="Support Center"
        eyebrow={`${area.tenant.name} · Support Settings`}
        title="Support Form Configuration"
        description="Customize categories, dropdown values, custom fields, and attachment rules exclusively for your workspace team and customers."
      />

      <SupportConfigManager
        scope="tenant"
        categories={config.categories}
        fields={config.fields}
        settings={config.settings}
        actions={{
          createCategory: tenantCreateCategoryAction,
          updateCategory: tenantUpdateCategoryAction,
          toggleCategory: tenantToggleCategoryAction,
          deleteCategory: tenantDeleteCategoryAction,
          reorderCategories: tenantReorderCategoriesAction,
          createField: tenantCreateFieldAction,
          updateField: tenantUpdateFieldAction,
          toggleField: tenantToggleFieldAction,
          deleteField: tenantDeleteFieldAction,
          reorderFields: tenantReorderFieldsAction,
          createOption: tenantCreateOptionAction,
          updateOption: tenantUpdateOptionAction,
          toggleOption: tenantToggleOptionAction,
          deleteOption: tenantDeleteOptionAction,
          reorderOptions: tenantReorderOptionsAction,
          updateSettings: tenantUpdateSettingsAction,
        }}
      />
    </div>
  );
}
