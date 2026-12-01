// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — local JWT verification with jose: pinned asymmetric algorithms, strict claim checks, keys only from configuration
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';
import { ALLOWED_ALGORITHMS, type AuthConfig } from './config.js';
import { type Principal, ROLES, type Role } from './principal.js';

const CLOCK_TOLERANCE_SECONDS = 60;
const MAX_TOKEN_LENGTH = 8192;
const MAX_ROLES = 10;
const MAX_SUB_LENGTH = 128;
/** Headers that would let a token point at, or carry, its own verification key. */
const FORBIDDEN_HEADERS = ['jku', 'x5u', 'x5c', 'jwk'] as const;

export class InvalidTokenError extends Error {
  constructor(public readonly reason: string) {
    super('invalid token');
    this.name = 'InvalidTokenError';
  }
}

export type TokenVerifier = (token: string) => Promise<Principal>;

export function createTokenVerifier(config: AuthConfig): TokenVerifier {
  // Keys come from configuration only; the token's own kid merely selects among them.
  const keySet = createLocalJWKSet({ keys: config.keys.map((k) => k.jwk) });
  const algorithms = [...new Set(config.keys.map((k) => k.alg))].filter((a) => ALLOWED_ALGORITHMS.includes(a));

  return async (token) => {
    if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw new InvalidTokenError('size');

    let header;
    try {
      header = decodeProtectedHeader(token);
    } catch {
      throw new InvalidTokenError('malformed');
    }
    if (FORBIDDEN_HEADERS.some((h) => h in header)) throw new InvalidTokenError('forbidden_header');

    let payload;
    try {
      ({ payload } = await jwtVerify(token, keySet, {
        algorithms,
        issuer: config.issuer,
        audience: config.audience,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['exp', 'iss', 'aud', 'sub'],
      }));
    } catch (err) {
      // Only the stable error code is kept for the log; library text never leaves this function.
      const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'verify_failed';
      throw new InvalidTokenError(code);
    }

    const { sub, roles } = payload;
    if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_SUB_LENGTH) throw new InvalidTokenError('sub');
    if (!Array.isArray(roles) || roles.length > MAX_ROLES || !roles.every((r) => typeof r === 'string')) {
      throw new InvalidTokenError('roles');
    }
    const known = new Set<Role>(ROLES);
    return { sub, roles: [...new Set(roles as string[])].filter((r): r is Role => known.has(r as Role)) };
  };
}
