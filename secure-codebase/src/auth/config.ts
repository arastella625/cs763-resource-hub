// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — auth configuration: loads and validates the public key (PEM or JWKS file), issuer and audience at startup
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { createHash, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { JWK } from 'jose';

/** Algorithm allowlist, pinned in code (rule A3). Everything else, including none, HS* and PS*, is refused. */
export const ALLOWED_ALGORITHMS = ['RS256', 'ES256'] as const;
export type AllowedAlgorithm = (typeof ALLOWED_ALGORITHMS)[number];

export type VerificationKey = { jwk: JWK; kid: string; alg: AllowedAlgorithm };
export type AuthConfig = { issuer: string; audience: string; keys: VerificationKey[] };

const MIN_RSA_BITS = 2048;
const algFor = (jwk: JWK): AllowedAlgorithm => {
  if (jwk.kty === 'RSA') return 'RS256';
  if (jwk.kty === 'EC' && jwk.crv === 'P-256') return 'ES256';
  throw new Error('only RSA (RS256) and EC P-256 (ES256) keys are supported');
};

/** RFC 7638 JWK thumbprint (SHA-256 over the required public members); used as the kid when a key has none. */
function thumbprint(jwk: JWK): string {
  const members = jwk.kty === 'RSA' ? { e: jwk.e, kty: jwk.kty, n: jwk.n } : { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y };
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
}

function toVerificationKey(jwk: JWK): VerificationKey {
  // Private material must never be configured on the verifier (it only needs the public key).
  if (['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((f) => f in jwk)) throw new Error('verification keys must be public keys');
  const alg = algFor(jwk);
  if (jwk.alg !== undefined && jwk.alg !== alg) throw new Error('key alg does not match its key type');
  if (jwk.kty === 'RSA' && (jwk.n ? Buffer.from(jwk.n, 'base64url').length * 8 : 0) < MIN_RSA_BITS) {
    throw new Error(`RSA keys must be at least ${MIN_RSA_BITS} bits`);
  }
  const kid = jwk.kid ?? thumbprint(jwk);
  return { jwk: { ...jwk, kid, alg, use: 'sig' }, kid, alg };
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (!value || value.trim() === '') throw new Error(`${name} is required`);
  return value.trim();
}

/**
 * Reads JWT_PUBLIC_KEY_PATH (PEM) or JWT_JWKS_PATH (JWKS), JWT_ISSUER and JWT_AUDIENCE.
 * Throws if anything is missing or invalid, so the process refuses to start misconfigured (rule A7).
 * No network access: both key sources are local files read once.
 */
export function loadAuthConfig(env: Record<string, string | undefined>): AuthConfig {
  const issuer = required(env, 'JWT_ISSUER');
  const audience = required(env, 'JWT_AUDIENCE');

  const jwksPath = env.JWT_JWKS_PATH?.trim();
  const pemPath = env.JWT_PUBLIC_KEY_PATH?.trim();
  if (!jwksPath && !pemPath) throw new Error('JWT_PUBLIC_KEY_PATH or JWT_JWKS_PATH is required');

  let jwks: JWK[];
  if (jwksPath) {
    const parsed: unknown = JSON.parse(readFileSync(jwksPath, 'utf8'));
    const keys = (parsed as { keys?: unknown })?.keys;
    if (!Array.isArray(keys) || keys.length === 0) throw new Error('JWKS file must contain a non-empty "keys" array');
    jwks = keys as JWK[];
  } else {
    const pem = readFileSync(pemPath!, 'utf8');
    if (pem.includes('PRIVATE KEY')) throw new Error('JWT_PUBLIC_KEY_PATH must hold a public key');
    jwks = [createPublicKey(pem).export({ format: 'jwk' })];
  }

  const keys = jwks.map(toVerificationKey);
  if (new Set(keys.map((k) => k.kid)).size !== keys.length) throw new Error('duplicate kid in key set');
  return { issuer, audience, keys };
}
