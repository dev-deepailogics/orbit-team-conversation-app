import fs from "fs/promises";
import path from "path";
import { Queue, Worker, Job } from "bullmq";
import { Server as SocketIOServer } from "socket.io";
import { prisma } from "@orbit/db";
import { SOCKET_EVENTS } from "@orbit/types";
import { syncMailAccount } from "./mailSyncService.js";
import { sendMail } from "./mailSendService.js";

const REDIS_URL =
  process.env.REDIS_URL || "redis://:orbit_redis_password@localhost:6379";
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

let syncQueue: Queue | null = null;
let sendQueue: Queue | null = null;
let syncWorker: Worker | null = null;
let sendWorker: Worker | null = null;
let ioInstance: SocketIOServer | null = null;

function parseRedisConnection(urlStr: string) {
  try {
    const parsed = new URL(urlStr);
    return {
      host: parsed.hostname || "localhost",
      port: parseInt(parsed.port || "6379", 10),
      password: parsed.password || undefined,
    };
  } catch {
    return { host: "localhost", port: 6379 };
  }
}

function getStagingDir(jobKey: string): string {
  const baseUploads =
    process.env.UPLOAD_DIR || path.resolve(process.cwd(), "uploads");
  return path.join(baseUploads, "mail", "staging", jobKey);
}

async function cleanupStagingDir(stagingDir?: string) {
  if (!stagingDir) return;
  await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
}

function emitSendStatus(payload: {
  jobId: string;
  userId: string;
  status: "SENDING" | "SENT" | "FAILED";
  subject?: string;
  dbMessageId?: string;
  error?: string;
}) {
  if (ioInstance) {
    ioInstance.emit(SOCKET_EVENTS.MAIL_SEND_STATUS, payload);
  }
}

/**
 * Initializes BullMQ queues and workers for background mail operations
 */
export function initMailQueues(io?: SocketIOServer) {
  if (io) ioInstance = io;

  const connection = parseRedisConnection(REDIS_URL);

  try {
    syncQueue = new Queue("mail-sync", { connection });
    sendQueue = new Queue("mail-send", { connection });

    syncWorker = new Worker(
      "mail-sync",
      async (job: Job<{ accountId: string }>) => {
        const { accountId } = job.data;
        const res = await syncMailAccount(accountId, (info) => {
          if (ioInstance) {
            ioInstance.emit(SOCKET_EVENTS.MAIL_SYNC_STATUS, {
              accountId,
              ...info,
            });
          }
        });

        if (ioInstance) {
          ioInstance.emit(SOCKET_EVENTS.MAIL_SYNC_STATUS, {
            accountId,
            status: "IDLE",
            lastSyncedAt: new Date().toISOString(),
          });
        }
        return res;
      },
      {
        connection,
        concurrency: 3,
      }
    );

    sendWorker = new Worker(
      "mail-send",
      async (
        job: Job<{
          userId: string;
          input: any;
          stagingDir?: string;
          jobKey: string;
        }>
      ) => {
        const { userId, input, stagingDir, jobKey } = job.data;
        const res = await sendMail(userId, input);
        await cleanupStagingDir(stagingDir);
        emitSendStatus({
          jobId: String(job.id || jobKey),
          userId,
          status: "SENT",
          subject: input?.subject,
          dbMessageId: res.dbMessageId,
        });
        return res;
      },
      {
        connection,
        concurrency: 5,
      }
    );

    syncWorker.on("failed", (job, err) => {
      console.error(`Mail sync job ${job?.id} failed:`, err.message);
      if (job?.data?.accountId && ioInstance) {
        ioInstance.emit(SOCKET_EVENTS.MAIL_SYNC_STATUS, {
          accountId: job.data.accountId,
          status: "ERROR",
          error: err.message,
        });
      }
    });

    sendWorker.on("failed", async (job, err) => {
      console.error(`Mail send job ${job?.id} failed:`, err.message);
      const maxAttempts = job?.opts?.attempts || 1;
      const isFinalFailure = !job || job.attemptsMade >= maxAttempts;
      if (isFinalFailure && job?.data) {
        await cleanupStagingDir(job.data.stagingDir);
        emitSendStatus({
          jobId: String(job.id || job.data.jobKey),
          userId: job.data.userId,
          status: "FAILED",
          subject: job.data.input?.subject,
          error: err.message || "Failed to send email",
        });
      }
    });

    console.log("📨 Mail queues (BullMQ) successfully initialized with Redis");
  } catch (err: any) {
    console.warn(
      "Could not initialize Redis BullMQ queue; falling back to direct async execution:",
      err.message
    );
  }

  // Periodic sync every 4 minutes for active mail accounts
  setInterval(async () => {
    try {
      const activeAccounts = await prisma.mailAccount.findMany({
        where: { status: "ACTIVE" },
        select: { id: true },
      });

      for (const acc of activeAccounts) {
        await queueMailSync(acc.id);
      }
    } catch {
      // Quiet background failure
    }
  }, 4 * 60 * 1000);
}

/**
 * Enqueues an account sync job
 */
export async function queueMailSync(accountId: string): Promise<void> {
  if (syncQueue) {
    await syncQueue.add(
      `sync-${accountId}`,
      { accountId },
      {
        removeOnComplete: true,
        removeOnFail: 100,
        attempts: 2,
        backoff: { type: "exponential", delay: 5000 },
      }
    );
  } else {
    syncMailAccount(accountId).catch((err) => {
      console.error("Direct sync fallback error:", err.message);
    });
  }
}

/**
 * Stages any base64 attachments to disk (so Redis only stores small file paths),
 * queues delivery in the background, and returns immediately so the UI feels instant.
 */
export async function queueMailSend(userId: string, input: any): Promise<any> {
  // Fast upfront validation before returning to UI
  const hasRecipient =
    (input?.to?.length || 0) +
      (input?.cc?.length || 0) +
      (input?.bcc?.length || 0) >
    0;
  if (!hasRecipient) {
    throw new Error("At least one recipient is required");
  }

  const account = await prisma.mailAccount.findFirst({
    where: { id: input.accountId, userId },
    select: { id: true, status: true },
  });
  if (!account) {
    throw new Error("Mail account not found or access denied");
  }
  if (account.status === "DISABLED") {
    throw new Error("Mail account is disabled");
  }

  const jobKey = `send-${userId.slice(0, 8)}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;

  let stagingDir: string | undefined;
  let stagedInput = { ...input };

  // Write any newly uploaded base64 attachments to disk so Redis stays lightweight
  if (Array.isArray(input.attachments) && input.attachments.length > 0) {
    const totalBytes = input.attachments.reduce(
      (sum: number, a: any) =>
        sum + Math.floor(((a.contentBase64?.length || 0) * 3) / 4),
      0
    );
    if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      throw new Error("Total attachment size exceeds the 25 MB limit.");
    }

    stagingDir = getStagingDir(jobKey);
    await fs.mkdir(stagingDir, { recursive: true });

    const stagedAttachments = [];
    for (let i = 0; i < input.attachments.length; i++) {
      const att = input.attachments[i];
      const safeName = `${i}_${String(att.filename || "file").replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      )}`;
      const stagedPath = path.join(stagingDir, safeName);
      const buf = Buffer.from(att.contentBase64, "base64");
      await fs.writeFile(stagedPath, buf);

      stagedAttachments.push({
        filename: att.filename,
        mimeType: att.mimeType,
        size: buf.length,
        isInline: att.isInline,
        cid: att.cid,
        stagedPath,
      });
    }

    stagedInput = {
      ...input,
      attachments: stagedAttachments,
    };
  }

  if (sendQueue) {
    const job = await sendQueue.add(
      jobKey,
      { userId, input: stagedInput, stagingDir, jobKey },
      {
        removeOnComplete: true,
        removeOnFail: 50,
        attempts: 2,
        backoff: { type: "exponential", delay: 3000 },
      }
    );
    const jobId = String(job.id || jobKey);
    emitSendStatus({
      jobId,
      userId,
      status: "SENDING",
      subject: input?.subject,
    });
    return { queued: true, jobId };
  }

  // In-memory async background fallback when Redis is unavailable
  emitSendStatus({
    jobId: jobKey,
    userId,
    status: "SENDING",
    subject: input?.subject,
  });

  void sendMail(userId, stagedInput)
    .then(async (res) => {
      await cleanupStagingDir(stagingDir);
      emitSendStatus({
        jobId: jobKey,
        userId,
        status: "SENT",
        subject: input?.subject,
        dbMessageId: res.dbMessageId,
      });
    })
    .catch(async (err: any) => {
      await cleanupStagingDir(stagingDir);
      emitSendStatus({
        jobId: jobKey,
        userId,
        status: "FAILED",
        subject: input?.subject,
        error: err.message || "Failed to send email",
      });
    });

  return { queued: true, jobId: jobKey };
}
