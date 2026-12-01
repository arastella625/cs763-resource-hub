// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — per-client rate limiting (T2): per source IP before authentication and per
//                 verified token subject after it
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { RateLimitConfig } from '../lib/config.js';
import { HttpError } from '../lib/errors.js';

const tooMany: RequestHandler = (_req, _res, next) => next(new HttpError(429, 'rate limit exceeded'));

/** Coarse limit keyed by IP; protects token verification itself from floods. */
export function ipRateLimiter(cfg: RateLimitConfig): RequestHandler {
  return rateLimit({
    windowMs: cfg.windowMs,
    limit: cfg.perIpMax,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => tooMany(req, res, next),
  });
}

/** Fine-grained limit keyed by the verified `sub`; mount after authentication. */
export function clientRateLimiter(cfg: RateLimitConfig): RequestHandler {
  return rateLimit({
    windowMs: cfg.windowMs,
    limit: cfg.perClientMax,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `sub:${req.auth?.sub ?? ''}`,
    handler: (req, res, next) => tooMany(req, res, next),
  });
}
