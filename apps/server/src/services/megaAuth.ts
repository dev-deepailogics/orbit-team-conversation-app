//localhost:3000/app?view=org-controlimport { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
http: import { Storage } from "megajs";
import { prisma } from "@orbit/db";

// MEGA-side problems (not attached, session ended) must never be 401: the web client treats a 401 as
// "your Orbit session is over" and logs the user out. Same rule as GOOGLE_ERROR_STATUS.
export const MEGA_ERROR_STATUS = 409;

const USER_AGENT = "Orbit";
// megajs requests have no timeout of their own; without one a hung MEGA would leave uploads waiting forever.
const LOGIN_TIMEOUT_MS = 30_000;
const LOAD_TIMEOUT_MS = 60_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("fetch failed")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export type MegaUnavailable = {
  error: string;
  status: number;
  code: "MEGA_NOT_CONNECTED" | "MEGA_AUTH_EXPIRED" | "MEGA_UNAVAILABLE";
  requiresReconnect?: boolean;
};

export const MEGA_NOT_CONNECTED: MegaUnavailable = {
  error: "MEGA is not attached to this workspace.",
  code: "MEGA_NOT_CONNECTED",
  status: MEGA_ERROR_STATUS,
};
export const MEGA_AUTH_EXPIRED: MegaUnavailable = {
  error:
    "The MEGA sign-in for this workspace has ended. Ask a workspace admin to attach MEGA again.",
  code: "MEGA_AUTH_EXPIRED",
  requiresReconnect: true,
  status: MEGA_ERROR_STATUS,
};
const MEGA_UNAVAILABLE: MegaUnavailable = {
  error: "MEGA is not reachable right now. Please try again shortly.",
  code: "MEGA_UNAVAILABLE",
  status: 503,
};

// ---------------------------------------------------------------------------------------------
// MEGA errors arrive as Error("ESID (-15): Invalid or expired user session, ...").
// ---------------------------------------------------------------------------------------------
export const megaErrorCode = (err: unknown): string | null =>
  /^(E[A-Z]+) \(-\d+\)/.exec((err as Error | null)?.message ?? "")?.[1] ?? null;

/** The stored session no longer works: signed out elsewhere, password changed, or account blocked. */
export const isMegaSessionError = (err: unknown) =>
  ["ESID", "EBLOCKED"].includes(megaErrorCode(err) ?? "");

export type MegaLoginError = { status: number; error: string; code: string };

/** A friendly message for a failed attach (the details stay in the server log). */
export function describeLoginError(
  err: unknown,
  codeGiven: boolean,
): MegaLoginError {
  const code = megaErrorCode(err);
  const message = (err as Error | null)?.message ?? "";
  if (code === "EMFAREQUIRED") {
    return {
      status: 400,
      code: "MEGA_2FA_REQUIRED",
      error: "Enter the 6-digit code from your authenticator app.",
    };
  }
  if (codeGiven && code === "EFAILED") {
    return {
      status: 400,
      code: "MEGA_2FA_INVALID",
      error: "That two-factor code is not valid. Try a new one.",
    };
  }
  if (
    code === "ENOENT" ||
    code === "EARGS" ||
    message === "invalid credentials"
  ) {
    return {
      status: 400,
      code: "MEGA_BAD_CREDENTIALS",
      error: "Wrong MEGA email or password.",
    };
  }
  if (code === "EBLOCKED") {
    return {
      status: 400,
      code: "MEGA_ACCOUNT_BLOCKED",
      error: "This MEGA account is blocked. Check it on mega.nz.",
    };
  }
  if (
    code &&
    ["EAGAIN", "ERATELIMIT", "ETEMPUNAVAIL", "ETOOMANYCONNECTIONS"].includes(
      code,
    )
  ) {
    return {
      status: 503,
      code: "MEGA_BUSY",
      error: "MEGA is busy right now. Try again in a minute.",
    };
  }
  if (
    message === "fetch failed" ||
    message.startsWith("Server returned error")
  ) {
    return {
      status: 503,
      code: "MEGA_UNREACHABLE",
      error: "Could not reach MEGA. Please try again shortly.",
    };
  }
  return {
    status: 502,
    code: "MEGA_LOGIN_FAILED",
    error: "Could not sign in to MEGA. Please try again.",
  };
}

// ---------------------------------------------------------------------------------------------
// The stored session. Only what resuming needs is kept: the session id and the account keys (never the password,
// which is also what lets accounts with two-factor sign-in stay attached). It is sealed with AES-256-GCM under a
// key derived from JWT_SECRET, so a database dump alone can't open the account. Changing JWT_SECRET means
// attaching MEGA again.
// ---------------------------------------------------------------------------------------------
export type MegaSession = {
  email: string;
  key: string;
  sid: string;
  user: string;
  name: string;
  rsa: unknown;
};

let sealKey: Buffer | null = null;

/** Called once at startup with the resolved JWT secret. */
export function initMegaSessionKey(jwtSecret: string) {
  sealKey = Buffer.from(
    hkdfSync("sha256", jwtSecret, "orbit", "orbit-mega-session-v1", 32),
  );
}

export function sealSession(session: MegaSession): string {
  if (!sealKey) throw new Error("MEGA session key is not initialised");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey, iv);
  const body = Buffer.concat([
    cipher.update(JSON.stringify(session), "utf8"),
    cipher.final(),
  ]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === "string" ? p : p.toString("base64url")))
    .join(".");
}

/** null when the value was sealed under another key, or tampered with. */
export function openSession(sealed: string): MegaSession | null {
  if (!sealKey) return null;
  const [version, iv, tag, body, extra] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !body || extra !== undefined)
    return null;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      sealKey,
      Buffer.from(iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const json = Buffer.concat([
      decipher.update(Buffer.from(body, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    const session = JSON.parse(json);
    return typeof session?.sid === "string" && typeof session?.key === "string"
      ? session
      : null;
  } catch {
    return null;
  }
}

function resumeStorage(session: MegaSession): Storage {
  const storage = Storage.fromJSON({
    key: session.key,
    sid: session.sid,
    name: session.name,
    user: session.user,
    // No password: the session is resumed, not signed in again. keepalive off: no long-lived event connection
    // per workspace; the file tree is refreshed on demand instead (see refreshMegaTree).
    options: {
      email: session.email,
      keepalive: false,
      userAgent: USER_AGENT,
    } as any,
  });
  // Needed to read nodes other MEGA users shared into this account (else loading the tree fails).
  storage.RSAPrivateKey = session.rsa as Storage["RSAPrivateKey"];
  // Defensive: an unhandled 'error' event would crash the process.
  storage.api.on("error", (err) =>
    console.warn("MEGA API error:", err?.message),
  );
  return storage;
}

// ---------------------------------------------------------------------------------------------
// Attaching and detaching
// ---------------------------------------------------------------------------------------------

/** Signs in once with the password (and 2FA code) and returns the session to keep. The password is not kept. */
export async function loginToMega(
  email: string,
  password: string,
  secondFactorCode?: string,
): Promise<{ session: MegaSession } | MegaLoginError> {
  const storage = new Storage({
    email,
    password,
    secondFactorCode: secondFactorCode || undefined,
    keepalive: false,
    autologin: false,
    autoload: false,
    userAgent: USER_AGENT,
  });
  storage.api.on("error", () => {});
  try {
    await withTimeout(storage.login(), LOGIN_TIMEOUT_MS);
  } catch (err) {
    console.warn("MEGA sign-in failed:", (err as Error)?.message);
    return describeLoginError(err, !!secondFactorCode);
  }
  const json = storage.toJSON();
  return {
    session: {
      email: storage.email,
      key: json.key,
      sid: json.sid,
      user: json.user,
      name: json.name,
      rsa: storage.RSAPrivateKey,
    },
  };
}

/** Ends a stored session at MEGA, so the kept keys are useless even from an old backup. Best effort. */
async function endSession(sealed: string) {
  const session = openSession(sealed);
  if (!session) return;
  await resumeStorage(session)
    .api.request({ a: "sml" } as any)
    .catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// Where the attachment is kept: the "mega" key of the workspace's existing settings JSON (no table of its own). It is
// written only here, one key at a time in a single statement so other settings are never overwritten, and it is
// removed from every response that returns workspace settings (withoutMegaSettings).
// ---------------------------------------------------------------------------------------------
export const MEGA_SETTINGS_KEY = "mega";
export type MegaConnection = {
  email: string;
  session: string;
  updatedAt: string;
};

/** Workspace settings as clients may see them: without the MEGA attachment. */
export function withoutMegaSettings<T>(settings: T): T {
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    !(MEGA_SETTINGS_KEY in settings)
  )
    return settings;
  const { [MEGA_SETTINGS_KEY]: _hidden, ...rest } = settings as Record<
    string,
    unknown
  >;
  return rest as T;
}

/** A workspace object as clients may see it. */
export const withoutMegaSettingsOf = <T extends { settings?: unknown }>(
  workspace: T,
): T =>
  workspace && "settings" in workspace
    ? { ...workspace, settings: withoutMegaSettings(workspace.settings) }
    : workspace;

export async function getMegaConnection(
  workspaceId: string,
): Promise<MegaConnection | null> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { settings: true },
  });
  const mega = (workspace?.settings as Record<string, any> | null)?.[
    MEGA_SETTINGS_KEY
  ];
  return typeof mega?.session === "string" && typeof mega?.email === "string"
    ? mega
    : null;
}

/** Attaches (or replaces) the workspace's MEGA account. */
export async function saveMegaConnection(
  workspaceId: string,
  session: MegaSession,
) {
  const previous = await getMegaConnection(workspaceId);
  const connection: MegaConnection = {
    email: session.email,
    session: sealSession(session),
    updatedAt: new Date().toISOString(),
  };
  await prisma.$executeRaw`
    UPDATE "Workspace"
    SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), ${`{${MEGA_SETTINGS_KEY}}`}::text[], ${JSON.stringify(connection)}::jsonb)
    WHERE id = ${workspaceId}`;
  cache.delete(workspaceId);
  if (previous) endSession(previous.session).catch(() => {});
}

/** Detaches it. Files stay in MEGA; the ones stored there won't open in Orbit until the same account is attached. */
export async function removeMegaConnection(workspaceId: string) {
  const previous = await getMegaConnection(workspaceId);
  await prisma.$executeRaw`UPDATE "Workspace" SET settings = settings - ${MEGA_SETTINGS_KEY} WHERE id = ${workspaceId}`;
  cache.delete(workspaceId);
  if (previous) endSession(previous.session).catch(() => {});
}

// ---------------------------------------------------------------------------------------------
// The signed-in MEGA account of a workspace. Resuming loads the account's whole file tree, so it is done once per
// server process and cached; a new session (re-attach) replaces the cached one, and accounts unused for a while
// are dropped to free memory.
// ---------------------------------------------------------------------------------------------
export type WorkspaceMega = { workspaceId: string; storage: Storage };

type CacheEntry = {
  sealed: string;
  storage: Promise<Storage | MegaUnavailable>;
  loadedAt: number;
  lastUsed: number;
  refreshing?: Promise<void>;
};
const cache = new Map<string, CacheEntry>();
const IDLE_MS = 30 * 60_000;
const MIN_REFRESH_MS = 15_000;

async function openStorage(sealed: string): Promise<Storage | MegaUnavailable> {
  const session = openSession(sealed);
  if (!session) return MEGA_AUTH_EXPIRED; // sealed under another JWT_SECRET
  const storage = resumeStorage(session);
  try {
    await withTimeout(storage.reload(true), LOAD_TIMEOUT_MS);
  } catch (err) {
    if (isMegaSessionError(err)) return MEGA_AUTH_EXPIRED;
    console.warn("Could not load the MEGA account:", (err as Error)?.message);
    return MEGA_UNAVAILABLE;
  }
  return storage.root ? storage : MEGA_UNAVAILABLE;
}

export async function getWorkspaceMega(
  workspaceId: string,
): Promise<WorkspaceMega | MegaUnavailable> {
  const now = Date.now();
  for (const [id, entry] of cache)
    if (now - entry.lastUsed > IDLE_MS) cache.delete(id);

  const connection = await getMegaConnection(workspaceId);
  if (!connection) {
    cache.delete(workspaceId);
    return MEGA_NOT_CONNECTED;
  }

  let entry = cache.get(workspaceId);
  if (!entry || entry.sealed !== connection.session) {
    entry = {
      sealed: connection.session,
      storage: openStorage(connection.session),
      loadedAt: now,
      lastUsed: now,
    };
    cache.set(workspaceId, entry);
  }
  entry.lastUsed = now;

  const storage = await entry.storage;
  if ("error" in storage) {
    // An ended session stays cached until someone attaches again; a passing failure is retried next time.
    if (!storage.requiresReconnect && cache.get(workspaceId) === entry)
      cache.delete(workspaceId);
    return storage;
  }
  return { workspaceId, storage };
}

/** Call when an operation hit an ended session, so the workspace shows "attach again" instead of retrying. */
export function noteMegaError(workspaceId: string, err: unknown) {
  const entry = cache.get(workspaceId);
  if (entry && isMegaSessionError(err))
    entry.storage = Promise.resolve(MEGA_AUTH_EXPIRED);
}

/**
 * The cached tree goes stale when files change outside this process (MEGA's website, another Orbit server), and
 * megajs's reload() only adds nodes, never drops deleted or moved ones. So a refresh resumes the session again and
 * swaps in the new tree: at most once per MIN_REFRESH_MS, shared by concurrent callers. Call getWorkspaceMega again
 * afterwards to use it.
 */
export async function refreshMegaTree(
  workspaceId: string,
  { olderThanMs = MIN_REFRESH_MS } = {},
): Promise<void> {
  const entry = cache.get(workspaceId);
  if (!entry) return;
  if (entry.refreshing) return entry.refreshing;
  if (Date.now() - entry.loadedAt < Math.max(olderThanMs, MIN_REFRESH_MS))
    return;
  entry.refreshing = openStorage(entry.sealed)
    .then((fresh) => {
      // On a passing failure keep the tree we have; an ended session is recorded.
      if (!("error" in fresh) || fresh.requiresReconnect)
        entry.storage = Promise.resolve(fresh);
      entry.loadedAt = Date.now();
    })
    .finally(() => {
      entry.refreshing = undefined;
    });
  return entry.refreshing;
}
