import "server-only";
/**
 * Durable per-channel background queue powered by PostgreSQL (`notification_jobs`)
 * and Redis wakeup signals (.vibe/memory/notification-engine.md).
 *
 * Uses PostgreSQL `FOR UPDATE SKIP LOCKED` so concurrent workers/app instances
 * never pick up the same job twice, preserves jobs across restarts, supports
 * transient retry backoff, and executes independent channels without blocking
 * one another.
 */
import { randomUUID } from "node:crypto";
import { getControlDb } from "@/lib/db/control";
import { sanitizeLogMessage } from "@/lib/log-sanitizer";
import { getRedis } from "@/lib/redis";
import type { ChannelKey } from "./types";

const REDIS_CHANNEL       = "md:notifications:jobs";
const WORKER_POLL_MS      = 10_000;
const STALE_LOCK_MINUTES  = 5;
const JOB_BATCH_LIMIT     = 10;
const RETRY_BACKOFF_SECS  = [15, 60, 300] as const;

export type ClaimedJob = {
  id: string;
  notificationId: string;
  channelKey: ChannelKey;
  deliveryId: string | null;
  jobType: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
};

export type JobHandler = (job: ClaimedJob) => Promise<void>;

const globalForWorker = globalThis as typeof globalThis & {
  __notificationWorkerStarted?: boolean;
  __notificationWorkerTimer?: ReturnType<typeof setInterval>;
  __notificationDraining?: boolean;
  __notificationJobHandler?: JobHandler;
};

/**
 * Description: Register the job execution callback (called by `engine.ts` without circular imports).
 * Input: Async handler receiving a ClaimedJob.
 * Output: Nothing.
 * Use case: Separating queue mechanics from notification engine dispatch logic.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function registerNotificationJobHandler(handler: JobHandler): void {
  globalForWorker.__notificationJobHandler = handler;
}

/**
 * Description: Atomically claim due queued jobs using PostgreSQL `FOR UPDATE SKIP LOCKED`.
 * Input: Worker instance identifier and maximum batch size.
 * Output: Array of claimed ClaimedJob objects marked `processing`.
 * Use case: Concurrent-safe background job consumption.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function claimDueJobs(
  workerId: string,
  limit = JOB_BATCH_LIMIT,
): Promise<ClaimedJob[]> {
  const db = getControlDb();
  // Recover stale locks left by crashed workers before claiming fresh jobs.
  await db.$executeRaw`
    UPDATE notification_jobs
    SET status = 'queued', locked_at = NULL, locked_by = NULL, updated_at = now()
    WHERE status = 'processing'
      AND locked_at < now() - make_interval(mins => ${STALE_LOCK_MINUTES})
  `;

  const rows = await db.$queryRaw<
    Array<{
      id: string;
      notification_id: string;
      channel_key: string;
      delivery_id: string | null;
      job_type: string;
      payload: unknown;
      attempts: number;
      max_attempts: number;
    }>
  >`
    WITH next_jobs AS (
      SELECT id
      FROM notification_jobs
      WHERE status = 'queued' AND run_after <= now()
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT ${limit}
    )
    UPDATE notification_jobs j
    SET status = 'processing',
        locked_at = now(),
        locked_by = ${workerId},
        attempts = j.attempts + 1,
        updated_at = now()
    FROM next_jobs
    WHERE j.id = next_jobs.id
    RETURNING j.id, j.notification_id, j.channel_key, j.delivery_id, j.job_type, j.payload, j.attempts, j.max_attempts
  `;

  return rows.map((row) => ({
    id: row.id,
    notificationId: row.notification_id,
    channelKey: row.channel_key as ChannelKey,
    deliveryId: row.delivery_id,
    jobType: row.job_type,
    payload:
      row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {},
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  }));
}

/**
 * Description: Run one batch of claimed jobs in parallel (channel-isolated via Promise.allSettled).
 * Input: Optional worker id.
 * Output: Count of jobs processed in this batch.
 * Use case: Worker loop and deterministic test draining.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function processNextJobBatch(workerId = `worker-${randomUUID().slice(0, 8)}`): Promise<number> {
  const handler = globalForWorker.__notificationJobHandler;
  if (!handler) return 0;

  const jobs = await claimDueJobs(workerId);
  if (jobs.length === 0) return 0;

  const db = getControlDb();
  await Promise.allSettled(
    jobs.map(async (job) => {
      try {
        await handler(job);
        await db.notificationJob.update({
          where: { id: job.id },
          data: {
            status: "completed",
            lockedAt: null,
            lockedBy: null,
            completedAt: new Date(),
            lastError: null,
          },
        });
      } catch (error) {
        const message = sanitizeLogMessage(error instanceof Error ? error.message : String(error)).slice(0, 950);
        const exhausted = job.attempts >= job.maxAttempts;
        const backoffSeconds = RETRY_BACKOFF_SECS[Math.min(job.attempts - 1, RETRY_BACKOFF_SECS.length - 1)] ?? 300;
        await db.notificationJob.update({
          where: { id: job.id },
          data: {
            status: exhausted ? "dead" : "queued",
            lockedAt: null,
            lockedBy: null,
            lastError: message,
            ...(exhausted ? {} : { runAfter: new Date(Date.now() + backoffSeconds * 1000) }),
          },
        });
        console.error(`[notification-queue] job ${job.id} (${job.channelKey}) failed: ${message}`);
      }
    }),
  );

  return jobs.length;
}

/**
 * Description: Drain all currently due notification jobs sequentially until none remain due.
 * Input: Maximum loop safety limit.
 * Output: Total jobs executed.
 * Use case: Background worker pass and deterministic Vitest integration tests.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export async function drainNotificationQueue(maxIterations = 50): Promise<number> {
  if (globalForWorker.__notificationDraining) return 0;
  globalForWorker.__notificationDraining = true;
  let total = 0;
  try {
    for (let i = 0; i < maxIterations; i += 1) {
      const count = await processNextJobBatch();
      if (count === 0) break;
      total += count;
    }
  } finally {
    globalForWorker.__notificationDraining = false;
  }
  return total;
}

/**
 * Description: Wake up the background worker via Redis pub/sub and schedule an immediate async drain.
 * Input: Channel key hint (for diagnostics).
 * Output: Nothing (non-blocking).
 * Use case: Called right after committing notification or retry jobs.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function kickNotificationQueue(channelHint = "all"): void {
  if (process.env.NODE_ENV === "test") return;

  getRedis()
    .then((redis) => redis.publish(REDIS_CHANNEL, channelHint))
    .catch(() => undefined);

  queueMicrotask(() => {
    drainNotificationQueue().catch((error) => {
      console.error(
        `[notification-queue] drain error: ${sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
        )}`,
      );
    });
  });
}

/**
 * Description: Start the singleton background notification queue listener and polling fallback.
 * Input: None.
 * Output: Nothing (idempotent across Next.js hot reloads; unref'd timer does not block exit).
 * Use case: Called once in `src/instrumentation.ts` for Node.js runtime.
 * Author: Mr. Sachin Sharma
 * Created: 2026-11-29
 * Last modified: 2026-11-29
 */
export function startNotificationQueueWorker(): void {
  if (globalForWorker.__notificationWorkerStarted) return;
  globalForWorker.__notificationWorkerStarted = true;

  // Periodic safety poll for delayed backoff retries or missed pub/sub events.
  const timer = setInterval(() => {
    drainNotificationQueue().catch((error) => {
      console.error(
        `[notification-queue] poll error: ${sanitizeLogMessage(
          error instanceof Error ? error.message : String(error),
        )}`,
      );
    });
  }, WORKER_POLL_MS);
  timer.unref();
  globalForWorker.__notificationWorkerTimer = timer;

  // Immediate startup sweep for any jobs queued before a server restart.
  queueMicrotask(() => {
    drainNotificationQueue().catch(() => undefined);
  });
}
