// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — AES-256-GCM field encryption (v1:<nonce>:<ciphertext+tag>) with record-bound AAD, and FIELD_ENCRYPTION_KEY loading
// AI Contribution: ~100% (generated)
// Human Modifications: none yet (iteration 2: pinned GCM authTagLength to 16 on cipher and decipher)
// Verification: pending human review
// Confidence: pending

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Parses FIELD_ENCRYPTION_KEY (base64, exactly 32 bytes). Throws with a message that never contains the value. */
export function loadEncryptionKey(env: Record<string, string | undefined>): Buffer {
  const raw = env.FIELD_ENCRYPTION_KEY;
  if (!raw) throw new Error('FIELD_ENCRYPTION_KEY is required (base64, 32 bytes)');
  if (raw.length > 64 || !B64.test(raw)) throw new Error('FIELD_ENCRYPTION_KEY must be base64');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== KEY_BYTES) throw new Error(`FIELD_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes`);
  return key;
}

let cachedKey: Buffer | undefined;
/** Loaded on first use; server.ts calls it at startup so a missing key stops the process. */
export function fieldKey(): Buffer {
  cachedKey ??= loadEncryptionKey(process.env);
  return cachedKey;
}

/** AAD that binds a ciphertext to table, column and record id, so it cannot be moved to another row. */
export const allocationTokenAad = (allocationId: string) => `Allocation|token|${allocationId}`;

export function encryptField(plaintext: string, aad: string, key = fieldKey()): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${VERSION}:${nonce.toString('base64')}:${body.toString('base64')}`;
}

/** Throws on any format error or failed authentication tag; never returns partial plaintext. */
export function decryptField(value: string, aad: string, key = fieldKey()): string {
  const parts = value.split(':');
  if (parts.length !== 3 || parts[0] !== VERSION) throw new Error('unsupported ciphertext format');
  const nonce = Buffer.from(parts[1]!, 'base64');
  const body = Buffer.from(parts[2]!, 'base64');
  if (nonce.length !== NONCE_BYTES || body.length < TAG_BYTES) throw new Error('malformed ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString('utf8');
}

export const isEncrypted = (value: string) => value.startsWith(`${VERSION}:`);
