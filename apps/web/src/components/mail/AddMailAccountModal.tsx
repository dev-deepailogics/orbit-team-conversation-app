"use client";

import React, { useEffect, useState } from "react";
import {
  X,
  Mail,
  CheckCircle2,
  AlertCircle,
  Settings,
  Loader2,
} from "lucide-react";
import { useMailStore } from "@/stores/mailStore";
import { api } from "@/lib/api";

const GoogleIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
    />
    <path
      fill="#34A853"
      d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 0 0 0 10.76l3.98-3.09z"
    />
    <path
      fill="#EA4335"
      d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
    />
  </svg>
);

const MicrosoftIcon = () => (
  <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true">
    <rect x="1" y="1" width="9" height="9" fill="#F25022" />
    <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
    <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
    <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
  </svg>
);

export const AddMailAccountModal: React.FC = () => {
  const {
    showAddAccountModal,
    closeAddAccount,
    fetchAccounts,
    fetchMessages,
    setActiveAccount,
  } = useMailStore();

  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [showManualSettings, setShowManualSettings] = useState(false);

  // Manual configuration inputs
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState(993);
  const [imapSecurity, setImapSecurity] = useState<"SSL" | "STARTTLS" | "NONE">("SSL");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpSecurity, setSmtpSecurity] = useState<"SSL" | "STARTTLS" | "NONE">("SSL");

  // OAuth state
  const [oauthProviders, setOauthProviders] = useState<{
    google: boolean;
    microsoft: boolean;
  }>({ google: true, microsoft: true });
  const [oauthConnecting, setOauthConnecting] = useState<
    "google" | "microsoft" | null
  >(null);

  // Status indicators
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<{
    tested: boolean;
    imapOk: boolean;
    smtpOk: boolean;
    error?: string;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Fetch available OAuth providers when modal opens
  useEffect(() => {
    if (!showAddAccountModal) return;
    setErrorMessage(null);
    setTestResult(null);
    setOauthConnecting(null);

    api
      .get("/api/mail/oauth/providers")
      .then((res) => {
        setOauthProviders({
          google: !!res.data?.google,
          microsoft: !!res.data?.microsoft,
        });
      })
      .catch(() => {
        // Keep defaults; server will return a clear error if unconfigured
      });
  }, [showAddAccountModal]);

  // Listen for OAuth completion postMessage from the popup window
  useEffect(() => {
    if (!showAddAccountModal) return;

    const handleOAuthMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== "orbit-mail-oauth") return;

      setOauthConnecting(null);

      if (data.status === "success") {
        setErrorMessage(null);
        await fetchAccounts();
        if (data.accountId) {
          setActiveAccount(data.accountId);
        }
        await fetchMessages(1);
        closeAddAccount();
      } else {
        setErrorMessage(
          data.error || "Failed to connect account via OAuth. Please try again."
        );
      }
    };

    window.addEventListener("message", handleOAuthMessage);
    return () => window.removeEventListener("message", handleOAuthMessage);
  }, [
    showAddAccountModal,
    fetchAccounts,
    fetchMessages,
    setActiveAccount,
    closeAddAccount,
  ]);

  if (!showAddAccountModal) return null;

  const handleOAuthConnect = async (provider: "google" | "microsoft") => {
    setOauthConnecting(provider);
    setErrorMessage(null);
    setTestResult(null);

    try {
      const res = await api.post(`/api/mail/oauth/${provider}/start`);
      const authUrl: string | undefined = res.data?.url;
      if (!authUrl) {
        throw new Error("Could not generate OAuth URL.");
      }

      const width = 540;
      const height = 680;
      const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
      const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);

      const popup = window.open(
        authUrl,
        `orbit-mail-oauth-${provider}`,
        `width=${width},height=${height},left=${left},top=${top},popup=yes,noopener=no`
      );

      if (!popup || popup.closed) {
        // Fallback: open in the same tab if popup was blocked
        window.location.href = authUrl;
        return;
      }

      // Reset loading spinner if the user closes the popup manually without finishing
      const pollTimer = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(pollTimer);
          setOauthConnecting((current) =>
            current === provider ? null : current
          );
        }
      }, 500);
    } catch (err: any) {
      setOauthConnecting(null);
      setErrorMessage(
        err.response?.data?.error ||
          err.message ||
          `Failed to start ${provider === "google" ? "Google" : "Microsoft"} sign-in.`
      );
    }
  };

  // Auto-fill presets on email change
  const handleEmailChange = (val: string) => {
    setEmail(val);
    const domain = val.split("@")[1]?.toLowerCase();
    if (domain === "gmail.com" || domain === "googlemail.com") {
      setImapHost("imap.gmail.com");
      setImapPort(993);
      setImapSecurity("SSL");
      setSmtpHost("smtp.gmail.com");
      setSmtpPort(465);
      setSmtpSecurity("SSL");
    } else if (
      domain === "outlook.com" ||
      domain === "hotmail.com" ||
      domain === "live.com" ||
      domain === "office365.com"
    ) {
      setImapHost("outlook.office365.com");
      setImapPort(993);
      setImapSecurity("SSL");
      setSmtpHost("smtp.office365.com");
      setSmtpPort(587);
      setSmtpSecurity("STARTTLS");
    } else if (domain === "yahoo.com" || domain === "ymail.com") {
      setImapHost("imap.mail.yahoo.com");
      setImapPort(993);
      setImapSecurity("SSL");
      setSmtpHost("smtp.mail.yahoo.com");
      setSmtpPort(465);
      setSmtpSecurity("SSL");
    } else if (domain === "zoho.com") {
      setImapHost("imappro.zoho.com");
      setImapPort(993);
      setImapSecurity("SSL");
      setSmtpHost("smtppro.zoho.com");
      setSmtpPort(465);
      setSmtpSecurity("SSL");
    }
  };

  const handleTestConnection = async () => {
    if (!email || !password) {
      setErrorMessage("Please enter both email and password / app password.");
      return;
    }

    setIsTesting(true);
    setErrorMessage(null);
    setTestResult(null);

    try {
      const res = await api.post("/api/mail/accounts/test", {
        email,
        password,
        authType: "PASSWORD",
        provider: "CUSTOM",
        imapHost: imapHost || undefined,
        imapPort: Number(imapPort),
        imapSecurity,
        smtpHost: smtpHost || undefined,
        smtpPort: Number(smtpPort),
        smtpSecurity,
      });

      setTestResult({
        tested: true,
        imapOk: res.data.imapOk,
        smtpOk: res.data.smtpOk,
        error: res.data.error,
      });
    } catch (err: any) {
      setTestResult({
        tested: true,
        imapOk: false,
        smtpOk: false,
        error: err.response?.data?.error || err.message || "Connection test failed",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      setErrorMessage("Please enter both email and password.");
      return;
    }

    setIsSaving(true);
    setErrorMessage(null);

    try {
      await api.post("/api/mail/accounts", {
        email,
        displayName: displayName || email.split("@")[0],
        password,
        authType: "PASSWORD",
        provider: "CUSTOM",
        imapHost: imapHost || undefined,
        imapPort: Number(imapPort),
        imapSecurity,
        smtpHost: smtpHost || undefined,
        smtpPort: Number(smtpPort),
        smtpSecurity,
      });

      await fetchAccounts();
      closeAddAccount();
    } catch (err: any) {
      setErrorMessage(
        err.response?.data?.error ||
          err.response?.data?.message ||
          err.message ||
          "Failed to save account"
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in">
      <div
        className="w-full max-w-lg max-h-[90vh] rounded-2xl border flex flex-col shadow-2xl overflow-hidden"
        style={{
          backgroundColor: "var(--theme-bg-surface)",
          borderColor: "var(--theme-border)",
        }}
      >
        {/* Header */}
        <div
          className="px-6 py-4 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: "var(--theme-border)" }}
        >
          <div className="flex items-center gap-2">
            <Mail className="text-blue-400" size={18} />
            <h3 className="font-bold text-sm text-[var(--theme-text)]">
              Connect Email Account
            </h3>
          </div>
          <button
            onClick={closeAddAccount}
            className="p-1 rounded-lg hover:bg-[var(--theme-fill-hover)] text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSave} className="p-6 space-y-4 overflow-y-auto">
          {errorMessage && (
            <div className="p-3 bg-red-500/10 border border-red-500/20 rounded-xl text-xs text-red-400 flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* 1-Click OAuth Providers (No App Password Required) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--theme-text)]">
                Quick Sign-In (No App Password Needed)
              </span>
              <span className="text-[10px] text-[var(--theme-text-muted)]">
                OAuth 2.0
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleOAuthConnect("google")}
                disabled={oauthConnecting !== null || !oauthProviders.google}
                title={
                  !oauthProviders.google
                    ? "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server to enable Google OAuth"
                    : "Connect Gmail or Google Workspace with 1 click"
                }
                className="flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-bg-app)] hover:bg-[var(--theme-fill-hover)] text-xs font-semibold text-[var(--theme-text)] transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {oauthConnecting === "google" ? (
                  <Loader2 size={15} className="animate-spin text-blue-400" />
                ) : (
                  <GoogleIcon />
                )}
                <span>
                  {oauthConnecting === "google"
                    ? "Connecting..."
                    : "Connect with Google"}
                </span>
              </button>

              <button
                type="button"
                onClick={() => handleOAuthConnect("microsoft")}
                disabled={oauthConnecting !== null || !oauthProviders.microsoft}
                title={
                  !oauthProviders.microsoft
                    ? "Set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET on the server to enable Microsoft OAuth"
                    : "Connect Outlook, Hotmail, or Microsoft 365 with 1 click"
                }
                className="flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-bg-app)] hover:bg-[var(--theme-fill-hover)] text-xs font-semibold text-[var(--theme-text)] transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {oauthConnecting === "microsoft" ? (
                  <Loader2 size={15} className="animate-spin text-blue-400" />
                ) : (
                  <MicrosoftIcon />
                )}
                <span>
                  {oauthConnecting === "microsoft"
                    ? "Connecting..."
                    : "Connect with Microsoft"}
                </span>
              </button>
            </div>

            {(!oauthProviders.google || !oauthProviders.microsoft) && (
              <p className="text-[10px] text-[var(--theme-text-muted)]">
                {!oauthProviders.microsoft && !oauthProviders.google
                  ? "Configure GOOGLE_CLIENT_ID / MICROSOFT_CLIENT_ID in your server .env to enable 1-click OAuth."
                  : !oauthProviders.microsoft
                  ? "Configure MICROSOFT_CLIENT_ID & MICROSOFT_CLIENT_SECRET in server .env to enable Microsoft OAuth."
                  : "Configure GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in server .env to enable Google OAuth."}
              </p>
            )}
          </div>

          {/* Divider */}
          <div className="relative flex items-center py-1">
            <div className="grow border-t border-[var(--theme-border)]" />
            <span className="shrink-0 mx-3 text-[10px] uppercase tracking-wider font-medium text-[var(--theme-text-muted)]">
              or connect manually (IMAP / SMTP)
            </span>
            <div className="grow border-t border-[var(--theme-border)]" />
          </div>

          {testResult?.tested && (
            <div
              className={`p-3 rounded-xl border text-xs flex items-start gap-2 ${
                testResult.imapOk && testResult.smtpOk
                  ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                  : "bg-red-500/10 border-red-500/20 text-red-400"
              }`}
            >
              {testResult.imapOk && testResult.smtpOk ? (
                <>
                  <CheckCircle2 size={16} className="shrink-0 text-emerald-400 mt-0.5" />
                  <div>
                    <span className="font-bold">Connection successful!</span>
                    <p className="text-[11px] opacity-90 mt-0.5">
                      Both IMAP receiving and SMTP sending server connections verified.
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <AlertCircle size={16} className="shrink-0 text-red-400 mt-0.5" />
                  <div>
                    <span className="font-bold">Connection failed:</span>
                    <p className="text-[11px] opacity-90 mt-0.5">
                      {testResult.error || "Could not verify IMAP or SMTP server."}
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Email input */}
          <div>
            <label className="block text-xs font-semibold text-[var(--theme-text)] mb-1">
              Email Address
            </label>
            <input
              type="email"
              required
              placeholder="you@company.com or custom domain email"
              value={email}
              onChange={(e) => handleEmailChange(e.target.value)}
              className="w-full bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-xl px-3 py-2 text-xs text-[var(--theme-text)] focus:outline-hidden focus:border-blue-500"
            />
          </div>

          {/* Display Name */}
          <div>
            <label className="block text-xs font-semibold text-[var(--theme-text)] mb-1">
              Your Name (Display Name)
            </label>
            <input
              type="text"
              placeholder="e.g. Sarah Connor"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-xl px-3 py-2 text-xs text-[var(--theme-text)] focus:outline-hidden focus:border-blue-500"
            />
          </div>

          {/* Password / App Password */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-semibold text-[var(--theme-text)]">
                Password or App Password
              </label>
              <span className="text-[10px] text-[var(--theme-text-muted)]">
                Stored with AES-256-GCM encryption
              </span>
            </div>
            <input
              type="password"
              required
              placeholder="••••••••••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-xl px-3 py-2 text-xs text-[var(--theme-text)] focus:outline-hidden focus:border-blue-500"
            />
            <p className="text-[10px] text-[var(--theme-text-muted)] mt-1">
              Use for cPanel/custom domain mailboxes, or enter an App Password for Yahoo/Zoho.
            </p>
          </div>

          {/* Manual Settings Accordion */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowManualSettings(!showManualSettings)}
              className="flex items-center gap-1.5 text-xs text-blue-400 hover:underline font-medium"
            >
              <Settings size={13} />
              <span>
                {showManualSettings
                  ? "Hide server settings"
                  : "Custom server settings (IMAP / SMTP)"}
              </span>
            </button>

            {showManualSettings && (
              <div className="mt-3 p-4 rounded-xl border border-[var(--theme-border)] bg-[var(--theme-bg-app)] space-y-3 animate-in fade-in">
                <div className="text-[11px] font-bold text-[var(--theme-text)]">
                  Incoming Mail (IMAP)
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-[10px] text-[var(--theme-text-muted)] mb-0.5">
                      Host
                    </label>
                    <input
                      type="text"
                      placeholder="imap.example.com"
                      value={imapHost}
                      onChange={(e) => setImapHost(e.target.value)}
                      className="w-full bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--theme-text)]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[var(--theme-text-muted)] mb-0.5">
                      Port
                    </label>
                    <input
                      type="number"
                      value={imapPort}
                      onChange={(e) => setImapPort(Number(e.target.value))}
                      className="w-full bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--theme-text)]"
                    />
                  </div>
                </div>

                <div className="text-[11px] font-bold text-[var(--theme-text)] pt-1">
                  Outgoing Mail (SMTP)
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-[10px] text-[var(--theme-text-muted)] mb-0.5">
                      Host
                    </label>
                    <input
                      type="text"
                      placeholder="smtp.example.com"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      className="w-full bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--theme-text)]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-[var(--theme-text-muted)] mb-0.5">
                      Port
                    </label>
                    <input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value))}
                      className="w-full bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg px-2.5 py-1.5 text-xs text-[var(--theme-text)]"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="flex items-center justify-between pt-4 border-t border-[var(--theme-border)]">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={isTesting || !email || !password}
              className="px-3.5 py-2 rounded-xl text-xs font-semibold border border-[var(--theme-border)] text-[var(--theme-text)] hover:bg-[var(--theme-fill-hover)] transition disabled:opacity-50"
            >
              {isTesting ? "Testing..." : "Test Connection"}
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={closeAddAccount}
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving || !email || !password}
                className="px-5 py-2 rounded-xl text-xs font-bold transition shadow-sm hover:brightness-110 disabled:opacity-50"
                style={{
                  backgroundColor: "var(--theme-primary)",
                  color: "var(--theme-primary-text, #ffffff)",
                }}
              >
                {isSaving ? "Connecting..." : "Save Account"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
