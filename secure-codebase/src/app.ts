// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — Express application: rate limiting, JWT authentication on every route except
//                 /health, /api/v1 routers and generic error handling
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import express from 'express';
import { type AuthConfig, loadAuthConfig, loadRateLimitConfig, type RateLimitConfig } from './lib/config.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { requestLogger } from './lib/logger.js';
import { createAuthenticator } from './middleware/authenticate.js';
import { clientRateLimiter, ipRateLimiter } from './middleware/rateLimit.js';
import { allocationsRouter } from './routes/allocations.js';
import { assetsRouter } from './routes/assets.js';
import { healthRouter } from './routes/health.js';
import { ticketsRouter } from './routes/tickets.js';

export type AppOptions = {
  auth?: AuthConfig;
  rateLimit?: Partial<RateLimitConfig>;
};

/** Throws when the authentication config or JWKS is missing, so a misconfigured process never serves. */
export function createApp(options: AppOptions = {}) {
  const auth = options.auth ?? loadAuthConfig();
  const limits = { ...loadRateLimitConfig(), ...options.rateLimit };

  const app = express();
  app.disable('x-powered-by');
  app.use(requestLogger);
  app.use(ipRateLimiter(limits));

  // The only unauthenticated route.
  app.use('/api/v1', healthRouter);

  // Everything registered below requires a verified bearer token, including unknown paths.
  app.use(createAuthenticator(auth));
  app.use(clientRateLimiter(limits));
  // Bodies are parsed only for authenticated callers.
  app.use(express.json({ limit: '100kb' }));

  // The fixed sub-paths must be mounted before /assets/:asset_id would capture them.
  app.use('/api/v1/assets/allocations', allocationsRouter);
  app.use('/api/v1/assets/tickets', ticketsRouter);
  app.use('/api/v1/assets', assetsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
