// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — per-request context (request id) and the append-only audit log writer
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from './logger.js';
import { prisma } from './prisma.js';
import type { Db } from '../repositories/assetRepository.js';

type RequestContext = { requestId: string };
export const requestContext = new AsyncLocalStorage<RequestContext>();
export const currentRequestId = () => requestContext.getStore()?.requestId ?? null;

export type AuditEntry = {
  sub: string | null;
  action: string;
  objectType?: string | null;
  objectId?: string | null;
  outcome?: 'success' | 'denied' | 'not_found';
};

/**
 * Appends one audit row. Pass the transaction client so the row commits (or rolls back)
 * together with the change it describes. Never put tokens or key values in an entry.
 */
export function recordAudit(db: Db, entry: AuditEntry) {
  return db.auditLog.create({
    data: {
      sub: entry.sub,
      action: entry.action,
      objectType: entry.objectType ?? null,
      objectId: entry.objectId ?? null,
      outcome: entry.outcome ?? 'success',
      requestId: currentRequestId(),
    },
  });
}

/** Best effort for denials: a failing audit write must not change the HTTP answer. */
export async function recordDenial(entry: AuditEntry) {
  try {
    await recordAudit(prisma, entry);
  } catch (err) {
    logger.error('audit_write_failed', { message: err instanceof Error ? err.message : String(err) });
  }
}
