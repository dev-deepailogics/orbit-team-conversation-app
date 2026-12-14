import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  createMailOAuthAuthorizeUrl,
  consumePendingOAuthState,
  decodeJwtPayload,
  getAvailableMailOAuthProviders,
} from "./mailOAuthService.js";

describe("mailOAuthService", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.CLIENT_URL = "http://localhost:3000";
    process.env.GOOGLE_CLIENT_ID = "test-google-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
    delete process.env.GOOGLE_REDIRECT_URI;
    delete process.env.GOOGLE_MAIL_REDIRECT_URI;
    process.env.MICROSOFT_CLIENT_ID = "test-ms-id";
    process.env.MICROSOFT_CLIENT_SECRET = "test-ms-secret";
    process.env.MICROSOFT_TENANT_ID = "common";
    delete process.env.MICROSOFT_REDIRECT_URI;
    delete process.env.MICROSOFT_MAIL_REDIRECT_URI;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("reports available OAuth providers and default callback URIs", () => {
    const providers = getAvailableMailOAuthProviders();
    assert.equal(providers.google, true);
    assert.equal(providers.microsoft, true);
    assert.equal(
      providers.googleRedirectUri,
      "http://localhost:3000/api/mail/oauth/google/callback"
    );
    assert.equal(
      providers.microsoftRedirectUri,
      "http://localhost:3000/api/mail/oauth/microsoft/callback"
    );
  });

  it("creates PKCE authorize URL for Google with offline access and mail scope", () => {
    const { url, state } = createMailOAuthAuthorizeUrl("google", "user-123");
    const parsed = new URL(url);

    assert.equal(parsed.origin + parsed.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(parsed.searchParams.get("client_id"), "test-google-id");
    assert.equal(parsed.searchParams.get("access_type"), "offline");
    assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
    assert.ok(parsed.searchParams.get("scope")?.includes("https://mail.google.com/"));

    // State can be consumed once for matching provider
    assert.equal(consumePendingOAuthState(state, "microsoft"), null);
    const { state: state2 } = createMailOAuthAuthorizeUrl("google", "user-123");
    const consumed = consumePendingOAuthState(state2, "google");
    assert.ok(consumed);
    assert.equal(consumed.userId, "user-123");
    assert.equal(consumed.provider, "google");
    // Single-use: second consume returns null
    assert.equal(consumePendingOAuthState(state2, "google"), null);
  });

  it("creates PKCE authorize URL for Microsoft with Graph Mail scopes", () => {
    const { url, state } = createMailOAuthAuthorizeUrl("microsoft", "user-456");
    const parsed = new URL(url);

    assert.equal(
      parsed.origin + parsed.pathname,
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
    );
    assert.equal(parsed.searchParams.get("client_id"), "test-ms-id");
    assert.ok(parsed.searchParams.get("scope")?.includes("Mail.ReadWrite"));
    assert.ok(parsed.searchParams.get("scope")?.includes("Mail.Send"));
    assert.ok(parsed.searchParams.get("scope")?.includes("offline_access"));

    const consumed = consumePendingOAuthState(state, "microsoft");
    assert.ok(consumed);
    assert.equal(consumed.userId, "user-456");
  });

  it("decodes JWT id_token payload cleanly", () => {
    const payload = { email: "alice@example.com", name: "Alice" };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const fakeJwt = `eyJhbGciOiJSUzI1NiJ9.${encoded}.sig`;

    const decoded = decodeJwtPayload(fakeJwt);
    assert.deepEqual(decoded, payload);
    assert.equal(decodeJwtPayload("invalid"), null);
  });
});
