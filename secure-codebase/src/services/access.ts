// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — role rules and row-level authorization (CWE-862) for tickets, allocations and
//                 the decrypted license-key field; resolves the verified caller to the local directory
// AI Contribution: ~100% (generated)
// Human Modifications: 2026-11-30 (HYBRID) — split ticket read from write: faculty may read their own
//                 ticket in any state; update/delete stay pending-only (Domain 2 spec). See prompt-architecture.md Section 5.
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { Prisma } from '../generated/prisma/client.js';
import { AllocationStatus, TicketStatus } from '../generated/prisma/enums.js';
import { forbidden, notFound } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import type { AuthContext, Role } from '../middleware/authenticate.js';
import type { Db } from '../repositories/assetRepository.js';

/*
 * Authorization model (README: "Authorization"):
 *  - Role-level denial (the caller's role can never do this) -> 403, checked before any lookup.
 *  - Record-level denial (the role may act on some records, but not this one) -> 404, the same
 *    response as a record that does not exist, so ids of other callers' records are not confirmed.
 */

export const isAdmin = (ctx: AuthContext) => ctx.role === 'admin';

/** Role gate: 403 unless the caller holds one of `roles`. */
export function requireRole(ctx: AuthContext, roles: Role[], action: string) {
  if (!roles.includes(ctx.role)) throw forbidden(`${action} requires role ${roles.join(' or ')}; caller is ${ctx.role}`);
}

// ---------------------------------------------------------------------------
// Tickets (primary resource)
// ---------------------------------------------------------------------------

/**
 * Rows of the ticket table the caller may read:
 *  - admin: every ticket
 *  - faculty_instructor: tickets they submitted (requesterSub = token sub), in any state
 *  - student: none
 */
export function readableTicketsWhere(ctx: AuthContext): Prisma.TicketWhereInput {
  if (isAdmin(ctx)) return {};
  if (ctx.role === 'faculty_instructor') return { requesterSub: ctx.sub };
  return { id: { in: [] } };
}

/** Row-level check for READING a single ticket: the requester may read their own ticket in any state. */
export function canReadTicket(ctx: AuthContext, ticket: { requesterSub: string | null }) {
  if (isAdmin(ctx)) return true;
  return ctx.role === 'faculty_instructor' && ticket.requesterSub !== null && ticket.requesterSub === ctx.sub;
}

/** Row-level check for UPDATE and DELETE of a single ticket: the requester may act only while pending. */
export function canAccessTicket(ctx: AuthContext, ticket: { requesterSub: string | null; status: TicketStatus }) {
  if (isAdmin(ctx)) return true;
  return (
    ctx.role === 'faculty_instructor' &&
    ticket.requesterSub !== null &&
    ticket.requesterSub === ctx.sub &&
    ticket.status === TicketStatus.pending
  );
}

/** Throws 404 when the ticket is missing or the caller may not access it. */
export function assertTicketAccess<T extends { requesterSub: string | null; status: TicketStatus }>(
  ctx: AuthContext,
  ticket: T | null,
  ticketId: string,
): T {
  if (!ticket || !canAccessTicket(ctx, ticket)) throw notFound(`ticket ${ticketId} not found or not accessible to ${ctx.sub}`);
  return ticket;
}

/** Throws 404 when the ticket is missing or the caller may not READ it (read allows any state). */
export function assertTicketReadable<T extends { requesterSub: string | null }>(
  ctx: AuthContext,
  ticket: T | null,
  ticketId: string,
): T {
  if (!ticket || !canReadTicket(ctx, ticket)) throw notFound(`ticket ${ticketId} not found or not accessible to ${ctx.sub}`);
  return ticket;
}

// ---------------------------------------------------------------------------
// Allocations
// ---------------------------------------------------------------------------

/**
 * Rows of the allocation table the caller may read:
 *  - admin: every allocation
 *  - faculty_instructor: allocations of courses they teach or labs they advise. The association
 *    comes from the service's own directory (courses/labs seeded from mock-data), never from token claims.
 *  - student: none
 */
export function readableAllocationsWhere(ctx: AuthContext): Prisma.AllocationWhereInput {
  if (isAdmin(ctx)) return {};
  if (ctx.role === 'faculty_instructor') {
    return {
      OR: [{ course: { instructor: { sub: ctx.sub } } }, { lab: { facultyAdvisor: { sub: ctx.sub } } }],
    };
  }
  return { id: { in: [] } };
}

/**
 * Who may see the decrypted license key / voucher code / hardware token of an allocation:
 * admin always; otherwise only the requester of the ticket it belongs to, and only while the
 * allocation is out (a returned allocation is back in the pool, which only admin may see).
 */
export function canRevealToken(
  ctx: AuthContext,
  allocation: { status: AllocationStatus },
  ticketRequesterSub: string | null,
) {
  if (isAdmin(ctx)) return true;
  if (allocation.status === AllocationStatus.returned) return false;
  return ticketRequesterSub !== null && ticketRequesterSub === ctx.sub;
}

// ---------------------------------------------------------------------------
// Directory
// ---------------------------------------------------------------------------

/**
 * The directory person behind the verified token. State changes that store a person reference
 * (requester, reviewer, allocator, returner) need one; an unknown subject gets 403.
 */
export async function callerPerson(ctx: AuthContext, db: Db = prisma) {
  const person = await db.person.findUnique({ where: { sub: ctx.sub } });
  if (!person) throw forbidden(`subject ${ctx.sub} is not registered in the directory`);
  return person;
}
