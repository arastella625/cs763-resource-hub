// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — rate limiting keyed by token sub (client IP before authentication)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, type Options, rateLimit } from 'express-rate-limit';

export type RateLimitOptions = { windowMs: number; limit: number };

const tooMany: RequestHandler = (_req, res) => {
  res.status(429).json({ error: { message: 'Too many requests' } });
};

function limiter(options: RateLimitOptions, key: (req: Request) => string, extra: Partial<Options> = {}) {
  return rateLimit({
    ...extra,
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: key,
    handler: tooMany,
  });
}

/**
 * Before authentication: protects the token verifier from floods by client IP. Only requests that end
 * in 401 count against the IP, so valid callers behind a shared address keep their own per-sub budget.
 */
export const ipRateLimit = (options: RateLimitOptions) =>
  limiter(options, (req) => `ip:${ipKeyGenerator(req.ip ?? '')}`, {
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  });

/** After authentication: one budget per token sub, so callers cannot exhaust each other's quota. */
export const subRateLimit = (options: RateLimitOptions) =>
  limiter(options, (req) => (req.principal ? `sub:${req.principal.sub}` : `ip:${ipKeyGenerator(req.ip ?? '')}`));
