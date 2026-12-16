import fs from "fs/promises";
import path from "path";
import { prisma } from "@orbit/db";
import { MailAccount, MailFolder } from "@prisma/client";
import { MailFolderSpecialUse, SendMailInput } from "@orbit/types";
import { getFreshOAuthAccessToken } from "./mailOAuthService.js";
import { persistSentAttachments } from "./mailSendService.js";
import {
  getAccountSyncCutoffDate,
  pruneMessagesBeforeCutoff,
} from "./mailRetention.js";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
const GRAPH_PAGE_SIZE = 100;
const MAX_GRAPH_PAGES_PER_FOLDER = 20; // Safety cap (up to 2,000 messages/folder within the window)

async function syncGraphMessageAttachments(
  accessToken: string,
  accountId: string,
  dbMessageId: string,
  graphMessageId: string
): Promise<void> {
  const existingCount = await prisma.mailAttachment.count({
    where: { messageId: dbMessageId },
  });
  if (existingCount > 0) return;

  const attRes = await graphFetch(
    accessToken,
    `/me/messages/${encodeURIComponent(graphMessageId)}/attachments`
  );
  const items: any[] = Array.isArray(attRes?.value) ? attRes.value : [];
  if (items.length === 0) return;

  const baseUploads =
    process.env.UPLOAD_DIR || path.resolve(process.cwd(), "uploads");
  const attDir = path.join(baseUploads, "mail", accountId, dbMessageId);
  await fs.mkdir(attDir, { recursive: true });

  for (const item of items) {
    if (
      item["@odata.type"] !== "#microsoft.graph.fileAttachment" ||
      !item.contentBytes
    ) {
      continue;
    }

    const filename: string = item.name || "attachment";
    const mimeType: string = item.contentType || "application/octet-stream";
    const buf = Buffer.from(item.contentBytes, "base64");
    const safeName = `${Date.now()}_${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const storagePath = path.join(attDir, safeName);
    await fs.writeFile(storagePath, buf);

    await prisma.mailAttachment.create({
      data: {
        messageId: dbMessageId,
        filename,
        mimeType,
        size: buf.length,
        contentId: item.isInline ? item.contentId || null : null,
        storagePath,
      },
    });
  }
}

function mapGraphFolderSpecialUse(displayName: string): MailFolderSpecialUse {
  const n = displayName.toLowerCase().trim();
  if (n === "inbox") return "INBOX";
  if (n === "sent items" || n === "sent") return "SENT";
  if (n === "drafts") return "DRAFTS";
  if (n === "deleted items" || n === "trash") return "TRASH";
  if (n === "junk email" || n === "spam" || n === "junk") return "SPAM";
  if (n === "archive") return "ARCHIVE";
  return "CUSTOM";
}

function formatGraphAddress(emailAddress?: {
  name?: string;
  address?: string;
}): string {
  if (!emailAddress?.address) return "Unknown";
  return emailAddress.name
    ? `${emailAddress.name} <${emailAddress.address}>`
    : emailAddress.address;
}

function formatGraphRecipients(
  list?: Array<{ emailAddress?: { name?: string; address?: string } }>
): Array<{ name?: string; address: string }> {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => !!r?.emailAddress?.address)
    .map((r) => ({
      name: r.emailAddress?.name || undefined,
      address: r.emailAddress!.address!,
    }));
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function graphFetch(
  accessToken: string,
  path: string,
  init?: RequestInit
): Promise<any> {
  const url =
    path.startsWith("http://") || path.startsWith("https://")
      ? path
      : `${GRAPH_BASE}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  if (res.status === 202 || res.status === 204) {
    return null;
  }

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      data?.error?.message ||
      data?.error?.code ||
      `Microsoft Graph error (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return data;
}

/**
 * Syncs folders and recent messages for an Outlook / Microsoft 365 account
 * using Microsoft Graph REST API (works for personal & work accounts even when IMAP is disabled).
 */
export async function syncMicrosoftGraphAccount(
  account: MailAccount,
  onProgress?: (info: { status: string; progress?: number }) => void
): Promise<{ foldersSynced: number; messagesSynced: number }> {
  const accountId = account.id;

  await prisma.mailAccount.update({
    where: { id: accountId },
    data: { status: "SYNCING", lastError: null },
  });

  let foldersSyncedCount = 0;
  let totalMessagesSynced = 0;

  try {
    onProgress?.({ status: "Connecting to Microsoft Graph..." });
    const accessToken = await getFreshOAuthAccessToken(account);

    // 1. Fetch Mail Folders
    onProgress?.({ status: "Fetching Outlook folders..." });
    const foldersRes = await graphFetch(
      accessToken,
      "/me/mailFolders?$top=50"
    );
    const graphFolders: any[] = Array.isArray(foldersRes?.value)
      ? foldersRes.value
      : [];

    const existingFolders = await prisma.mailFolder.findMany({
      where: { accountId },
    });
    const folderByPath = new Map<string, MailFolder>(
      existingFolders.map((f) => [f.path, f])
    );

    const folderPairs: Array<{ graphId: string; dbFolder: MailFolder }> = [];

    for (const gf of graphFolders) {
      const displayName: string = gf.displayName || "Folder";
      const graphId: string = gf.id;
      const specialUse = mapGraphFolderSpecialUse(displayName);

      // Skip internal non-mail folders
      const lower = displayName.toLowerCase();
      if (lower === "outbox" || lower === "conversation history" || lower === "notes") {
        continue;
      }

      let dbFolder = folderByPath.get(graphId);
      if (!dbFolder) {
        // Also check if a placeholder folder with same name/specialUse already exists
        dbFolder = existingFolders.find(
          (f) => f.specialUse === specialUse && specialUse !== "CUSTOM"
        );
      }

      if (!dbFolder) {
        dbFolder = await prisma.mailFolder.create({
          data: {
            accountId,
            name: displayName,
            path: graphId,
            specialUse,
          },
        });
      } else {
        dbFolder = await prisma.mailFolder.update({
          where: { id: dbFolder.id },
          data: {
            name: displayName,
            path: graphId,
            specialUse,
          },
        });
      }

      folderPairs.push({ graphId, dbFolder });
      foldersSyncedCount++;
    }

    // Prioritize INBOX first, then SENT, SPAM, DRAFTS, ARCHIVE, TRASH, CUSTOM
    const order: Record<string, number> = {
      INBOX: 0,
      SENT: 1,
      SPAM: 2,
      DRAFTS: 3,
      ARCHIVE: 4,
      TRASH: 5,
      CUSTOM: 6,
    };
    folderPairs.sort(
      (a, b) =>
        (order[a.dbFolder.specialUse] ?? 9) -
        (order[b.dbFolder.specialUse] ?? 9)
    );

    // 2. Sync Messages per Folder (last 3 months + all future mails)
    const cutoffDate = getAccountSyncCutoffDate(account);
    let syncSinceDate = cutoffDate;
    if (account.lastSyncedAt) {
      // On incremental syncs, look back 24h from lastSyncedAt to catch flag/read updates + all new mails
      const incrementalSince = new Date(
        new Date(account.lastSyncedAt).getTime() - 24 * 60 * 60 * 1000
      );
      if (incrementalSince > cutoffDate) {
        syncSinceDate = incrementalSince;
      }
    }
    const syncSinceIso = syncSinceDate.toISOString();

    const selectFields = [
      "id",
      "internetMessageId",
      "conversationId",
      "subject",
      "bodyPreview",
      "body",
      "from",
      "toRecipients",
      "ccRecipients",
      "bccRecipients",
      "receivedDateTime",
      "isRead",
      "flag",
      "isDraft",
      "hasAttachments",
    ].join(",");

    for (const { graphId, dbFolder } of folderPairs) {
      onProgress?.({ status: `Syncing ${dbFolder.name}...` });
      try {
        let nextUrl: string | null =
          `/me/mailFolders/${encodeURIComponent(graphId)}/messages` +
          `?$filter=${encodeURIComponent(`receivedDateTime ge ${syncSinceIso}`)}` +
          `&$top=${GRAPH_PAGE_SIZE}&$orderby=receivedDateTime desc&$select=${selectFields}`;
        let pageCount = 0;

        while (nextUrl && pageCount < MAX_GRAPH_PAGES_PER_FOLDER) {
          pageCount++;
          const msgRes = await graphFetch(accessToken, nextUrl);
          const messages: any[] = Array.isArray(msgRes?.value)
            ? msgRes.value
            : [];

          for (const msg of messages) {
            const messageId: string =
              msg.internetMessageId || `<graph-${msg.id}@outlook.local>`;
            const from = formatGraphAddress(msg.from?.emailAddress);
            const to = formatGraphRecipients(msg.toRecipients);
            const cc = formatGraphRecipients(msg.ccRecipients);
            const bcc = formatGraphRecipients(msg.bccRecipients);

            const isHtml =
              String(msg.body?.contentType || "").toLowerCase() === "html";
            const rawBody: string = msg.body?.content || "";
            const bodyHtml = isHtml ? rawBody : "";
            const bodyText = isHtml
              ? stripHtmlTags(rawBody) || msg.bodyPreview || ""
              : rawBody || msg.bodyPreview || "";
            const snippet = (msg.bodyPreview || bodyText || "").slice(0, 220);

            const date = msg.receivedDateTime
              ? new Date(msg.receivedDateTime)
              : new Date();
            if (date < cutoffDate) {
              continue;
            }
            const isRead = Boolean(msg.isRead);
            const isStarred = msg.flag?.flagStatus === "flagged";
            const isDraft =
              Boolean(msg.isDraft) || dbFolder.specialUse === "DRAFTS";
            const hasAttachments = Boolean(msg.hasAttachments);

            const savedMsg = await prisma.mailMessage.upsert({
              where: {
                accountId_folderId_messageId: {
                  accountId,
                  folderId: dbFolder.id,
                  messageId,
                },
              },
              update: {
                isRead,
                isStarred,
                isDraft,
                subject: msg.subject || "(No Subject)",
                snippet,
                bodyHtml: bodyHtml || undefined,
                bodyText: bodyText || undefined,
                hasAttachments,
              },
              create: {
                accountId,
                folderId: dbFolder.id,
                messageId,
                threadId: msg.conversationId || messageId,
                from,
                to,
                cc,
                bcc,
                subject: msg.subject || "(No Subject)",
                snippet,
                bodyText,
                bodyHtml,
                date,
                isRead,
                isStarred,
                isDraft,
                hasAttachments,
                rawHeaders: { graphId: msg.id },
              },
            });

            if (hasAttachments && msg.id) {
              await syncGraphMessageAttachments(
                accessToken,
                accountId,
                savedMsg.id,
                msg.id
              ).catch((attErr: any) => {
                console.warn(
                  `[MailGraph] Could not sync attachments for ${savedMsg.id}:`,
                  attErr.message
                );
              });
            }

            totalMessagesSynced++;
          }

          nextUrl =
            typeof msgRes?.["@odata.nextLink"] === "string"
              ? msgRes["@odata.nextLink"]
              : null;
        }
      } catch (folderErr: any) {
        console.warn(
          `[MailGraph] Could not sync folder ${dbFolder.name} for ${account.email}:`,
          folderErr.message
        );
      }
    }

    // Prune any previously stored messages older than the 3-month cutoff
    await pruneMessagesBeforeCutoff(accountId, cutoffDate).catch((pruneErr: any) => {
      console.warn(
        `[MailGraph] Could not prune old messages for ${account.email}:`,
        pruneErr?.message || pruneErr
      );
    });

    await prisma.mailAccount.update({
      where: { id: accountId },
      data: {
        status: "ACTIVE",
        lastSyncedAt: new Date(),
        lastError: null,
      },
    });

    onProgress?.({
      status: `Sync complete: ${totalMessagesSynced} messages synced`,
    });

    return {
      foldersSynced: foldersSyncedCount,
      messagesSynced: totalMessagesSynced,
    };
  } catch (err: any) {
    const errorMsg = err.message || String(err);
    await prisma.mailAccount.update({
      where: { id: accountId },
      data: {
        status: "ERROR",
        lastError: errorMsg,
      },
    });
    throw err;
  }
}

/**
 * Sends an email via Microsoft Graph /me/sendMail and records it locally in the SENT folder.
 */
export async function sendMicrosoftGraphMail(
  account: MailAccount,
  input: SendMailInput
): Promise<{ success: boolean; messageId: string; dbMessageId: string }> {
  const accessToken = await getFreshOAuthAccessToken(account);

  const toRecipients = (input.to || []).map((r: any) =>
    typeof r === "string"
      ? { emailAddress: { address: r.trim() } }
      : { emailAddress: { name: r.name, address: r.address.trim() } }
  );
  const ccRecipients = (input.cc || []).map((r: any) =>
    typeof r === "string"
      ? { emailAddress: { address: r.trim() } }
      : { emailAddress: { name: r.name, address: r.address.trim() } }
  );
  const bccRecipients = (input.bcc || []).map((r: any) =>
    typeof r === "string"
      ? { emailAddress: { address: r.trim() } }
      : { emailAddress: { name: r.name, address: r.address.trim() } }
  );

  if (
    toRecipients.length === 0 &&
    ccRecipients.length === 0 &&
    bccRecipients.length === 0
  ) {
    throw new Error("At least one recipient is required");
  }

  const attachments = (input.attachments || []).filter((a) => !!a.contentBase64);
  const totalBytes = attachments.reduce(
    (sum, a) => sum + Math.floor(((a.contentBase64?.length || 0) * 3) / 4),
    0
  );

  const hasHtml = Boolean(input.bodyHtml && input.bodyHtml.trim().length > 0);
  const baseMessage: any = {
    subject: input.subject || "(No Subject)",
    body: {
      contentType: hasHtml ? "HTML" : "Text",
      content: hasHtml ? input.bodyHtml : input.bodyText || "",
    },
    toRecipients,
    ...(ccRecipients.length > 0 ? { ccRecipients } : {}),
    ...(bccRecipients.length > 0 ? { bccRecipients } : {}),
  };

  if (attachments.length === 0 || totalBytes <= 3 * 1024 * 1024) {
    // Fast path: inline /me/sendMail (up to 3 MB payload limit on Graph)
    await graphFetch(accessToken, "/me/sendMail", {
      method: "POST",
      body: JSON.stringify({
        message: {
          ...baseMessage,
          ...(attachments.length > 0
            ? {
                attachments: attachments.map((att) => ({
                  "@odata.type": "#microsoft.graph.fileAttachment",
                  name: att.filename,
                  contentType: att.mimeType || "application/octet-stream",
                  contentBytes: att.contentBase64,
                  ...(att.isInline && att.cid
                    ? { isInline: true, contentId: att.cid }
                    : {}),
                })),
              }
            : {}),
        },
        saveToSentItems: true,
      }),
    });
  } else {
    // Large attachments (> 3 MB): create Graph draft, upload each attachment, then send
    const draft = await graphFetch(accessToken, "/me/messages", {
      method: "POST",
      body: JSON.stringify(baseMessage),
    });

    for (const att of attachments) {
      const buf = Buffer.from(att.contentBase64!, "base64");
      if (buf.length <= 3 * 1024 * 1024) {
        await graphFetch(
          accessToken,
          `/me/messages/${encodeURIComponent(draft.id)}/attachments`,
          {
            method: "POST",
            body: JSON.stringify({
              "@odata.type": "#microsoft.graph.fileAttachment",
              name: att.filename,
              contentType: att.mimeType || "application/octet-stream",
              contentBytes: att.contentBase64,
              ...(att.isInline && att.cid
                ? { isInline: true, contentId: att.cid }
                : {}),
            }),
          }
        );
      } else {
        const session = await graphFetch(
          accessToken,
          `/me/messages/${encodeURIComponent(draft.id)}/attachments/createUploadSession`,
          {
            method: "POST",
            body: JSON.stringify({
              AttachmentItem: {
                attachmentType: "file",
                name: att.filename,
                size: buf.length,
                contentType: att.mimeType || "application/octet-stream",
                ...(att.isInline && att.cid
                  ? { isInline: true, contentId: att.cid }
                  : {}),
              },
            }),
          }
        );

        const chunkSize = 3 * 1024 * 1024;
        for (let start = 0; start < buf.length; start += chunkSize) {
          const end = Math.min(start + chunkSize, buf.length);
          const chunk = buf.subarray(start, end);
          const putRes = await fetch(session.uploadUrl, {
            method: "PUT",
            headers: {
              "Content-Type": "application/octet-stream",
              "Content-Length": String(chunk.length),
              "Content-Range": `bytes ${start}-${end - 1}/${buf.length}`,
            },
            body: new Uint8Array(chunk),
          });
          if (!putRes.ok) {
            throw new Error(
              `Failed to upload attachment ${att.filename} (HTTP ${putRes.status})`
            );
          }
        }
      }
    }

    await graphFetch(
      accessToken,
      `/me/messages/${encodeURIComponent(draft.id)}/send`,
      { method: "POST" }
    );
  }

  // Record locally in SENT folder
  let sentFolder = await prisma.mailFolder.findFirst({
    where: {
      accountId: account.id,
      specialUse: "SENT",
    },
  });

  if (!sentFolder) {
    sentFolder = await prisma.mailFolder.create({
      data: {
        accountId: account.id,
        name: "Sent Items",
        path: "Sent Items",
        specialUse: "SENT",
      },
    });
  }

  const sentMessageId = `<graph-sent-${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}@orbit.local>`;
  const fromString = account.displayName
    ? `${account.displayName} <${account.email}>`
    : account.email;

  const saved = await prisma.mailMessage.create({
    data: {
      accountId: account.id,
      folderId: sentFolder.id,
      messageId: sentMessageId,
      from: fromString,
      to: toRecipients.map((r) => ({
        name: r.emailAddress.name,
        address: r.emailAddress.address,
      })),
      cc: ccRecipients.map((r) => ({
        name: r.emailAddress.name,
        address: r.emailAddress.address,
      })),
      bcc: bccRecipients.map((r) => ({
        name: r.emailAddress.name,
        address: r.emailAddress.address,
      })),
      subject: input.subject || "(No Subject)",
      snippet: (input.bodyText || stripHtmlTags(input.bodyHtml || "")).slice(
        0,
        200
      ),
      bodyText: input.bodyText || "",
      bodyHtml: input.bodyHtml || "",
      date: new Date(),
      isRead: true,
      isDraft: false,
      hasAttachments: attachments.length > 0,
    },
  });

  if (attachments.length > 0) {
    await persistSentAttachments(account.id, saved.id, attachments).catch(
      (err) => console.warn("Failed to save sent Graph attachments:", err.message)
    );
  }

  if (input.draftId) {
    await prisma.mailMessage
      .delete({ where: { id: input.draftId } })
      .catch(() => {});
  }

  return {
    success: true,
    messageId: sentMessageId,
    dbMessageId: saved.id,
  };
}
