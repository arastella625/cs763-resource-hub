// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — runtime key pair and token minting helpers for the security and API tests (nothing committed)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { type JWTHeaderParameters, SignJWT } from 'jose';

export const TEST_ISSUER = 'https://issuer.resource-hub.test';
export const TEST_AUDIENCE = 'resource-hub-api';

/** One RSA key pair per test worker, generated at runtime; the public half is written to a temp file by setupEnv. */
export const testKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
export const testPublicPem = testKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

export type TokenOptions = {
  sub?: string;
  roles?: unknown;
  alg?: string;
  key?: KeyObject | Uint8Array;
  issuer?: string;
  audience?: string | string[];
  /** seconds from now; null omits the claim */
  exp?: number | null;
  nbf?: number;
  header?: Record<string, unknown>;
  omitSub?: boolean;
};

export async function makeToken(opts: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = { roles: opts.roles ?? ['student'] };
  const jwt = new SignJWT(payload)
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', ...opts.header } as JWTHeaderParameters)
    .setIssuer(opts.issuer ?? TEST_ISSUER)
    .setAudience(opts.audience ?? TEST_AUDIENCE)
    .setIssuedAt(now);
  if (!opts.omitSub) jwt.setSubject(opts.sub ?? '99999999-0000-4000-8000-000000000001');
  if (opts.exp !== null) jwt.setExpirationTime(now + (opts.exp ?? 600));
  if (opts.nbf !== undefined) jwt.setNotBefore(now + opts.nbf);
  return jwt.sign(opts.key ?? testKeys.privateKey);
}

export const tokenFor = (sub: string, roles: string[]) => makeToken({ sub, roles });

export const b64url = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
