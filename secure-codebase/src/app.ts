// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — Express application: security headers, deny-by-default authentication before every router, rate limits, /api/v1 routers
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import express from 'express';
import helmet from 'helmet';
import { authenticate } from './auth/middleware.js';
import { type AuthConfig, loadAuthConfig } from './auth/config.js';
import { createTokenVerifier } from './auth/jwt.js';
import { config } from './lib/config.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { requestId, requestLogger } from './lib/logger.js';
import { ipRateLimit, type RateLimitOptions, subRateLimit } from './lib/rateLimit.js';
import { allocationsRouter } from './routes/allocations.js';
import { assetsRouter } from './routes/assets.js';
import { healthRouter } from './routes/health.js';
import { ticketsRouter } from './routes/tickets.js';

export type AppOptions = { auth?: AuthConfig; rateLimit?: RateLimitOptions };

export function createApp(options: AppOptions = {}) {
  // Fails fast (throws) when the key, issuer or audience configuration is missing or invalid.
  const verify = createTokenVerifier(options.auth ?? loadAuthConfig(process.env));
  const limits = options.rateLimit ?? config.rateLimit;

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  // No CORS middleware is installed: cross-origin browsers get no Access-Control-Allow-* headers (deny by default).
  app.use(requestId);
  app.use(requestLogger);

  // The only unauthenticated route.
  app.use('/api/v1', healthRouter);

  // Everything below requires a valid Bearer token. Because this is mounted before every API
  // router (and before the 404 handler), a route added later cannot skip it.
  app.use(ipRateLimit(limits));
  app.use(authenticate(verify));
  app.use(express.json({ limit: '64kb', strict: true }));
  app.use(subRateLimit(limits));

  // The fixed sub-paths must be mounted before /assets/:asset_id would capture them.
  app.use('/api/v1/assets/allocations', allocationsRouter);
  app.use('/api/v1/assets/tickets', ticketsRouter);
  app.use('/api/v1/assets', assetsRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
