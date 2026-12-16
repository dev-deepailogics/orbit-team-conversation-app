import fs from "fs/promises";
import path from "path";
import { prisma } from "@orbit/db";
import { MailAccount } from "@prisma/client";

export const MAIL_INITIAL_SYNC_MONTHS = 3;

/**
 * Returns the earliest message date to sync/store for an account:
 * 3 months prior to when the account was connected.
 *
 * Because the cutoff is anchored to `account.createdAt - 3 months`:
 * - Initial sync only fetches the last 3 months of history (never years of old mail).
 * - All future emails arriving after connecting remain >= cutoff and are always stored.
 */
export function getAccountSyncCutoffDate(
  account: Pick<MailAccount, "createdAt">
): Date {
  const base = account.createdAt ? new Date(account.createdAt) : new Date();
  const cutoff = new Date(base);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - MAIL_INITIAL_SYNC_MONTHS);
  cutoff.setUTCHours(0, 0, 0, 0);
  return cutoff;
}

/**
 * Removes any stored messages (and their attachment files on disk) for an account
 * that are older than the account's 3-month retention cutoff.
 */
export async function pruneMessagesBeforeCutoff(
  accountId: string,
  cutoffDate: Date
): Promise<number> {
  // Collect attachment file paths before deleting rows (cascade deletes attachment rows)
  const attachments = await prisma.mailAttachment.findMany({
    where: {
      message: {
        accountId,
        date: { lt: cutoffDate },
      },
    },
    select: { storagePath: true },
  });

  const result = await prisma.mailMessage.deleteMany({
    where: {
      accountId,
      date: { lt: cutoffDate },
    },
  });

  if (result.count > 0 && attachments.length > 0) {
    const dirsToCheck = new Set<string>();
    for (const att of attachments) {
      if (!att.storagePath) continue;
      await fs.unlink(att.storagePath).catch(() => {});
      dirsToCheck.add(path.dirname(att.storagePath));
    }
    // Remove now-empty per-message attachment folders
    for (const dir of dirsToCheck) {
      await fs.rmdir(dir).catch(() => {});
    }
  }

  return result.count;
}
