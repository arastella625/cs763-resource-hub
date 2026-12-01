// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — HTTP error type and handlers that send only generic, client-safe messages
//                 (CWE-209) and keep the detail in server-side logs
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import { logger } from './logger.js';

/**
 * `message` and `details` are for the server log only. Clients always receive the fixed
 * text for the status code below: never record ids, field names, Prisma metadata or stacks.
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

const PUBLIC_MESSAGES: Record<number, string> = {
  400: 'Invalid request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'The request conflicts with the current state of the resource',
  413: 'Request body too large',
  429: 'Too many requests',
  500: 'Internal server error',
};

export const VALIDATION_MESSAGE = 'Validation failed';

export const badRequest = (message: string, details?: unknown) => new HttpError(400, message, details);
export const unauthorized = (message = 'unauthorized') => new HttpError(401, message);
export const forbidden = (message: string) => new HttpError(403, message);
export const notFound = (message: string) => new HttpError(404, message);
export const conflict = (message: string, details?: unknown) => new HttpError(409, message, details);

function send(res: Parameters<RequestHandler>[1], status: number, message = PUBLIC_MESSAGES[status] ?? PUBLIC_MESSAGES[500]) {
  if (status === 401) res.set('WWW-Authenticate', 'Bearer realm="cs763-api"');
  res.status(status).json({ error: { message } });
}

export const notFoundHandler: RequestHandler = (req, res) => {
  logger.warn('route_not_found', { method: req.method, path: req.path });
  send(res, 404);
};

// Express identifies error handlers by their four-parameter signature.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const where = { method: req.method, path: req.path };

  if (err instanceof HttpError) {
    if (err.status >= 500) logger.error('request_failed', { ...where, status: err.status, reason: err.message });
    else logger.warn('request_rejected', { ...where, status: err.status, reason: err.message, details: err.details });
    send(res, err.status);
    return;
  }
  if (err instanceof ZodError) {
    // Paths and issue codes only: never the submitted values.
    logger.warn('validation_failed', { ...where, issues: err.issues.map((i) => ({ path: i.path.join('.'), code: i.code })) });
    send(res, 400, VALIDATION_MESSAGE);
    return;
  }
  // Body-parser errors (malformed JSON, oversized or unsupported body).
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large' || err?.type === 'encoding.unsupported') {
    logger.warn('body_rejected', { ...where, type: err.type });
    send(res, err.type === 'entity.too.large' ? 413 : 400);
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // err.meta (column names, constraint targets) stays in the log.
    logger.warn('database_request_rejected', { ...where, code: err.code, meta: err.meta });
    if (err.code === 'P2025') return send(res, 404);
    if (err.code === 'P2002') return send(res, 409);
    if (err.code === 'P2003') return send(res, 400);
  }
  logger.error('unhandled_error', {
    ...where,
    message: err instanceof Error ? err.message : String(err),
    stack: err?.stack,
  });
  send(res, 500);
};
