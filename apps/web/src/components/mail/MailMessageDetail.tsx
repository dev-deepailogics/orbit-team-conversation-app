"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Reply,
  ReplyAll,
  Forward,
  Trash2,
  Star,
  Mail,
  MailOpen,
  Download,
  Paperclip,
  FolderInput,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  File as FileIcon,
  ExternalLink,
  Check,
  Inbox,
  Send as SendIcon,
  Archive,
  AlertOctagon,
  Folder,
  Loader2,
} from "lucide-react";
import { useMailStore } from "@/stores/mailStore";
import { api } from "@/lib/api";
import { SandboxedMailViewer } from "./SandboxedMailViewer";
import { format, formatDistanceToNow } from "date-fns";

function parseSender(raw: string): { name: string; email: string; initials: string } {
  const cleaned = (raw || "").trim();
  const match = cleaned.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  const name = match ? match[1].trim() : cleaned.split("@")[0] || "Unknown";
  const email = match ? match[2].trim() : cleaned;

  const words = name.replace(/[^a-zA-Z0-9\s]/g, " ").trim().split(/\s+/).filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0][0]}${words[1][0]}`.toUpperCase()
      : (name.slice(0, 2) || "?").toUpperCase();

  return { name, email, initials };
}

function getAttachmentBadge(mimeType: string, filename: string) {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (mimeType.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
    return {
      icon: ImageIcon,
      bg: "rgba(13, 148, 136, 0.12)",
      color: "#0d9488",
      label: ext.toUpperCase() || "IMG",
      previewable: true,
    };
  }
  if (mimeType.includes("pdf") || ext === "pdf") {
    return {
      icon: FileText,
      bg: "rgba(239, 68, 68, 0.12)",
      color: "#ef4444",
      label: "PDF",
      previewable: true,
    };
  }
  if (["doc", "docx", "txt", "md", "rtf"].includes(ext) || mimeType.includes("text")) {
    return {
      icon: FileText,
      bg: "rgba(59, 130, 246, 0.12)",
      color: "#3b82f6",
      label: ext.toUpperCase() || "DOC",
      previewable: false,
    };
  }
  return {
    icon: FileIcon,
    bg: "rgba(100, 116, 139, 0.12)",
    color: "#64748b",
    label: ext.slice(0, 4).toUpperCase() || "FILE",
    previewable: false,
  };
}

function getFolderIcon(specialUse?: string) {
  switch (specialUse) {
    case "INBOX":
      return Inbox;
    case "SENT":
      return SendIcon;
    case "ARCHIVE":
      return Archive;
    case "SPAM":
      return AlertOctagon;
    case "TRASH":
      return Trash2;
    default:
      return Folder;
  }
}

export const MailMessageDetail: React.FC = () => {
  const {
    selectedMessage,
    folders,
    isLoadingDetail,
    toggleStar,
    toggleRead,
    deleteMessage,
    moveMessage,
    openCompose,
  } = useMailStore();

  const [showDetails, setShowDetails] = useState(false);
  const [showMoveMenu, setShowMoveMenu] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const moveMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setShowDetails(false);
    setShowMoveMenu(false);
  }, [selectedMessage?.id]);

  useEffect(() => {
    if (!showMoveMenu) return;
    const onClickOutside = (e: MouseEvent) => {
      if (moveMenuRef.current && !moveMenuRef.current.contains(e.target as Node)) {
        setShowMoveMenu(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [showMoveMenu]);

  if (isLoadingDetail) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center h-full text-xs text-[var(--theme-text-muted)]"
        style={{ backgroundColor: "var(--theme-bg-surface)" }}
      >
        <div
          className="w-7 h-7 border-2 border-t-transparent rounded-full animate-spin mb-3"
          style={{ borderColor: "var(--theme-primary)", borderTopColor: "transparent" }}
        />
        <span>Loading message...</span>
      </div>
    );
  }

  if (!selectedMessage) {
    return (
      <div
        className="flex-1 flex flex-col items-center justify-center h-full text-xs text-[var(--theme-text-muted)] p-8 text-center"
        style={{ backgroundColor: "var(--theme-bg-surface)" }}
      >
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center mb-4 border"
          style={{
            backgroundColor: "var(--theme-bg-app)",
            borderColor: "var(--theme-border)",
          }}
        >
          <Mail size={28} className="opacity-45 text-[var(--theme-text)]" />
        </div>
        <span className="font-semibold text-sm mb-1 text-[var(--theme-text)]">
          No conversation selected
        </span>
        <span className="max-w-xs leading-relaxed">
          Choose an email from your list to read its contents, preview attachments, or send a reply.
        </span>
      </div>
    );
  }

  const sender = parseSender(selectedMessage.from);
  const msgDate = new Date(selectedMessage.date);
  const toFormatted = (selectedMessage.to || [])
    .map((t: any) => (typeof t === "string" ? t : t.name ? `${t.name} <${t.address}>` : t.address))
    .filter(Boolean);
  const ccFormatted = (selectedMessage.cc || [])
    .map((c: any) => (typeof c === "string" ? c : c.name ? `${c.name} <${c.address}>` : c.address))
    .filter(Boolean);

  const handleReply = () => {
    openCompose({
      accountId: selectedMessage.accountId,
      to: [{ address: sender.email }],
      subject: selectedMessage.subject.startsWith("Re:")
        ? selectedMessage.subject
        : `Re: ${selectedMessage.subject}`,
      replyToMessageId: selectedMessage.id,
      inReplyTo: selectedMessage.messageId,
      references: selectedMessage.references
        ? `${selectedMessage.references} ${selectedMessage.messageId}`
        : selectedMessage.messageId,
      bodyHtml: `<br /><br /><blockquote>On ${format(msgDate, "PPP 'at' p")}, ${selectedMessage.from} wrote:<br />${selectedMessage.bodyHtml || selectedMessage.bodyText || ""}</blockquote>`,
    });
  };

  const handleReplyAll = () => {
    const toRecipients = [{ address: sender.email }];
    const ccRecipients = (selectedMessage.to || []).filter(
      (r: any) => (r.address || r) !== selectedMessage.accountEmail
    );

    openCompose({
      accountId: selectedMessage.accountId,
      to: toRecipients,
      cc: ccRecipients,
      subject: selectedMessage.subject.startsWith("Re:")
        ? selectedMessage.subject
        : `Re: ${selectedMessage.subject}`,
      replyToMessageId: selectedMessage.id,
      inReplyTo: selectedMessage.messageId,
      references: selectedMessage.references
        ? `${selectedMessage.references} ${selectedMessage.messageId}`
        : selectedMessage.messageId,
      bodyHtml: `<br /><br /><blockquote>On ${format(msgDate, "PPP 'at' p")}, ${selectedMessage.from} wrote:<br />${selectedMessage.bodyHtml || selectedMessage.bodyText || ""}</blockquote>`,
    });
  };

  const handleForward = () => {
    openCompose({
      accountId: selectedMessage.accountId,
      subject: selectedMessage.subject.startsWith("Fwd:")
        ? selectedMessage.subject
        : `Fwd: ${selectedMessage.subject}`,
      bodyHtml: `<br /><br />---------- Forwarded message ---------<br />From: ${selectedMessage.from}<br />Date: ${format(msgDate, "PPP 'at' p")}<br />Subject: ${selectedMessage.subject}<br />To: ${toFormatted.join(", ")}<br /><br />${selectedMessage.bodyHtml || selectedMessage.bodyText || ""}`,
      forwardedAttachments: (selectedMessage.attachments || []).map((att) => ({
        id: att.id,
        filename: att.filename,
        mimeType: att.mimeType,
        size: att.size,
      })),
    });
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const fetchAttachmentBlob = async (att: { id: string; mimeType?: string }) => {
    const res = await api.get(`/api/mail/attachments/${att.id}/download`, {
      responseType: "blob",
    });
    return new Blob([res.data], {
      type:
        att.mimeType ||
        (typeof res.headers["content-type"] === "string"
          ? res.headers["content-type"]
          : "application/octet-stream"),
    });
  };

  const handleDownloadAttachment = async (att: {
    id: string;
    filename: string;
    mimeType?: string;
  }) => {
    setDownloadingId(att.id);
    try {
      const blob = await fetchAttachmentBlob(att);
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = att.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(blobUrl);
    } catch (err) {
      console.error("Failed to download attachment:", err);
    } finally {
      setDownloadingId(null);
    }
  };

  const handlePreviewAttachment = async (att: {
    id: string;
    filename: string;
    mimeType?: string;
  }) => {
    setDownloadingId(att.id);
    try {
      const blob = await fetchAttachmentBlob(att);
      const blobUrl = window.URL.createObjectURL(blob);
      window.open(blobUrl, "_blank", "noopener,noreferrer");
    } catch (err) {
      console.error("Failed to preview attachment:", err);
    } finally {
      setDownloadingId(null);
    }
  };

  // Folders available to move to in this account
  const accountFolders = folders.filter(
    (f) => f.accountId === selectedMessage.accountId && f.id !== selectedMessage.folderId
  );

  const archiveFolder = accountFolders.find((f) => f.specialUse === "ARCHIVE");

  return (
    <div
      className="flex-1 flex flex-col h-full overflow-hidden select-text"
      style={{ backgroundColor: "var(--theme-bg-app)" }}
    >
      {/* Top Action Bar */}
      <div
        className="px-6 py-2.5 border-b flex items-center justify-between shrink-0"
        style={{
          borderColor: "var(--theme-border)",
          backgroundColor: "var(--theme-bg-surface)",
        }}
      >
        {/* Left: Primary Reply Controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={handleReply}
            title="Reply"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: "var(--theme-text)" }}
          >
            <Reply size={14} style={{ color: "var(--theme-primary)" }} />
            <span>Reply</span>
          </button>

          <button
            onClick={handleReplyAll}
            title="Reply all"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: "var(--theme-text-muted)" }}
          >
            <ReplyAll size={14} />
            <span>Reply all</span>
          </button>

          <button
            onClick={handleForward}
            title="Forward"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition hover:bg-[var(--theme-fill-hover)]"
            style={{ color: "var(--theme-text-muted)" }}
          >
            <Forward size={14} />
            <span>Forward</span>
          </button>
        </div>

        {/* Right: Organization & Message State Actions */}
        <div className="flex items-center gap-1">
          {archiveFolder && (
            <button
              onClick={() => moveMessage(selectedMessage.id, archiveFolder.id)}
              title="Archive"
              className="p-2 rounded-lg transition hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
            >
              <Archive size={15} />
            </button>
          )}

          {/* Custom Move-to Dropdown */}
          {accountFolders.length > 0 && (
            <div className="relative" ref={moveMenuRef}>
              <button
                type="button"
                onClick={() => setShowMoveMenu((v) => !v)}
                title="Move to folder"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${
                  showMoveMenu
                    ? "bg-[var(--theme-fill-hover)] text-[var(--theme-text)]"
                    : "text-[var(--theme-text-muted)] hover:bg-[var(--theme-fill-hover)] hover:text-[var(--theme-text)]"
                }`}
              >
                <FolderInput size={14} />
                <span className="hidden sm:inline">Move</span>
                <ChevronDown size={12} />
              </button>

              {showMoveMenu && (
                <div
                  className="absolute right-0 mt-1.5 w-48 py-1.5 rounded-xl border shadow-xl z-40"
                  style={{
                    backgroundColor: "var(--theme-bg-surface)",
                    borderColor: "var(--theme-border)",
                  }}
                >
                  <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--theme-text-muted)]">
                    Move to folder
                  </div>
                  <div className="max-h-56 overflow-y-auto">
                    {accountFolders.map((f) => {
                      const Icon = getFolderIcon(f.specialUse);
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            moveMessage(selectedMessage.id, f.id);
                            setShowMoveMenu(false);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text)] transition"
                        >
                          <Icon size={13} className="text-[var(--theme-text-muted)] shrink-0" />
                          <span className="truncate">{f.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="w-px h-4 bg-[var(--theme-border)] mx-1" />

          <button
            onClick={() => toggleStar(selectedMessage.id, !selectedMessage.isStarred)}
            title={selectedMessage.isStarred ? "Remove star" : "Star message"}
            className={`p-2 rounded-lg transition hover:bg-[var(--theme-fill-hover)] ${
              selectedMessage.isStarred
                ? "text-amber-500"
                : "text-[var(--theme-text-muted)] hover:text-amber-500"
            }`}
          >
            <Star
              size={15}
              fill={selectedMessage.isStarred ? "currentColor" : "none"}
            />
          </button>

          <button
            onClick={() => toggleRead(selectedMessage.id, !selectedMessage.isRead)}
            title={selectedMessage.isRead ? "Mark as unread" : "Mark as read"}
            className="p-2 rounded-lg transition hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
          >
            {selectedMessage.isRead ? <Mail size={15} /> : <MailOpen size={15} />}
          </button>

          <button
            onClick={() => deleteMessage(selectedMessage.id)}
            title="Delete message"
            className="p-2 rounded-lg transition hover:bg-red-500/10 text-[var(--theme-text-muted)] hover:text-red-500"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {/* Main Reading Canvas */}
      <div className="flex-1 overflow-y-auto px-5 py-5 flex flex-col gap-4">
        {/* Elevated Email Card */}
        <div
          className="flex-1 flex flex-col rounded-2xl border shadow-xs overflow-hidden min-h-[420px]"
          style={{
            backgroundColor: "var(--theme-bg-surface)",
            borderColor: "var(--theme-border)",
          }}
        >
          {/* Subject & Account Row */}
          <div
            className="px-6 pt-5 pb-4 border-b flex flex-col gap-3.5 shrink-0"
            style={{ borderColor: "var(--theme-border)" }}
          >
            <div className="flex items-start justify-between gap-4">
              <h1 className="text-lg font-bold tracking-tight text-[var(--theme-text)] leading-snug break-words">
                {selectedMessage.subject || "(No subject)"}
              </h1>

              {selectedMessage.accountEmail && (
                <span
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full border shrink-0"
                  style={{
                    borderColor: "var(--theme-border)",
                    backgroundColor: "var(--theme-bg-app)",
                    color: "var(--theme-text-muted)",
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: "var(--theme-primary)" }}
                  />
                  {selectedMessage.accountEmail}
                </span>
              )}
            </div>

            {/* Sender Metadata Row */}
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className="w-10 h-10 rounded-full flex items-center justify-center font-bold text-xs shrink-0 shadow-2xs"
                  style={{
                    backgroundColor: "var(--theme-selected)",
                    color: "var(--theme-primary)",
                  }}
                >
                  {sender.initials}
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    <span className="text-sm font-semibold text-[var(--theme-text)] truncate">
                      {sender.name}
                    </span>
                    {sender.email && sender.email !== sender.name && (
                      <span className="text-xs text-[var(--theme-text-muted)] truncate">
                        &lt;{sender.email}&gt;
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 mt-0.5 text-xs text-[var(--theme-text-muted)]">
                    <span className="truncate max-w-[360px]">
                      to{" "}
                      {toFormatted.length > 0
                        ? toFormatted.join(", ")
                        : selectedMessage.accountEmail || "me"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowDetails((v) => !v)}
                      title="Show details"
                      className="inline-flex items-center p-0.5 rounded hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition shrink-0"
                    >
                      <ChevronDown
                        size={13}
                        className={`transition-transform ${showDetails ? "rotate-180" : ""}`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              {/* Timestamp */}
              <div className="text-right shrink-0">
                <div className="text-xs font-medium text-[var(--theme-text)]">
                  {format(msgDate, "MMM d, yyyy, h:mm a")}
                </div>
                <div className="text-[11px] text-[var(--theme-text-muted)] mt-0.5">
                  {formatDistanceToNow(msgDate, { addSuffix: true })}
                </div>
              </div>
            </div>

            {/* Expandable Full Header Details */}
            {showDetails && (
              <div
                className="mt-1 p-3 rounded-xl border text-xs grid grid-cols-[64px_1fr] gap-y-1.5 gap-x-3"
                style={{
                  backgroundColor: "var(--theme-bg-app)",
                  borderColor: "var(--theme-border)",
                }}
              >
                <span className="text-[var(--theme-text-muted)] font-medium text-right">
                  From:
                </span>
                <span className="text-[var(--theme-text)] break-all">
                  {selectedMessage.from}
                </span>

                <span className="text-[var(--theme-text-muted)] font-medium text-right">
                  To:
                </span>
                <span className="text-[var(--theme-text)] break-all">
                  {toFormatted.join(", ") || "—"}
                </span>

                {ccFormatted.length > 0 && (
                  <>
                    <span className="text-[var(--theme-text-muted)] font-medium text-right">
                      Cc:
                    </span>
                    <span className="text-[var(--theme-text)] break-all">
                      {ccFormatted.join(", ")}
                    </span>
                  </>
                )}

                <span className="text-[var(--theme-text-muted)] font-medium text-right">
                  Date:
                </span>
                <span className="text-[var(--theme-text)]">
                  {format(msgDate, "PPPP 'at' p")}
                </span>
              </div>
            )}
          </div>

          {/* Attachments Card Strip */}
          {selectedMessage.attachments && selectedMessage.attachments.length > 0 && (
            <div
              className="px-6 py-3 border-b shrink-0 space-y-2"
              style={{
                borderColor: "var(--theme-border)",
                backgroundColor: "var(--theme-bg-app)",
              }}
            >
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--theme-text-muted)]">
                <Paperclip size={13} />
                <span>
                  {selectedMessage.attachments.length}{" "}
                  {selectedMessage.attachments.length === 1 ? "Attachment" : "Attachments"}
                </span>
              </div>

              <div className="flex flex-wrap gap-2.5">
                {selectedMessage.attachments.map((att) => {
                  const badge = getAttachmentBadge(att.mimeType, att.filename);
                  const BadgeIcon = badge.icon;
                  const isBusy = downloadingId === att.id;

                  return (
                    <div
                      key={att.id}
                      className="group flex items-center gap-2.5 pl-2.5 pr-2 py-2 rounded-xl border transition hover:shadow-xs max-w-[280px]"
                      style={{
                        backgroundColor: "var(--theme-bg-surface)",
                        borderColor: "var(--theme-border)",
                      }}
                    >
                      <div
                        className="w-8 h-8 rounded-lg flex flex-col items-center justify-center shrink-0"
                        style={{ backgroundColor: badge.bg, color: badge.color }}
                      >
                        <BadgeIcon size={15} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div
                          className="text-xs font-semibold text-[var(--theme-text)] truncate"
                          title={att.filename}
                        >
                          {att.filename}
                        </div>
                        <div className="text-[10px] text-[var(--theme-text-muted)]">
                          {badge.label} · {formatFileSize(att.size)}
                        </div>
                      </div>

                      <div className="flex items-center gap-0.5 shrink-0">
                        {badge.previewable && (
                          <button
                            type="button"
                            onClick={() => handlePreviewAttachment(att)}
                            disabled={isBusy}
                            title="Preview in new tab"
                            className="p-1.5 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition disabled:opacity-50"
                          >
                            <ExternalLink size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDownloadAttachment(att)}
                          disabled={isBusy}
                          title="Download"
                          className="p-1.5 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-primary)] transition disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <Download size={13} />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Email Content Body */}
          <div className="flex-1 flex flex-col min-h-[260px]">
            <SandboxedMailViewer
              htmlContent={selectedMessage.bodyHtml}
              textContent={selectedMessage.bodyText}
            />
          </div>

          {/* Bottom Quick Reply Bar */}
          <div
            className="px-6 py-3.5 border-t flex flex-wrap items-center gap-2 shrink-0 pr-20"
            style={{
              borderColor: "var(--theme-border)",
              backgroundColor: "var(--theme-bg-app)",
            }}
          >
            <button
              type="button"
              onClick={handleReply}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold transition shadow-2xs hover:brightness-110"
              style={{
                backgroundColor: "var(--theme-primary)",
                color: "var(--theme-primary-text, #ffffff)",
              }}
            >
              <Reply size={14} />
              <span>Reply</span>
            </button>

            <button
              type="button"
              onClick={handleReplyAll}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold border transition hover:bg-[var(--theme-fill-hover)]"
              style={{
                borderColor: "var(--theme-border)",
                backgroundColor: "var(--theme-bg-surface)",
                color: "var(--theme-text)",
              }}
            >
              <ReplyAll size={14} />
              <span>Reply all</span>
            </button>

            <button
              type="button"
              onClick={handleForward}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-xs font-semibold border transition hover:bg-[var(--theme-fill-hover)]"
              style={{
                borderColor: "var(--theme-border)",
                backgroundColor: "var(--theme-bg-surface)",
                color: "var(--theme-text)",
              }}
            >
              <Forward size={14} />
              <span>Forward</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
