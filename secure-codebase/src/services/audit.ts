// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — append-only audit trail (T1): one AuditEvent per state change and per reveal
//                 of a decrypted allocation token, with the actor taken from the verified token
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import type { AuthContext } from '../middleware/authenticate.js';
import type { Db } from '../repositories/assetRepository.js';

/** The actor recorded on an audit row: a verified caller, or a named background job. */
export type AuditActor = Pick<AuthContext, 'sub' | 'role'>;

export const systemActor = (job: string): AuditActor => ({ sub: `system:${job}`, role: 'admin' });

export type AuditAction =
  | 'ticket.created'
  | 'ticket.edited'
  | 'ticket.transition'
  | 'ticket.deleted'
  | 'ticket.allocated'
  | 'allocation.created'
  | 'allocation.returned'
  | 'allocation.marked_overdue'
  | 'allocation.token_revealed'
  | 'asset.created'
  | 'asset.updated'
  | 'asset.retired';

type Entry = {
  action: AuditAction;
  entityType: 'ticket' | 'allocation' | 'asset';
  entityId: string;
  /** Never put tokens, keys or decrypted values here. */
  details?: Prisma.InputJsonValue;
};

/**
 * Appends audit rows. Pass the transaction client so the record commits (or rolls back) together
 * with the change it describes. There is deliberately no update or delete function: the table is
 * also protected by database triggers (migration 20261130000000_pa3_security).
 */
export async function audit(db: Db, actor: AuditActor, entries: Entry | Entry[]) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (list.length === 0) return;
  await db.auditEvent.createMany({
    data: list.map((e) => ({
      actorSub: actor.sub,
      actorRole: actor.role,
      action: e.action,
      entityType: e.entityType,
      entityId: e.entityId,
      details: e.details,
    })),
  });
}

/**
 * Records that decrypted tokens of these allocations were returned to the caller. A single
 * INSERT statement, not a transaction, so read endpoints stay free of write transactions.
 */
export function auditTokenReveals(actor: AuditActor, allocationIds: string[]) {
  return audit(
    prisma,
    actor,
    allocationIds.map((id) => ({ action: 'allocation.token_revealed' as const, entityType: 'allocation' as const, entityId: id })),
  );
}
