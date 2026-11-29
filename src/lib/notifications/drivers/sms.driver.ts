import "server-only";
import type {
  ChannelAvailability,
  ChannelDeliveryResult,
  NotificationChannelDriver,
} from "./contract";

/**
 * Description: Coming Soon SMS placeholder driver that enforces non-selectability and non-executability.
 * Input: None.
 * Output: NotificationChannelDriver implementation for `"sms"`.
 * Use case: Registered in ChannelRegistry for `"SMS"` (`Coming Soon`).
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export const smsChannelDriver: NotificationChannelDriver = {
  key: "sms",
  displayName: "SMS",
  supportsRetry: false,
  isComingSoon: true,

  async getAvailability(): Promise<ChannelAvailability> {
    return {
      key: "sms",
      displayName: "SMS",
      registered: true,
      enabled: false,
      configured: false,
      available: false,
      comingSoon: true,
      supportsRetry: false,
      reason: "SMS channel is Coming Soon and cannot be selected or executed yet.",
    };
  },

  async validateConfig(): Promise<{ ok: boolean; message: string }> {
    return { ok: false, message: "SMS channel is Coming Soon." };
  },

  validatePayload() {
    return { ok: false, error: "SMS channel is Coming Soon and cannot be selected." };
  },

  async sendDelivery(): Promise<ChannelDeliveryResult> {
    return {
      status: "failed",
      providerName: "sms_coming_soon",
      failureReason: "SMS channel is Coming Soon and cannot be executed.",
      errorMessage: "SMS channel is Coming Soon and cannot be executed.",
      retryable: false,
      attempts: [
        {
          providerKey: "sms_coming_soon",
          isFallback: false,
          status: "failed",
          failureReason: "SMS channel is Coming Soon and cannot be executed.",
          errorMessage: "SMS channel is Coming Soon and cannot be executed.",
        },
      ],
    };
  },
};
