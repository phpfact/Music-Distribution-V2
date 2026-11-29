"use client";

import { CheckCircle2, Eye, EyeOff, FlaskConical, Mail, ShieldCheck, Smartphone, XCircle } from "lucide-react";
import { useId, useState } from "react";
import {
  Field,
  FormSection,
  Notice,
  PasswordInput,
  SectionedLayout,
  Spinner,
  ToneBadge,
  type SecondaryMenuItem,
} from "@/components/shared";
import { PushOptInControl } from "@/components/notifications/push-client-manager";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { ChannelAvailability } from "@/lib/notifications/drivers/contract";
import type { EmailConfigurationView } from "@/lib/notifications/email/config";
import type { PushProviderConfigView } from "@/lib/notifications/push/config";
import type { SmtpEncryptionValue, SmtpFieldErrors } from "@/lib/notifications/types";
import {
  saveEmailConfigAction,
  savePushConfigAction,
  sendTestEmailAction,
  sendTestPushAction,
  testEmailConnectionAction,
  toggleChannelAction,
  validatePushConfigAction,
} from "./actions";

type NotificationsSettingsClientProps = {
  initialEmailConfigs: EmailConfigurationView[];
  initialPushConfig: PushProviderConfigView;
  initialChannels: ChannelAvailability[];
};

const MENU_ITEMS: readonly SecondaryMenuItem[] = [
  { id: "email-config", label: "Email Configuration", icon: "mail" },
  { id: "push-config", label: "Push Notification", icon: "bell-ring" },
  { id: "channels", label: "Channel Availability", icon: "layout-grid" },
];

function formatTimestamp(iso: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/**
 * Description: Independent SMTP configuration card for one single slot (`Notification Email`, `Support Email`, or `Backup Email`).
 * Input: Initial/live EmailConfigurationView and callback syncing updated lists across the settings screen.
 * Output: Accessible card with masked password, encryption selector, test connection, and test email controls.
 * Use case: NotificationsSettingsClient Email Configuration section.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
function SmtpSlotCard({
  config,
  onSync,
}: {
  config: EmailConfigurationView;
  onSync: (configs: EmailConfigurationView[], channels?: ChannelAvailability[]) => void;
}) {
  const baseId                                = useId();
  const [accountName, setAccountName]         = useState(config.accountName || config.title);
  const [senderName, setSenderName]           = useState(config.senderName);
  const [senderEmail, setSenderEmail]         = useState(config.senderEmail);
  const [smtpHost, setSmtpHost]               = useState(config.smtpHost);
  const [smtpPort, setSmtpPort]               = useState(String(config.smtpPort || 587));
  const [smtpUsername, setSmtpUsername]       = useState(config.smtpUsername);
  const [smtpPassword, setSmtpPassword]       = useState("");
  const [encryption, setEncryption]           = useState<SmtpEncryptionValue>(config.encryption);
  const [enabled, setEnabled]                 = useState(config.enabled);
  const [fieldErrors, setFieldErrors]         = useState<SmtpFieldErrors>({});
  const [statusNotice, setStatusNotice]       = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const [saving, setSaving]                   = useState(false);
  const [testingConn, setTestingConn]         = useState(false);
  const [testRecipient, setTestRecipient]     = useState("");
  const [sendingTest, setSendingTest]         = useState(false);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setStatusNotice(null);
    setFieldErrors({});
    try {
      const result = await saveEmailConfigAction({
        purposeKey: config.purposeKey,
        accountName,
        senderName,
        senderEmail,
        smtpHost,
        smtpPort: Number(smtpPort),
        smtpUsername,
        smtpPassword,
        encryption,
        enabled,
      });

      if (!result.ok) {
        setFieldErrors(result.fieldErrors ?? {});
        setStatusNotice({ variant: "error", text: result.error });
        return;
      }

      setSmtpPassword("");
      setStatusNotice({ variant: "success", text: result.message });
      if (result.configs) onSync(result.configs, result.channels);
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    setStatusNotice(null);
    try {
      const res = await testEmailConnectionAction(config.purposeKey);
      setStatusNotice({ variant: res.ok ? "success" : "error", text: res.message });
      if (res.configs) onSync(res.configs);
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSendTestEmail() {
    if (!testRecipient.trim()) {
      setStatusNotice({ variant: "error", text: "Enter a recipient email address for the test email." });
      return;
    }
    setSendingTest(true);
    setStatusNotice(null);
    try {
      const res = await sendTestEmailAction(config.purposeKey, testRecipient.trim());
      setStatusNotice({ variant: res.ok ? "success" : "error", text: res.message });
      if (res.configs) onSync(res.configs);
    } finally {
      setSendingTest(false);
    }
  }

  const slotTone = !config.configured
    ? "neutral"
    : !config.enabled
      ? "warning"
      : config.lastTestOk === false
        ? "danger"
        : "success";

  const slotLabel = !config.configured
    ? "Not configured"
    : !config.enabled
      ? "Disabled"
      : config.lastTestOk === true
        ? "Active & Verified"
        : config.lastTestOk === false
          ? "Last test failed"
          : "Active";

  return (
    <Card className="gap-0 py-0" data-smtp-slot={config.purposeKey}>
      <CardHeader className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-base">{config.title}</CardTitle>
            <ToneBadge tone={slotTone}>{slotLabel}</ToneBadge>
          </div>
          <CardDescription>{config.subtitle}</CardDescription>
          <p className="text-xs font-medium text-primary">{config.routesSummary}</p>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <Label htmlFor={`${baseId}-enabled`} className="text-xs font-medium text-fg-muted">
            {enabled ? "Enabled" : "Disabled"}
          </Label>
          <Switch
            id={`${baseId}-enabled`}
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={`Enable ${config.title}`}
          />
        </div>
      </CardHeader>

      <CardContent className="space-y-4 p-5">
        {statusNotice ? (
          <Notice variant={statusNotice.variant} onDismiss={() => setStatusNotice(null)}>
            {statusNotice.text}
          </Notice>
        ) : null}

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field htmlFor={`${baseId}-account`} label="Account Name" error={fieldErrors.accountName} required>
              <Input
                id={`${baseId}-account`}
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder={config.title}
              />
            </Field>

            <Field htmlFor={`${baseId}-sender-name`} label="Sender Name" error={fieldErrors.senderName} required>
              <Input
                id={`${baseId}-sender-name`}
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="Platform Notifications"
              />
            </Field>

            <Field htmlFor={`${baseId}-sender-email`} label="Sender Email Address" error={fieldErrors.senderEmail} required>
              <Input
                id={`${baseId}-sender-email`}
                type="email"
                value={senderEmail}
                onChange={(e) => setSenderEmail(e.target.value)}
                placeholder="notifications@example.com"
              />
            </Field>

            <Field htmlFor={`${baseId}-host`} label="SMTP Host" error={fieldErrors.smtpHost} required>
              <Input
                id={`${baseId}-host`}
                value={smtpHost}
                onChange={(e) => setSmtpHost(e.target.value)}
                placeholder="smtp.mailprovider.com"
              />
            </Field>

            <Field htmlFor={`${baseId}-port`} label="SMTP Port" error={fieldErrors.smtpPort} required>
              <Input
                id={`${baseId}-port`}
                type="number"
                min={1}
                max={65535}
                value={smtpPort}
                onChange={(e) => setSmtpPort(e.target.value)}
                placeholder="587"
              />
            </Field>

            <Field htmlFor={`${baseId}-enc`} label="Encryption" error={fieldErrors.encryption} required>
              <NativeSelect
                id={`${baseId}-enc`}
                value={encryption}
                onChange={(e) => setEncryption(e.target.value as SmtpEncryptionValue)}
              >
                <option value="starttls">STARTTLS (Recommended - Port 587)</option>
                <option value="ssl">SSL (Implicit TLS - Port 465)</option>
                <option value="tls">TLS</option>
                <option value="none">None (Plain / Local Relay)</option>
              </NativeSelect>
            </Field>

            <Field htmlFor={`${baseId}-user`} label="SMTP Username" error={fieldErrors.smtpUsername} required>
              <Input
                id={`${baseId}-user`}
                value={smtpUsername}
                onChange={(e) => setSmtpUsername(e.target.value)}
                autoComplete="off"
                placeholder="smtp-user"
              />
            </Field>

            <div className="sm:col-span-2">
              <Field
                htmlFor={`${baseId}-pass`}
                label="SMTP Password"
                error={fieldErrors.smtpPassword}
                required={!config.hasPassword}
                hint={
                  config.hasPassword
                    ? "Saved password is encrypted at rest and masked. Leave blank to keep the existing password."
                    : "Encrypted with AES-256-GCM at rest and never returned to the browser."
                }
              >
                <PasswordInput
                  id={`${baseId}-pass`}
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder={config.hasPassword ? "•••••••••••• (saved, leave blank to keep)" : "Enter SMTP password"}
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={saving}>
                {saving ? <Spinner className="mr-1.5 size-4" /> : null}
                {config.configured ? "Update Configuration" : "Save Configuration"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={testingConn || !config.configured}
                onClick={handleTestConnection}
              >
                {testingConn ? <Spinner className="mr-1.5 size-4" /> : <FlaskConical aria-hidden="true" className="mr-1.5 size-4" />}
                Test Connection
              </Button>
            </div>

            {config.lastTestedAt ? (
              <div className="flex items-center gap-2 text-xs text-fg-muted">
                {config.lastTestOk ? (
                  <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <XCircle aria-hidden="true" className="size-4 shrink-0 text-destructive" />
                )}
                <span>
                  Last test ({formatTimestamp(config.lastTestedAt)}):{" "}
                  <span className={config.lastTestOk ? "text-fg" : "text-destructive"}>
                    {config.lastTestMessage}
                  </span>
                </span>
              </div>
            ) : null}
          </div>
        </form>

        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor={`${baseId}-test-recipient`} className="text-xs font-medium">
              Send Test Email via {config.title}
            </Label>
            <Input
              id={`${baseId}-test-recipient`}
              type="email"
              value={testRecipient}
              onChange={(e) => setTestRecipient(e.target.value)}
              placeholder="recipient@example.com"
            />
          </div>
          <Button
            type="button"
            variant="secondary"
            disabled={sendingTest || !config.configured}
            onClick={handleSendTestEmail}
          >
            {sendingTest ? <Spinner className="mr-1.5 size-4" /> : <Mail aria-hidden="true" className="mr-1.5 size-4" />}
            Send Test Email
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Description: Platform Owner Settings workspace for Email SMTP routing, Firebase FCM Push, and Channel controls.
 * Input: Initial server-loaded SMTP views, masked Firebase config view, and channel availability array.
 * Output: Responsive SectionedLayout containing independent SMTP cards, Push FCM form, and channel toggles.
 * Use case: /platform/settings/notifications.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function NotificationsSettingsClient({
  initialEmailConfigs,
  initialPushConfig,
  initialChannels,
}: NotificationsSettingsClientProps) {
  const pushBaseId                                    = useId();
  const [emailConfigs, setEmailConfigs]               = useState<EmailConfigurationView[]>(initialEmailConfigs);
  const [pushConfig, setPushConfig]                   = useState<PushProviderConfigView>(initialPushConfig);
  const [channels, setChannels]                       = useState<ChannelAvailability[]>(initialChannels);

  // Firebase FCM form state (private Service Account JSON is NEVER preloaded from server)
  const [pushEnabled, setPushEnabled]                 = useState(initialPushConfig.enabled);
  const [projectId, setProjectId]                     = useState(initialPushConfig.projectId);
  const [webApiKey, setWebApiKey]                     = useState(initialPushConfig.webApiKey);
  const [authDomain, setAuthDomain]                   = useState(initialPushConfig.authDomain);
  const [messagingSenderId, setMessagingSenderId]     = useState(initialPushConfig.messagingSenderId);
  const [appId, setAppId]                             = useState(initialPushConfig.appId);
  const [measurementId, setMeasurementId]             = useState(initialPushConfig.measurementId);
  const [vapidPublicKey, setVapidPublicKey]           = useState(initialPushConfig.vapidPublicKey);
  const [serviceAccountJson, setServiceAccountJson]   = useState("");
  const [showServiceAccountInput, setShowServiceInput] = useState(!initialPushConfig.hasServiceAccount);
  const [revealTypedSA, setRevealTypedSA]             = useState(false);
  const [pushErrors, setPushErrors]                   = useState<Record<string, string>>({});
  const [pushNotice, setPushNotice]                   = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const [savingPush, setSavingPush]                   = useState(false);
  const [validatingPush, setValidatingPush]           = useState(false);
  const [testPushToken, setTestPushToken]             = useState("");
  const [sendingTestPush, setSendingTestPush]         = useState(false);

  const [channelNotice, setChannelNotice]             = useState<{ variant: "success" | "error"; text: string } | null>(null);
  const [togglingKey, setTogglingKey]                 = useState<string | null>(null);

  function syncEmailResults(nextConfigs: EmailConfigurationView[], nextChannels?: ChannelAvailability[]) {
    setEmailConfigs(nextConfigs);
    if (nextChannels) setChannels(nextChannels);
  }

  async function handleSavePush(event: React.FormEvent) {
    event.preventDefault();
    setSavingPush(true);
    setPushNotice(null);
    setPushErrors({});
    try {
      const result = await savePushConfigAction({
        enabled: pushEnabled,
        projectId,
        webApiKey,
        authDomain,
        messagingSenderId,
        appId,
        measurementId,
        vapidPublicKey,
        serviceAccountJson,
      });

      if (!result.ok) {
        setPushErrors(result.fieldErrors ?? {});
        setPushNotice({ variant: "error", text: result.error });
        return;
      }

      setPushConfig(result.config);
      setServiceAccountJson("");
      setShowServiceInput(false);
      setRevealTypedSA(false);
      if (result.channels) setChannels(result.channels);
      setPushNotice({ variant: "success", text: result.message });
    } finally {
      setSavingPush(false);
    }
  }

  async function handleValidatePush() {
    setValidatingPush(true);
    setPushNotice(null);
    try {
      const res = await validatePushConfigAction();
      if (res.config) setPushConfig(res.config);
      if (res.channels) setChannels(res.channels);
      setPushNotice({ variant: res.ok ? "success" : "error", text: res.message });
    } finally {
      setValidatingPush(false);
    }
  }

  async function handleSendTestPush() {
    setSendingTestPush(true);
    setPushNotice(null);
    try {
      const res = await sendTestPushAction(testPushToken);
      setPushNotice({ variant: res.ok ? "success" : "error", text: res.message });
    } finally {
      setSendingTestPush(false);
    }
  }

  async function handleToggleChannel(channelKey: string, enabled: boolean) {
    setTogglingKey(channelKey);
    setChannelNotice(null);
    try {
      const res = await toggleChannelAction(channelKey, enabled);
      if (!res.ok) {
        setChannelNotice({ variant: "error", text: res.error ?? "Could not update channel." });
        return;
      }
      if (res.channels) setChannels(res.channels);
      setChannelNotice({ variant: "success", text: "Channel availability updated." });
    } finally {
      setTogglingKey(null);
    }
  }

  const pushTone =
    pushConfig.status === "valid"
      ? "success"
      : pushConfig.status === "invalid"
        ? "danger"
        : pushConfig.status === "disabled"
          ? "warning"
          : "neutral";

  return (
    <SectionedLayout items={MENU_ITEMS} variant="sidebar" label="Settings Sections">
      <div className="space-y-8">
        <FormSection
          id="email-config"
          icon="mail"
          title="Email Configuration"
          description="Configure exactly three purpose-routed single-account SMTP profiles. Backup Email acts as the mandatory centralized fallback whenever Notification Email or Support Email fails."
        >
          <div className="space-y-5">
            {emailConfigs.map((config) => (
              <SmtpSlotCard key={config.purposeKey} config={config} onSync={syncEmailResults} />
            ))}
          </div>
        </FormSection>

        <FormSection
          id="push-config"
          icon="bell-ring"
          title="Push Notification Configuration"
          description="Configure Firebase Cloud Messaging (FCM) Web Push credentials. Private Service Account credentials are encrypted at rest and never exposed to browsers."
          action={
            <div className="flex items-center gap-2">
              <ToneBadge tone={pushTone}>
                {pushConfig.status === "valid"
                  ? "Configured"
                  : pushConfig.status === "invalid"
                    ? "Validation Failed"
                    : pushConfig.status === "disabled"
                      ? "Disabled"
                      : "Unconfigured"}
              </ToneBadge>
              <Switch
                id={`${pushBaseId}-enabled`}
                checked={pushEnabled}
                onCheckedChange={setPushEnabled}
                aria-label="Enable Firebase FCM Push Notification provider"
              />
            </div>
          }
        >
          <div className="space-y-5">
            {pushNotice ? (
              <Notice variant={pushNotice.variant} onDismiss={() => setPushNotice(null)}>
                {pushNotice.text}
              </Notice>
            ) : null}

            <form onSubmit={handleSavePush} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <Field htmlFor={`${pushBaseId}-project`} label="Firebase Project ID" error={pushErrors.projectId} required>
                  <Input
                    id={`${pushBaseId}-project`}
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    placeholder="my-saas-project"
                  />
                </Field>

                <Field htmlFor={`${pushBaseId}-apikey`} label="Web API Key" error={pushErrors.webApiKey} required>
                  <Input
                    id={`${pushBaseId}-apikey`}
                    value={webApiKey}
                    onChange={(e) => setWebApiKey(e.target.value)}
                    placeholder="AIzaSy..."
                  />
                </Field>

                <Field htmlFor={`${pushBaseId}-authdomain`} label="Auth Domain" error={pushErrors.authDomain}>
                  <Input
                    id={`${pushBaseId}-authdomain`}
                    value={authDomain}
                    onChange={(e) => setAuthDomain(e.target.value)}
                    placeholder="my-saas-project.firebaseapp.com"
                  />
                </Field>

                <Field
                  htmlFor={`${pushBaseId}-senderid`}
                  label="Messaging Sender ID"
                  error={pushErrors.messagingSenderId}
                  required
                >
                  <Input
                    id={`${pushBaseId}-senderid`}
                    value={messagingSenderId}
                    onChange={(e) => setMessagingSenderId(e.target.value)}
                    placeholder="123456789012"
                  />
                </Field>

                <Field htmlFor={`${pushBaseId}-appid`} label="Firebase App ID" error={pushErrors.appId} required>
                  <Input
                    id={`${pushBaseId}-appid`}
                    value={appId}
                    onChange={(e) => setAppId(e.target.value)}
                    placeholder="1:123456789012:web:abcdef123456"
                  />
                </Field>

                <Field htmlFor={`${pushBaseId}-meas`} label="Measurement ID" error={pushErrors.measurementId}>
                  <Input
                    id={`${pushBaseId}-meas`}
                    value={measurementId}
                    onChange={(e) => setMeasurementId(e.target.value)}
                    placeholder="G-XXXXXXXXXX"
                  />
                </Field>
              </div>

              <Field
                htmlFor={`${pushBaseId}-vapid`}
                label="Web Push VAPID Public Key"
                error={pushErrors.vapidPublicKey}
                required
                hint="Used by the browser Web SDK (getToken) to subscribe devices for FCM."
              >
                <Input
                  id={`${pushBaseId}-vapid`}
                  value={vapidPublicKey}
                  onChange={(e) => setVapidPublicKey(e.target.value)}
                  className="font-mono text-xs"
                  placeholder="B..."
                />
              </Field>

              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <Label className="text-sm font-medium">
                      Firebase Admin Service Account JSON
                      {!pushConfig.hasServiceAccount ? <span className="ml-1 text-destructive">*</span> : null}
                    </Label>
                    <p className="text-xs text-fg-muted">
                      Encrypted with AES-256-GCM at rest. Never exposed in frontend code or API payloads.
                    </p>
                  </div>
                  {pushConfig.hasServiceAccount ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowServiceInput((v) => !v)}
                    >
                      {showServiceAccountInput ? "Cancel Replace" : "Replace Encrypted Key"}
                    </Button>
                  ) : null}
                </div>

                {pushConfig.hasServiceAccount && !showServiceAccountInput ? (
                  <div className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-xs text-fg-muted">
                    <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      Encrypted Service Account stored on server
                      {pushConfig.serviceAccountClientEmailMasked
                        ? ` (${pushConfig.serviceAccountClientEmailMasked})`
                        : ""}
                      .
                    </span>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-fg-muted">
                        Paste the full JSON downloaded from Firebase Console → Service Accounts.
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => setRevealTypedSA((v) => !v)}
                      >
                        {revealTypedSA ? (
                          <EyeOff aria-hidden="true" className="mr-1 size-3.5" />
                        ) : (
                          <Eye aria-hidden="true" className="mr-1 size-3.5" />
                        )}
                        {revealTypedSA ? "Mask Input" : "Reveal Input"}
                      </Button>
                    </div>
                    <Textarea
                      rows={5}
                      value={serviceAccountJson}
                      onChange={(e) => setServiceAccountJson(e.target.value)}
                      placeholder='{"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----...","client_email":"..."}'
                      className={revealTypedSA ? "font-mono text-xs" : "font-mono text-xs blur-[3px] focus:blur-none"}
                    />
                    {pushErrors.serviceAccountJson ? (
                      <p className="text-xs text-destructive">{pushErrors.serviceAccountJson}</p>
                    ) : null}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" disabled={savingPush}>
                    {savingPush ? <Spinner className="mr-1.5 size-4" /> : null}
                    Save / Update Configuration
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={validatingPush || !pushConfig.hasServiceAccount}
                    onClick={handleValidatePush}
                  >
                    {validatingPush ? (
                      <Spinner className="mr-1.5 size-4" />
                    ) : (
                      <ShieldCheck aria-hidden="true" className="mr-1.5 size-4" />
                    )}
                    Validate Configuration
                  </Button>
                </div>

                {pushConfig.lastValidatedAt ? (
                  <p className="text-xs text-fg-muted">
                    Last validation ({formatTimestamp(pushConfig.lastValidatedAt)}):{" "}
                    <span className={pushConfig.lastValidationOk ? "text-fg" : "text-destructive"}>
                      {pushConfig.lastValidationMessage}
                    </span>
                  </p>
                ) : null}
              </div>
            </form>

            <div className="space-y-3 rounded-lg border border-border bg-muted/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-medium text-fg">Test Push Notification</h4>
                  <p className="text-xs text-fg-muted">
                    Subscribe this browser below or paste an explicit FCM token to verify end-to-end Firebase delivery.
                  </p>
                </div>
                <div className="min-w-48">
                  <PushOptInControl panel="platform" />
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor={`${pushBaseId}-test-token`} className="text-xs font-medium">
                    Optional Explicit FCM Registration Token
                  </Label>
                  <Input
                    id={`${pushBaseId}-test-token`}
                    value={testPushToken}
                    onChange={(e) => setTestPushToken(e.target.value)}
                    placeholder="Leave empty to push to your active registered browser(s)"
                    className="font-mono text-xs"
                  />
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={sendingTestPush || !pushConfig.hasServiceAccount || !pushEnabled}
                  onClick={handleSendTestPush}
                >
                  {sendingTestPush ? (
                    <Spinner className="mr-1.5 size-4" />
                  ) : (
                    <Smartphone aria-hidden="true" className="mr-1.5 size-4" />
                  )}
                  Send Test Push Notification
                </Button>
              </div>
            </div>
          </div>
        </FormSection>

        <FormSection
          id="channels"
          icon="layout-grid"
          title="Channel Availability"
          description="Plug & Play notification drivers operate independently. Disabling one channel never impacts other active channels or existing history."
        >
          <div className="space-y-3">
            {channelNotice ? (
              <Notice variant={channelNotice.variant} onDismiss={() => setChannelNotice(null)}>
                {channelNotice.text}
              </Notice>
            ) : null}

            <div className="divide-y divide-border rounded-lg border border-border">
              {channels.map((ch) => (
                <div key={ch.key} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-fg">{ch.displayName}</span>
                      {ch.comingSoon ? (
                        <Badge variant="outline">Coming Soon</Badge>
                      ) : ch.available ? (
                        <ToneBadge tone="success">Active</ToneBadge>
                      ) : ch.enabled ? (
                        <ToneBadge tone="warning">Needs Configuration</ToneBadge>
                      ) : (
                        <ToneBadge tone="neutral">Disabled</ToneBadge>
                      )}
                    </div>
                    {ch.reason ? <p className="text-xs text-fg-muted">{ch.reason}</p> : null}
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    <Label htmlFor={`chan-${ch.key}`} className="text-xs text-fg-muted">
                      {ch.comingSoon ? "Unavailable" : ch.enabled ? "Enabled" : "Disabled"}
                    </Label>
                    <Switch
                      id={`chan-${ch.key}`}
                      checked={ch.enabled}
                      disabled={ch.comingSoon || togglingKey === ch.key}
                      onCheckedChange={(checked) => handleToggleChannel(ch.key, checked)}
                      aria-label={`Toggle ${ch.displayName}`}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </FormSection>
      </div>
    </SectionedLayout>
  );
}
