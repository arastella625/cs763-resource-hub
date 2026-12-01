// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — test-only token minting: RS256-signs fresh tokens with the mock issuer's private
//                 key (TEST_SIGNING_KEY_PATH) so tests never depend on a pre-generated token's expiry
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { createPrivateKey, type KeyObject, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Express } from 'express';
import { type JWTPayload, SignJWT } from 'jose';
import request from 'supertest';

/** Must match the key id in keys/jwks.json. */
export const TEST_KID = 'LkMmS7SLVN_K94ApdDxIU2eeZjEOtOlsGoMJEWNgw04';
export const ISSUER = 'http://localhost:9000';
export const AUDIENCE = 'cs763-api';

let signingKey: KeyObject | undefined;

function key(): KeyObject {
  if (!signingKey) {
    const path = process.env.TEST_SIGNING_KEY_PATH;
    if (!path) throw new Error('TEST_SIGNING_KEY_PATH is not set (see .env.example)');
    signingKey = createPrivateKey(readFileSync(path, 'utf8'));
  }
  return signingKey;
}

export type MintOptions = {
  /** Claims to add or override (set a claim to undefined to drop it). */
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
};

/** A valid RS256 access token for `sub` with `roles`, valid for one hour from now. */
export async function mintToken(sub: string, roles: string[], options: MintOptions = {}): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  const claims: Record<string, unknown> = {
    iss: ISSUER,
    aud: AUDIENCE,
    sub,
    iat,
    nbf: iat,
    exp: iat + 3600,
    jti: randomUUID(),
    roles,
    scope: roles.join(' '),
    ...options.claims,
  };
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
  return new SignJWT(claims as JWTPayload)
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: TEST_KID, ...options.header })
    .sign(key());
}

/** Supertest bound to one caller: every request carries `Authorization: Bearer <token>`. */
export function as(app: Express, token: string) {
  const auth = `Bearer ${token}`;
  return {
    get: (url: string) => request(app).get(url).set('Authorization', auth),
    post: (url: string) => request(app).post(url).set('Authorization', auth),
    put: (url: string) => request(app).put(url).set('Authorization', auth),
    delete: (url: string) => request(app).delete(url).set('Authorization', auth),
  };
}

export type Caller = ReturnType<typeof as>;
