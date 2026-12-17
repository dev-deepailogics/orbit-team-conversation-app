"use client";

import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { MailFoldersSidebar } from "./MailFoldersSidebar";
import { MailMessageList } from "./MailMessageList";
import { MailMessageDetail } from "./MailMessageDetail";
import { MailComposeModal } from "./MailComposeModal";
import { AddMailAccountModal } from "./AddMailAccountModal";
import { useMailStore } from "@/stores/mailStore";
import { getSocket } from "@/lib/socket";
import { SOCKET_EVENTS } from "@orbit/types";

export const WebmailView: React.FC = () => {
  const { fetchAccounts, fetchMessages, sendStatus, setSendStatus } =
    useMailStore();
  const [oauthNotice, setOauthNotice] = useState<{
    status: "success" | "error";
    message: string;
  } | null>(null);

  // Auto-dismiss "SENT" toast after 4 seconds
  useEffect(() => {
    if (sendStatus?.status !== "SENT") return;
    const timer = window.setTimeout(() => {
      setSendStatus(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [sendStatus, setSendStatus]);

  useEffect(() => {
    // Handle fallback same-tab OAuth callback query params (when popup was blocked)
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      const oauthStatus = url.searchParams.get("mailOAuth");
      if (oauthStatus === "success" || oauthStatus === "error") {
        const oauthEmail = url.searchParams.get("mailOAuthEmail");
        const oauthError = url.searchParams.get("mailOAuthError");
        setOauthNotice(
          oauthStatus === "success"
            ? {
                status: "success",
                message: oauthEmail
                  ? `Connected ${oauthEmail} via OAuth. Syncing inbox...`
                  : "Email account connected via OAuth. Syncing inbox...",
              }
            : {
                status: "error",
                message: oauthError || "Failed to connect email account via OAuth.",
              }
        );

        url.searchParams.delete("mailOAuth");
        url.searchParams.delete("mailOAuthProvider");
        url.searchParams.delete("mailOAuthEmail");
        url.searchParams.delete("mailOAuthError");
        window.history.replaceState(null, "", url.pathname + url.search);
      }
    }

    fetchAccounts().then(() => {
      fetchMessages(1);
    });

    // Real-time socket updates for new mail, sync progress, and background send status
    try {
      const socket = getSocket();
      const onMailNew = () => {
        fetchMessages();
      };
      const onMailStatus = () => {
        fetchAccounts();
      };
      const onMailSendStatus = (payload: {
        jobId?: string;
        status: "SENDING" | "SENT" | "FAILED";
        subject?: string;
        error?: string;
      }) => {
        if (!payload?.status) return;
        setSendStatus({
          jobId: payload.jobId,
          status: payload.status,
          subject: payload.subject,
          error: payload.error,
        });
        if (payload.status === "SENT") {
          fetchMessages();
        }
      };

      socket.on(SOCKET_EVENTS.MAIL_NEW, onMailNew);
      socket.on(SOCKET_EVENTS.MAIL_SYNC_STATUS, onMailStatus);
      socket.on(SOCKET_EVENTS.MAIL_SEND_STATUS, onMailSendStatus);

      return () => {
        socket.off(SOCKET_EVENTS.MAIL_NEW, onMailNew);
        socket.off(SOCKET_EVENTS.MAIL_SYNC_STATUS, onMailStatus);
        socket.off(SOCKET_EVENTS.MAIL_SEND_STATUS, onMailSendStatus);
      };
    } catch {
      // Socket not ready
    }
  }, [fetchAccounts, fetchMessages, setSendStatus]);

  return (
    <div
      className="flex-1 flex h-full overflow-hidden w-full relative"
      style={{ backgroundColor: "var(--theme-bg-app)" }}
    >
      {/* Gmail-style Bottom-Left Background Send Toast */}
      {sendStatus && (
        <div
          className="fixed bottom-5 left-20 z-50 min-w-[240px] max-w-sm px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-2.5 text-xs animate-in fade-in slide-in-from-bottom-2"
          style={{
            backgroundColor:
              sendStatus.status === "FAILED"
                ? "#450a0a"
                : "#111827",
            borderColor:
              sendStatus.status === "FAILED"
                ? "rgba(239, 68, 68, 0.4)"
                : "rgba(255, 255, 255, 0.12)",
            color: "#f8fafc",
          }}
        >
          {sendStatus.status === "SENDING" && (
            <Loader2 size={15} className="shrink-0 animate-spin text-teal-400" />
          )}
          {sendStatus.status === "SENT" && (
            <CheckCircle2 size={15} className="shrink-0 text-emerald-400" />
          )}
          {sendStatus.status === "FAILED" && (
            <AlertCircle size={15} className="shrink-0 text-red-400" />
          )}

          <div className="flex-1 min-w-0">
            <div className="font-semibold truncate">
              {sendStatus.status === "SENDING"
                ? "Sending message..."
                : sendStatus.status === "SENT"
                ? "Message sent"
                : "Failed to send message"}
            </div>
            {sendStatus.status === "FAILED" && sendStatus.error && (
              <div className="text-[11px] text-red-200/90 mt-0.5 line-clamp-2">
                {sendStatus.error}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setSendStatus(null)}
            className="p-0.5 rounded opacity-70 hover:opacity-100 transition"
            aria-label="Dismiss"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* OAuth Status Toast */}
      {oauthNotice && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-sm px-4 py-3 rounded-xl border shadow-xl flex items-start gap-2.5 text-xs ${
            oauthNotice.status === "success"
              ? "bg-emerald-950/90 border-emerald-500/30 text-emerald-200"
              : "bg-red-950/90 border-red-500/30 text-red-200"
          }`}
        >
          {oauthNotice.status === "success" ? (
            <CheckCircle2 size={16} className="shrink-0 text-emerald-400 mt-0.5" />
          ) : (
            <AlertCircle size={16} className="shrink-0 text-red-400 mt-0.5" />
          )}
          <span className="flex-1 leading-relaxed">{oauthNotice.message}</span>
          <button
            onClick={() => setOauthNotice(null)}
            className="opacity-70 hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* 1. Folders & Accounts Sidebar */}
      <MailFoldersSidebar />

      {/* 2. Message List Pane */}
      <MailMessageList />

      {/* 3. Message Viewer / Reading Pane */}
      <MailMessageDetail />

      {/* Compose & Add Account Modals */}
      <MailComposeModal />
      <AddMailAccountModal />
    </div>
  );
};
