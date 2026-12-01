// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — HTTP error type plus generic 404 and error-handling middleware (no names, roles, ids or stack traces in responses)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { recordDenial } from './audit.js';
import { logger } from './logger.js';

/**
 * `message` is returned to the client, so it must stay generic: never put person names,
 * roles, ids or schema details in it. `details` is only for field-level validation hints
 * and state conflicts.
 */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const notFound = () => new HttpError(404, 'Not found');
export const conflict = (message: string, details?: unknown) => new HttpError(409, message, details);
export const forbidden = () => new HttpError(403, 'Forbidden');

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: { message: 'Not found' } });
};

const UUID_SEGMENT = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/** Audit action label: method plus path with the record id masked, e.g. "GET /api/v1/assets/tickets/:id". */
function routeLabel(req: Parameters<ErrorRequestHandler>[1]) {
  const path = req.originalUrl.split('?')[0]!.slice(0, 200);
  return `${req.method} ${path.split('/').map((seg) => (UUID_SEGMENT.test(seg) && seg.length === 36 ? ':id' : seg)).join('/')}`;
}
const objectIdOf = (req: Parameters<ErrorRequestHandler>[1]) =>
  req.originalUrl.split('?')[0]!.slice(0, 200).split('/').find((seg) => seg.length === 36 && UUID_SEGMENT.test(seg)) ?? null;

// Express identifies error handlers by their four-parameter signature.
export const errorHandler: ErrorRequestHandler = async (err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    if ((err.status === 403 || err.status === 404) && req.principal) {
      await recordDenial({
        sub: req.principal.sub,
        action: routeLabel(req),
        objectId: objectIdOf(req),
        outcome: err.status === 403 ? 'denied' : 'not_found',
      });
    }
    res.status(err.status).json({ error: { message: err.message, ...(err.details ? { details: err.details } : {}) } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        message: 'Validation failed',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }
  // Errors raised by express.json(): malformed JSON and oversized bodies.
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ error: { message: 'Malformed JSON body' } });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: { message: 'Payload too large' } });
    return;
  }
  if (err?.type === 'encoding.unsupported' || err?.type === 'charset.unsupported') {
    res.status(415).json({ error: { message: 'Unsupported media type' } });
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // Constraint metadata (table and column names) stays in the log, not in the response.
    if (err.code === 'P2025') {
      res.status(404).json({ error: { message: 'Not found' } });
      return;
    }
    if (err.code === 'P2002') {
      res.status(409).json({ error: { message: 'Conflict' } });
      return;
    }
    if (err.code === 'P2003') {
      res.status(400).json({ error: { message: 'Invalid reference' } });
      return;
    }
  }
  logger.error('unhandled_error', {
    requestId: res.getHeader('x-request-id'),
    name: err instanceof Error ? err.name : typeof err,
    message: err instanceof Error ? err.message : String(err),
  });
  res.status(500).json({ error: { message: 'Internal server error' } });
};
