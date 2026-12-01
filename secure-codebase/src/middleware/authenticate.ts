// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — bearer-token authentication (CWE-306/290): asymmetric JWT verification against
//                 the local JWKS with an RS256/ES256 allowlist and exp/nbf/iss/aud validation
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { Request, RequestHandler } from 'express';
import { createLocalJWKSet, decodeProtectedHeader, errors as joseErrors, jwtVerify } from 'jose';
import type { AuthConfig } from '../lib/config.js';
import { unauthorized } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/** Application roles. Anything that is not admin or faculty_instructor is a student. */
export type Role = 'admin' | 'faculty_instructor' | 'student';

/** The verified caller. Identity comes only from here, never from request bodies. */
export type AuthContext = {
  sub: string;
  role: Role;
  roles: string[];
};

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

/** Seconds of clock skew tolerated for exp/nbf. Deliberately below one minute. */
export const CLOCK_TOLERANCE_SECONDS = 30;
const MAX_TOKEN_LENGTH = 8_192;
const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/i;
/** Header parameters that would let a token pick its own verification key. */
const FORBIDDEN_HEADER_PARAMS = ['jku', 'jwk', 'x5u', 'x5c'];

export function roleFromClaims(roles: string[]): Role {
  if (roles.includes('admin')) return 'admin';
  if (roles.includes('faculty_instructor')) return 'faculty_instructor';
  return 'student';
}

class TokenRejected extends Error {}

function reject(reason: string): never {
  throw new TokenRejected(reason);
}

/**
 * Verification routine (README: "Asymmetric verification"). Every step must pass:
 *  1. well-formed `Authorization: Bearer <jws>` header;
 *  2. header `alg` on the allowlist (RS256/ES256 only: `none`, HS256 and the rest are refused
 *     before any key is touched), a `kid`, and no jku/jwk/x5u/x5c key-injection parameters;
 *  3. signature verified with the matching public key from the local JWKS (no network fetch);
 *  4. `exp` present and not passed, `nbf` not in the future, `iss` and `aud` exact matches;
 *  5. `sub` a non-empty string and `roles` (if present) an array of strings.
 */
export async function verifyAccessToken(
  authorization: string | undefined,
  cfg: AuthConfig,
  keySet: ReturnType<typeof createLocalJWKSet>,
): Promise<AuthContext> {
  if (!authorization || authorization.length > MAX_TOKEN_LENGTH + 7) reject('missing_or_oversized_header');
  const match = BEARER.exec(authorization);
  if (!match) reject('malformed_header');
  const token = match[1];

  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    reject('malformed_token');
  }
  if (typeof header.alg !== 'string' || !(cfg.algorithms as string[]).includes(header.alg)) reject('alg_not_allowed');
  if (typeof header.kid !== 'string' || header.kid.length === 0) reject('missing_kid');
  if (FORBIDDEN_HEADER_PARAMS.some((p) => p in header)) reject('forbidden_header_param');

  const { payload } = await jwtVerify(token, keySet, {
    algorithms: cfg.algorithms,
    issuer: cfg.issuer,
    audience: cfg.audience,
    requiredClaims: ['exp', 'sub'],
    clockTolerance: CLOCK_TOLERANCE_SECONDS,
  });

  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 255) reject('invalid_sub');
  const rawRoles = payload.roles ?? [];
  if (!Array.isArray(rawRoles) || !rawRoles.every((r) => typeof r === 'string')) reject('invalid_roles');
  const roles = rawRoles as string[];
  return { sub: payload.sub, roles, role: roleFromClaims(roles) };
}

/** Middleware: verifies the token and puts the identity on `req.auth`; otherwise a generic 401. */
export function createAuthenticator(cfg: AuthConfig): RequestHandler {
  const keySet = createLocalJWKSet(cfg.jwks);
  return async (req, _res, next) => {
    try {
      req.auth = await verifyAccessToken(req.headers.authorization, cfg, keySet);
      next();
    } catch (err) {
      // Log why (never the token itself); tell the client nothing beyond 401.
      const reason =
        err instanceof TokenRejected ? err.message : err instanceof joseErrors.JOSEError ? err.code : 'verification_error';
      logger.warn('auth_rejected', { method: req.method, path: req.path, reason });
      next(unauthorized(reason));
    }
  };
}

/** The verified caller for a request that passed `createAuthenticator`. */
export function authOf(req: Request): AuthContext {
  if (!req.auth) throw unauthorized('no verified identity on request');
  return req.auth;
}
