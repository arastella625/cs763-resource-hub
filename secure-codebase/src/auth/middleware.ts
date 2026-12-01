// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — authentication middleware: Bearer token to principal, uniform 401 for every failure
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import type { Request, RequestHandler } from 'express';
import { logger } from '../lib/logger.js';
import { InvalidTokenError, type TokenVerifier } from './jwt.js';
import type { Principal } from './principal.js';

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i;
const MAX_HEADER_LENGTH = 8192 + 7;

function deny(res: Parameters<RequestHandler>[1]) {
  res.status(401).set('WWW-Authenticate', 'Bearer error="invalid_token"').json({ error: { message: 'Unauthorized' } });
}

export function authenticate(verify: TokenVerifier): RequestHandler {
  return async (req, res, next) => {
    const header = req.headers.authorization;
    // Length is checked before the (linear) pattern, rule V2.
    const token = header && header.length <= MAX_HEADER_LENGTH ? BEARER.exec(header)?.[1] : undefined;
    if (!token) {
      logger.warn('auth_failed', { reason: header ? 'bad_header' : 'missing', path: req.path });
      deny(res);
      return;
    }
    try {
      req.principal = await verify(token);
      next();
    } catch (err) {
      // Never log the token or library error text, only a short reason code.
      logger.warn('auth_failed', { reason: err instanceof InvalidTokenError ? err.reason : 'error', path: req.path });
      deny(res);
    }
  };
}

/** The caller for the current request. Reaching a handler without one is a wiring bug, not a client error. */
export function principalOf(req: Request): Principal {
  if (!req.principal) throw new Error('route reached without an authenticated principal');
  return req.principal;
}
