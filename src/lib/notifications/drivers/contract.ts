import type {
  AnnouncementStyleValue,
  ChannelKey,
  DeliveryStatusValue,
  NotificationTypeValue,
} from "../types";

export type ChannelAvailability = {
  key: ChannelKey;
  displayName: string;
  registered: boolean;
  enabled: boolean;
  configured: boolean;
  available: boolean;
  comingSoon: boolean;
  supportsRetry: boolean;
  reason: string | null;
};

export type DriverContext = {
  enabledInRegistry: boolean;
};

export type ChannelPayloadInput = {
  subject: string;
  description: string;
  notificationType: NotificationTypeValue;
  announcementStyle?: AnnouncementStyleValue | null;
  announcementPriority?: number | null;
  announcementStartAt?: Date | null;
  announcementEndAt?: Date | null;
  announcementDismissible?: boolean;
};

export type DriverAttemptOutcome = {
  providerKey: string;
  isFallback: boolean;
  status: "succeeded" | "failed";
  providerResponseId?: string | null;
  failureReason?: string | null;
  errorMessage?: string | null;
};

export type DeliveryExecutionContext = {
  notification: {
    id: string;
    subject: string;
    description: string;
    notificationType: NotificationTypeValue;
    announcementActive: boolean;
    announcementStyle: AnnouncementStyleValue | null;
    announcementPriority: number | null;
    announcementStartAt: Date | null;
    announcementEndAt: Date | null;
    announcementDismissible: boolean;
  };
  recipient: {
    id: string;
    recipientScope: "platform_owner" | "tenant_admin" | "tenant_staff" | "customer_user" | "tenant_announcement";
    tenantId: string | null;
    tenantNameSnapshot: string | null;
    userId: string;
    displayName: string;
    email: string | null;
  };
  delivery: {
    id: string;
    attemptCount: number;
    sentAt: Date | null;
    deliveredAt: Date | null;
    idempotencyKey: string;
  };
  triggerSource: "initial" | "auto_retry" | "manual_retry";
  retryRequestId: string | null;
  explicitResend: boolean;
};

export type ChannelDeliveryResult = {
  status: DeliveryStatusValue;
  providerName: string;
  providerMessageId?: string | null;
  failureReason?: string | null;
  errorMessage?: string | null;
  sentAt?: Date | null;
  deliveredAt?: Date | null;
  retryable: boolean;
  attempts: DriverAttemptOutcome[];
  events?: Array<{
    eventType: string;
    metadata?: Record<string, unknown>;
  }>;
};

/**
 * Contract implemented independently by every notification channel driver.
 * Adding, disabling, or replacing one driver never affects any other channel.
 */
export interface NotificationChannelDriver {
  readonly key: ChannelKey;
  readonly displayName: string;
  readonly supportsRetry: boolean;
  readonly isComingSoon: boolean;

  getAvailability(ctx: DriverContext): Promise<ChannelAvailability>;
  validateConfig(ctx: DriverContext): Promise<{ ok: boolean; message: string }>;
  validatePayload(input: ChannelPayloadInput): { ok: true } | { ok: false; error: string };
  sendDelivery(ctx: DeliveryExecutionContext): Promise<ChannelDeliveryResult>;
}
