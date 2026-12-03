import type { Metadata } from "next";
import { AccessDenied } from "@/components/shared";
import { SupportConfigManager } from "@/components/support/support-config-manager";
import { requirePlatformAccess } from "@/lib/authz/platform";
import { resolvePlatformSupportActor } from "@/lib/support/auth";
import { getAdminSupportConfiguration } from "@/lib/support/config-service";
import { PageHeader } from "../../_components/page-header";
import {
  platformCreateCategoryAction,
  platformCreateFieldAction,
  platformCreateOptionAction,
  platformDeleteCategoryAction,
  platformDeleteFieldAction,
  platformDeleteOptionAction,
  platformReorderCategoriesAction,
  platformReorderFieldsAction,
  platformReorderOptionsAction,
  platformToggleCategoryAction,
  platformToggleFieldAction,
  platformToggleOptionAction,
  platformUpdateCategoryAction,
  platformUpdateFieldAction,
  platformUpdateOptionAction,
  platformUpdateSettingsAction,
} from "../actions";

export const metadata: Metadata = { title: "Support Configuration" };

/**
 * Description: Platform Support Settings page managing dynamic categories, dropdowns, custom fields, and attachment rules for Tenant Admin tickets.
 * Input: None (reads active platform support configuration cleanly on the server).
 * Output: Protected SupportConfigManager page gated by `platform.support.config`.
 * Use case: `/platform/support/settings`.
 * Author: Mr. Sachin Sharma
 * Created: 2026-12-03
 * Last modified: 2026-12-03
 */
export default async function PlatformSupportSettingsPage() {
  const { access } = await requirePlatformAccess();
  if (!access.can("platform.support.config")) {
    return <AccessDenied homeHref="/platform/dashboard" />;
  }

  const actor = await resolvePlatformSupportActor();
  if (!actor || !actor.canConfig) {
    return <AccessDenied homeHref="/platform/dashboard" />;
  }

  const config = await getAdminSupportConfiguration("platform", null);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        backHref="/platform/support"
        backLabel="Support Dashboard"
        eyebrow="Platform Support Settings"
        title="Support Configuration"
        description="Configure dynamic support categories, Priority/Type/Department dropdown options, custom ticket fields, and attachment limits for Tenant Admin support requests."
      />

      <SupportConfigManager
        scope="platform"
        categories={config.categories}
        fields={config.fields}
        settings={config.settings}
        actions={{
          createCategory: platformCreateCategoryAction,
          updateCategory: platformUpdateCategoryAction,
          toggleCategory: platformToggleCategoryAction,
          deleteCategory: platformDeleteCategoryAction,
          reorderCategories: platformReorderCategoriesAction,
          createField: platformCreateFieldAction,
          updateField: platformUpdateFieldAction,
          toggleField: platformToggleFieldAction,
          deleteField: platformDeleteFieldAction,
          reorderFields: platformReorderFieldsAction,
          createOption: platformCreateOptionAction,
          updateOption: platformUpdateOptionAction,
          toggleOption: platformToggleOptionAction,
          deleteOption: platformDeleteOptionAction,
          reorderOptions: platformReorderOptionsAction,
          updateSettings: platformUpdateSettingsAction,
        }}
      />
    </div>
  );
}
