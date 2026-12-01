// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — application-layer AES-256-GCM encryption of the sensitive field (Allocation.token)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Stored format: `enc:v1:<nonce>:<tag>:<ciphertext>` (base64url parts).
 *  - AES-256-GCM, 96-bit random nonce per value, 128-bit authentication tag kept alongside.
 *  - The allocation id is bound as additional authenticated data, so a ciphertext copied
 *    onto another row fails to decrypt.
 *  - The key comes only from TOKEN_ENCRYPTION_KEY (base64, exactly 32 bytes) and is never logged.
 */
const PREFIX = 'enc:v1:';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

let cachedKey: Buffer | null = null;

/** Decodes and checks the key. The error messages never include the value. */
export function parseEncryptionKey(value: string | undefined): Buffer {
  const trimmed = value?.trim();
  if (!trimmed) throw new Error('TOKEN_ENCRYPTION_KEY is required');
  if (!BASE64.test(trimmed)) throw new Error('TOKEN_ENCRYPTION_KEY must be base64-encoded');
  const key = Buffer.from(trimmed, 'base64');
  if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes');
  return key;
}

/** Loads the key from the environment; called at startup so a bad key stops the process. */
export function initFieldEncryption(env: Record<string, string | undefined> = process.env) {
  cachedKey = parseEncryptionKey(env.TOKEN_ENCRYPTION_KEY);
}

function key(): Buffer {
  if (!cachedKey) initFieldEncryption();
  return cachedKey!;
}

export const isEncryptedToken = (stored: string) => stored.startsWith(PREFIX);

export function encryptToken(plaintext: string, allocationId: string, encryptionKey: Buffer = key()): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(allocationId, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${nonce.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/** Throws if the value is not ours, was tampered with, or belongs to another allocation. */
export function decryptToken(stored: string, allocationId: string, encryptionKey: Buffer = key()): string {
  if (!isEncryptedToken(stored)) throw new Error('value is not an encrypted token');
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('malformed encrypted token');
  const [nonce, tag, ciphertext] = parts.map((p) => Buffer.from(p, 'base64url'));
  if (nonce.length !== NONCE_BYTES || tag.length !== TAG_BYTES) throw new Error('malformed encrypted token');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(allocationId, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Non-secret preview: the kind prefix and the last four characters, e.g. `LIC-****-7QX2`. */
export function maskToken(plaintext: string): string {
  const prefix = plaintext.includes('-') ? plaintext.split('-')[0] : '';
  const tail = plaintext.replaceAll('-', '').slice(-4);
  return prefix ? `${prefix}-****-${tail}` : `****-${tail}`;
}
