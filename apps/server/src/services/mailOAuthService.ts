import { createHash, randomBytes } from "crypto";
import { MailAccount } from "@prisma/client";
import { prisma } from "@orbit/db";
import { decryptCredentials, encryptCredentials } from "./mailCrypto.js";

export type MailOAuthProvider = "google" | "microsoft";

export interface MailOAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  oauthProvider: MailOAuthProvider;
}

export interface MailOAuthExchangeResult {
  email: string;
  displayName: string;
  tokens: MailOAuthTokens;
}

interface PendingOAuthState {
  userId: string;
  provider: MailOAuthProvider;
  codeVerifier: string;
  expiresAt: number;
}

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const REFRESH_BUFFER_MS = 5 * 60 * 1000; // refresh 5 minutes before expiry

// Server-side PKCE state store (keeps codeVerifier out of URLs/history)
const pendingStates = new Map<string, PendingOAuthState>();

// Deduplicates concurrent token refreshes per accountId so rotated refresh tokens aren't raced
const inFlightRefreshes = new Map<string, Promise<string>>();

function cleanupExpiredStates() {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) {
      pendingStates.delete(key);
    }
  }
}

export function getClientOrigin(): string {
  return (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");
}

export function getMailOAuthConfig(provider: MailOAuthProvider) {
  const origin = getClientOrigin();

  if (provider === "google") {
    const clientId =
      process.env.GOOGLE_MAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
    const clientSecret =
      process.env.GOOGLE_MAIL_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri =
      process.env.GOOGLE_MAIL_REDIRECT_URI ||
      process.env.GOOGLE_REDIRECT_URI ||
      `${origin}/api/mail/oauth/google/callback`;

    if (!clientId || !clientSecret) return null;
    return {
      provider: "google" as const,
      clientId,
      clientSecret,
      redirectUri,
      authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
      tokenUrl: "https://oauth2.googleapis.com/token",
      scope: "openid email profile https://mail.google.com/",
    };
  }

  const clientId =
    process.env.MICROSOFT_MAIL_CLIENT_ID || process.env.MICROSOFT_CLIENT_ID;
  const clientSecret =
    process.env.MICROSOFT_MAIL_CLIENT_SECRET ||
    process.env.MICROSOFT_CLIENT_SECRET;
  const tenant =
    process.env.MICROSOFT_MAIL_TENANT_ID ||
    process.env.MICROSOFT_TENANT_ID ||
    "common";
  const redirectUri =
    process.env.MICROSOFT_MAIL_REDIRECT_URI ||
    process.env.MICROSOFT_REDIRECT_URI ||
    `${origin}/api/mail/oauth/microsoft/callback`;

  if (!clientId || !clientSecret) return null;
  return {
    provider: "microsoft" as const,
    clientId,
    clientSecret,
    tenant,
    redirectUri,
    authorizeUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scope:
      "offline_access openid email profile https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send",
  };
}

export function getAvailableMailOAuthProviders() {
  const google = getMailOAuthConfig("google");
  const microsoft = getMailOAuthConfig("microsoft");
  return {
    google: !!google,
    microsoft: !!microsoft,
    googleRedirectUri: google?.redirectUri ?? `${getClientOrigin()}/api/mail/oauth/google/callback`,
    microsoftRedirectUri:
      microsoft?.redirectUri ?? `${getClientOrigin()}/api/mail/oauth/microsoft/callback`,
  };
}

export function createMailOAuthAuthorizeUrl(
  provider: MailOAuthProvider,
  userId: string
): { url: string; state: string } {
  const config = getMailOAuthConfig(provider);
  if (!config) {
    throw new Error(
      provider === "google"
        ? "Google OAuth is not configured on the server (missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)."
        : "Microsoft OAuth is not configured on the server (missing MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET)."
    );
  }

  cleanupExpiredStates();

  const state = `mail_${provider}_${randomBytes(24).toString("base64url")}`;
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");

  pendingStates.set(state, {
    userId,
    provider,
    codeVerifier,
    expiresAt: Date.now() + STATE_TTL_MS,
  });

  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: config.scope,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  });

  if (provider === "google") {
    params.set("access_type", "offline");
    params.set("prompt", "consent select_account");
    params.set("include_granted_scopes", "true");
  } else {
    params.set("response_mode", "query");
    params.set("prompt", "select_account");
  }

  return {
    url: `${config.authorizeUrl}?${params.toString()}`,
    state,
  };
}

export function isMailOAuthState(
  state: string | undefined,
  provider: MailOAuthProvider
): boolean {
  return typeof state === "string" && state.startsWith(`mail_${provider}_`);
}

export function consumePendingOAuthState(
  state: string,
  expectedProvider: MailOAuthProvider
): PendingOAuthState | null {
  cleanupExpiredStates();
  const entry = pendingStates.get(state);
  if (!entry) return null;
  pendingStates.delete(state);
  if (entry.provider !== expectedProvider || entry.expiresAt <= Date.now()) {
    return null;
  }
  return entry;
}

export function decodeJwtPayload(token?: string): Record<string, any> | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export async function exchangeMailOAuthCode(
  provider: MailOAuthProvider,
  code: string,
  codeVerifier: string
): Promise<MailOAuthExchangeResult> {
  const config = getMailOAuthConfig(provider);
  if (!config) {
    throw new Error(`${provider} OAuth is not configured.`);
  }

  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: config.redirectUri,
    grant_type: "authorization_code",
    code_verifier: codeVerifier,
  });

  if (provider === "microsoft") {
    body.set("scope", config.scope);
  }

  const tokenRes = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const tokenData: any = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    const errMsg =
      tokenData.error_description ||
      tokenData.error ||
      `Token exchange failed (HTTP ${tokenRes.status})`;
    throw new Error(errMsg);
  }

  const expiresInSec = Number(tokenData.expires_in) || 3600;
  const expiresAt = Date.now() + expiresInSec * 1000;

  // Verify the user actually granted mail access scope on the consent screen
  const grantedScope = String(tokenData.scope || "").toLowerCase();
  if (
    provider === "google" &&
    !grantedScope.includes("https://mail.google.com")
  ) {
    throw new Error(
      "Gmail permission was not granted. Please click Connect with Google again and make sure to check the box for 'Read, compose, send, and permanently delete all your email from Gmail' on Google's consent screen."
    );
  }
  if (
    provider === "microsoft" &&
    !grantedScope.includes("mail.readwrite")
  ) {
    throw new Error(
      "Microsoft Mail (Mail.ReadWrite) permission was not granted. Please approve mail access permissions and try again."
    );
  }

  let email: string | undefined;
  let displayName: string | undefined;

  // Decode id_token claims first
  const idClaims = decodeJwtPayload(tokenData.id_token);
  if (idClaims) {
    email = idClaims.email || idClaims.preferred_username || idClaims.upn;
    displayName = idClaims.name || idClaims.given_name;
  }

  // For Google, also check userinfo endpoint if email/name wasn't in id_token
  if (provider === "google" && (!email || !displayName)) {
    try {
      const profileRes = await fetch(
        "https://www.googleapis.com/oauth2/v2/userinfo",
        {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
        }
      );
      if (profileRes.ok) {
        const profile: any = await profileRes.json();
        email = email || profile.email;
        displayName = displayName || profile.name;
      }
    } catch {
      // Fall back to id_token claims
    }
  }

  // For Microsoft, fall back to Graph /me if email/name wasn't in id_token
  if (provider === "microsoft" && (!email || !displayName)) {
    try {
      const meRes = await fetch("https://graph.microsoft.com/v1.0/me", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      if (meRes.ok) {
        const me: any = await meRes.json();
        email = email || me.mail || me.userPrincipalName;
        displayName = displayName || me.displayName;
      }
    } catch {
      // Fall back to id_token claims
    }
  }

  if (!email || !email.includes("@")) {
    throw new Error(
      `Could not determine email address from ${provider} account.`
    );
  }

  const normalizedEmail = email.toLowerCase().trim();

  return {
    email: normalizedEmail,
    displayName: (displayName || normalizedEmail.split("@")[0]).trim(),
    tokens: {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt,
      oauthProvider: provider,
    },
  };
}

function inferOAuthProvider(
  account: MailAccount,
  creds: Partial<MailOAuthTokens>
): MailOAuthProvider {
  if (creds.oauthProvider === "google" || creds.oauthProvider === "microsoft") {
    return creds.oauthProvider;
  }
  if (
    account.provider === "OUTLOOK" ||
    account.imapHost?.includes("office365") ||
    account.imapHost?.includes("outlook")
  ) {
    return "microsoft";
  }
  return "google";
}

async function refreshAccountToken(
  account: MailAccount,
  creds: MailOAuthTokens
): Promise<string> {
  const provider = inferOAuthProvider(account, creds);
  const config = getMailOAuthConfig(provider);
  if (!config) {
    throw new Error(
      `${provider} OAuth credentials are not configured on the server.`
    );
  }

  if (!creds.refreshToken) {
    await prisma.mailAccount.update({
      where: { id: account.id },
      data: {
        status: "ERROR",
        lastError: "OAuth session expired. Please reconnect your email account.",
      },
    });
    throw new Error(
      "OAuth refresh token missing. Please reconnect your email account."
    );
  }

  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  });

  if (provider === "microsoft") {
    body.set("scope", config.scope);
  }

  const res = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const errMsg =
      data.error_description ||
      data.error ||
      `Failed to refresh ${provider} OAuth token (HTTP ${res.status})`;

    await prisma.mailAccount.update({
      where: { id: account.id },
      data: {
        status: "ERROR",
        lastError: `OAuth token refresh failed: ${errMsg}. Please reconnect your account.`,
      },
    });

    throw new Error(errMsg);
  }

  const expiresInSec = Number(data.expires_in) || 3600;
  const updatedCreds: MailOAuthTokens = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || creds.refreshToken,
    expiresAt: Date.now() + expiresInSec * 1000,
    oauthProvider: provider,
  };

  await prisma.mailAccount.update({
    where: { id: account.id },
    data: {
      encryptedCredentials: encryptCredentials(updatedCreds),
      status: "ACTIVE",
      lastError: null,
    },
  });

  return updatedCreds.accessToken;
}

/**
 * Returns a guaranteed-fresh OAuth2 access token for a MailAccount,
 * automatically refreshing and persisting to DB when expired or expiring soon.
 */
export async function getFreshOAuthAccessToken(
  account: MailAccount
): Promise<string> {
  const raw = decryptCredentials<any>(account.encryptedCredentials);
  const creds: MailOAuthTokens =
    typeof raw === "object" && raw !== null
      ? raw
      : { accessToken: "", oauthProvider: "google" };

  const hasValidToken =
    !!creds.accessToken &&
    (!creds.expiresAt || Date.now() < creds.expiresAt - REFRESH_BUFFER_MS);

  if (hasValidToken) {
    return creds.accessToken;
  }

  // Deduplicate concurrent refresh calls for the same account
  const existing = inFlightRefreshes.get(account.id);
  if (existing) {
    return existing;
  }

  const refreshPromise = refreshAccountToken(account, creds).finally(() => {
    inFlightRefreshes.delete(account.id);
  });

  inFlightRefreshes.set(account.id, refreshPromise);
  return refreshPromise;
}
