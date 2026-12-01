// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — structured JSON-line logger and request logging middleware (request id, sub; never tokens)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { requestContext } from './audit.js';

type Level = 'info' | 'warn' | 'error';

// Tests set LOG_LEVEL=silent (see vitest.config.ts) to keep output readable.
const silent = () => process.env.LOG_LEVEL === 'silent';

function write(level: Level, event: string, fields: Record<string, unknown> = {}) {
  if (silent()) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const logger = {
  info: (event: string, fields?: Record<string, unknown>) => write('info', event, fields),
  warn: (event: string, fields?: Record<string, unknown>) => write('warn', event, fields),
  error: (event: string, fields?: Record<string, unknown>) => write('error', event, fields),
};

/** Assigns a server-generated request id (never taken from the client), exposes it and binds it to the async context. */
export const requestId: RequestHandler = (_req, res, next) => {
  const id = randomUUID();
  res.setHeader('X-Request-Id', id);
  requestContext.run({ requestId: id }, next);
};

export const requestLogger: RequestHandler = (req, res, next) => {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    logger.info('http_request', {
      method: req.method,
      path: req.path,
      sub: req.principal?.sub,
      status: res.statusCode,
      durationMs: Math.round(durationMs * 10) / 10,
    });
  });
  next();
};
