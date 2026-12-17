import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

/**
 * Encrypts secrets kept in the database (a workspace's object storage keys) with AES-256-GCM under a key derived from
 * JWT_SECRET, so a database dump alone can't reveal them. Changing JWT_SECRET means entering the secrets again.
 * Format: "v1.<iv>.<tag>.<ciphertext>" (base64url).
 */
let key: Buffer | null = null;

/** Called once at startup with the resolved JWT secret. */
export function initSecretBox(jwtSecret: string) {
  key = Buffer.from(hkdfSync('sha256', jwtSecret, 'orbit', 'orbit-secret-box-v1', 32));
}

export function seal(value: unknown): string {
  if (!key) throw new Error('Secret box is not initialised');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), body].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
}

/** null when the value was sealed under another key, or tampered with. */
export function open<T = unknown>(sealed: string): T | null {
  if (!key || typeof sealed !== 'string') return null;
  const [version, iv, tag, body, extra] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !body || extra !== undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}
