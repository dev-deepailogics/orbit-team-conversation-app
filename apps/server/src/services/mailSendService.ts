import fs from "fs/promises";
import path from "path";
import { prisma } from "@orbit/db";
import { SendMailAttachment, SendMailInput } from "@orbit/types";
import { createSmtpTransport } from "./mailClientFactory.js";
import { sendMicrosoftGraphMail } from "./mailGraphService.js";

const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

export async function persistSentAttachments(
  accountId: string,
  dbMessageId: string,
  attachments?: SendMailAttachment[]
): Promise<void> {
  if (!attachments || attachments.length === 0) return;

  const baseUploads =
    process.env.UPLOAD_DIR || path.resolve(process.cwd(), "uploads");
  const attDir = path.join(baseUploads, "mail", accountId, dbMessageId);
  await fs.mkdir(attDir, { recursive: true });

  for (const att of attachments) {
    if (!att.contentBase64) continue;
    const safeName = `${Date.now()}_${att.filename.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const storagePath = path.join(attDir, safeName);
    const buf = Buffer.from(att.contentBase64, "base64");
    await fs.writeFile(storagePath, buf);

    await prisma.mailAttachment.create({
      data: {
        messageId: dbMessageId,
        filename: att.filename,
        mimeType: att.mimeType || "application/octet-stream",
        size: buf.length,
        contentId: att.isInline ? att.cid || null : null,
        storagePath,
      },
    });
  }
}

/**
 * Sends an email from an account using its configured SMTP transport,
 * records it in the database under the account's SENT folder, and links threading headers.
 */
export async function sendMail(
  userId: string,
  input: SendMailInput
): Promise<{ success: boolean; messageId: string; dbMessageId: string }> {
  // Enforce account belongs to user
  const account = await prisma.mailAccount.findFirst({
    where: {
      id: input.accountId,
      userId,
    },
  });

  if (!account) {
    throw new Error("Mail account not found or access denied");
  }

  if (account.status === "DISABLED") {
    throw new Error("Mail account is disabled");
  }

  // Load any forwarded attachments directly from server disk (verified against userId)
  const forwardedAttachments: SendMailAttachment[] = [];
  if (input.forwardedAttachmentIds && input.forwardedAttachmentIds.length > 0) {
    const dbAtts = await prisma.mailAttachment.findMany({
      where: {
        id: { in: input.forwardedAttachmentIds },
        message: { account: { userId } },
      },
    });

    for (const att of dbAtts) {
      if (!att.storagePath) continue;
      try {
        const buf = await fs.readFile(att.storagePath);
        forwardedAttachments.push({
          filename: att.filename,
          mimeType: att.mimeType || "application/octet-stream",
          size: buf.length,
          contentBase64: buf.toString("base64"),
        });
      } catch (err: any) {
        console.warn(
          `Could not read forwarded attachment ${att.id} (${att.filename}):`,
          err.message
        );
      }
    }
  }

  // Hydrate any disk-staged attachments from the background queue
  const hydratedNewAttachments: SendMailAttachment[] = [];
  for (const att of input.attachments || []) {
    if (att.stagedPath && !att.contentBase64) {
      const buf = await fs.readFile(att.stagedPath);
      hydratedNewAttachments.push({
        ...att,
        size: buf.length,
        contentBase64: buf.toString("base64"),
      });
    } else if (att.contentBase64) {
      hydratedNewAttachments.push(att);
    }
  }

  // Merge forwarded attachments with newly uploaded ones and validate total size
  const attachments: SendMailAttachment[] = [
    ...forwardedAttachments,
    ...hydratedNewAttachments,
  ];
  const totalBytes = attachments.reduce(
    (sum, a) => sum + Math.floor(((a.contentBase64?.length || 0) * 3) / 4),
    0
  );
  if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
    throw new Error("Total attachment size exceeds the 25 MB limit.");
  }

  // Outlook / Microsoft 365 OAuth accounts send directly via Microsoft Graph /me/sendMail
  if (account.provider === "OUTLOOK" && account.authType === "OAUTH2") {
    return sendMicrosoftGraphMail(account, {
      ...input,
      attachments,
    });
  }

  const transporter = await createSmtpTransport(account);

  // Normalize recipients
  const normalizeRecipients = (
    recipients?: any[] | string[]
  ): string[] => {
    if (!recipients) return [];
    return recipients.map((r) => {
      if (typeof r === "string") return r.trim();
      return r.name ? `"${r.name}" <${r.address}>` : r.address;
    });
  };

  const toList = normalizeRecipients(input.to);
  const ccList = normalizeRecipients(input.cc);
  const bccList = normalizeRecipients(input.bcc);

  if (toList.length === 0 && ccList.length === 0 && bccList.length === 0) {
    throw new Error("At least one recipient is required");
  }

  const fromString = account.displayName
    ? `"${account.displayName}" <${account.email}>`
    : account.email;

  // Build threading headers if replying or forwarding
  let inReplyTo = input.inReplyTo;
  let references = input.references;

  if (input.replyToMessageId && (!inReplyTo || !references)) {
    const parentMsg = await prisma.mailMessage.findFirst({
      where: {
        id: input.replyToMessageId,
        accountId: account.id,
      },
    });

    if (parentMsg) {
      inReplyTo = parentMsg.messageId;
      references = parentMsg.references
        ? `${parentMsg.references} ${parentMsg.messageId}`
        : parentMsg.messageId;
    }
  }

  const mailOptions: any = {
    from: fromString,
    to: toList,
    cc: ccList.length > 0 ? ccList : undefined,
    bcc: bccList.length > 0 ? bccList : undefined,
    subject: input.subject || "(No Subject)",
    text: input.bodyText || "",
    html: input.bodyHtml || undefined,
    ...(attachments.length > 0
      ? {
          attachments: attachments
            .filter((att) => !!att.contentBase64)
            .map((att) => ({
              filename: att.filename,
              content: Buffer.from(att.contentBase64!, "base64"),
              contentType: att.mimeType || "application/octet-stream",
              ...(att.isInline && att.cid
                ? { cid: att.cid, contentDisposition: "inline" as const }
                : {}),
            })),
        }
      : {}),
  };

  if (inReplyTo) {
    mailOptions.inReplyTo = inReplyTo;
  }
  if (references) {
    mailOptions.references = references;
  }

  // Send email via SMTP
  const info = await transporter.sendMail(mailOptions);
  const sentMessageId = info.messageId || `<${Date.now()}.${Math.random().toString(36).slice(2)}@orbit.local>`;

  // Locate or create SENT folder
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
        name: "Sent",
        path: "Sent",
        specialUse: "SENT",
      },
    });
  }

  // Record in DB as sent message
  const toObjects = toList.map((addr) => ({ address: addr }));
  const ccObjects = ccList.map((addr) => ({ address: addr }));
  const bccObjects = bccList.map((addr) => ({ address: addr }));

  const saved = await prisma.mailMessage.create({
    data: {
      accountId: account.id,
      folderId: sentFolder.id,
      messageId: sentMessageId,
      inReplyTo,
      references,
      from: fromString,
      to: toObjects,
      cc: ccObjects,
      bcc: bccObjects,
      subject: input.subject || "(No Subject)",
      snippet: (input.bodyText || "").slice(0, 200),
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
      (err) => console.warn("Failed to save sent attachments to disk:", err.message)
    );
  }

  // If this was sent from a draft, delete the draft
  if (input.draftId) {
    await prisma.mailMessage
      .delete({
        where: { id: input.draftId },
      })
      .catch(() => {});
  }

  return {
    success: true,
    messageId: sentMessageId,
    dbMessageId: saved.id,
  };
}
