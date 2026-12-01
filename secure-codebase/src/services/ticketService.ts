// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — help desk ticket pipeline with token identity, role rules, row-level checks on
//                 every single-ticket read/update/delete, caller-scoped listing and audit records
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: 2026-11-30 (HYBRID) — getTicket now uses the read-only row-level rule so a faculty
//                 requester can read their own ticket in any state; update/delete unchanged (pending-only).
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { Prisma } from '../generated/prisma/client.js';
import { AllocationStatus, TicketStatus } from '../generated/prisma/enums.js';
import { kindOf } from '../lib/assetKinds.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import type { AuthContext } from '../middleware/authenticate.js';
import { type Db, refreshAssetStatuses } from '../repositories/assetRepository.js';
import { buildTicketWhere, findTicketDetail, findTickets, recordEvent } from '../repositories/ticketRepository.js';
import type { CreateTicketInput, TicketItemInput, TicketQuery, UpdateTicketInput } from '../validation/schemas.js';
import { assertTicketAccess, assertTicketReadable, callerPerson, isAdmin, readableTicketsWhere, requireRole } from './access.js';
import { audit, auditTokenReveals } from './audit.js';
import { revealedAllocationIds, serializeTicketDetail, serializeTicketSummary, ticketMetrics } from './serializers.js';

/**
 * Review transitions allowed through PUT. `allocated` is deliberately absent: only the
 * allocation engine (POST .../allocate) may move a ticket there.
 */
const TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  pending: [TicketStatus.approved, TicketStatus.rejected],
  approved: [TicketStatus.rejected],
  rejected: [TicketStatus.closed],
  allocated: [TicketStatus.closed],
  closed: [],
};

async function loadTicket(id: string, db: Db = prisma) {
  const ticket = await findTicketDetail(id, db);
  if (!ticket) throw notFound(`ticket ${id} not found`);
  return ticket;
}

/** Loads a ticket and applies the row-level rule: 404 if missing or not accessible to the caller. */
async function loadAccessibleTicket(ctx: AuthContext, id: string) {
  return assertTicketAccess(ctx, await findTicketDetail(id), id);
}

/** Loads a ticket for READ: 404 if missing or not readable; the requester may read in any state. */
async function loadReadableTicket(ctx: AuthContext, id: string) {
  return assertTicketReadable(ctx, await findTicketDetail(id), id);
}

/** Serializes for the caller and records any decrypted-token reveal in the audit trail. */
async function respondWithTicket(ctx: AuthContext, id: string) {
  const body = serializeTicketDetail(await loadTicket(id), ctx);
  await auditTokenReveals(ctx, revealedAllocationIds(body.allocations));
  return body;
}

/** Checks each requested line against the asset it targets and the asset kind's rules. */
async function validateItems(items: TicketItemInput[], db: Db) {
  const ids = items.map((i) => i.assetId);
  if (new Set(ids).size !== ids.length) throw badRequest('Each asset may appear only once per ticket');

  const assets = await db.asset.findMany({ where: { id: { in: ids }, retiredAt: null } });
  const byId = new Map(assets.map((a) => [a.id, a]));
  const problems: { index: number; assetId: string; message: string }[] = [];

  items.forEach((item, index) => {
    const asset = byId.get(item.assetId);
    const fail = (message: string) => problems.push({ index, assetId: item.assetId, message });
    if (!asset) return fail('asset not found');

    const kind = kindOf(asset.category);
    if (item.quantity > asset.totalStock) fail(`quantity exceeds total stock of ${asset.totalStock}`);
    if (kind === 'voucher') {
      if (item.creditAmount === undefined) fail('creditAmount is required for cloud_voucher items');
      else if (item.creditAmount > Number(asset.creditTotal)) fail(`creditAmount exceeds pool total of ${asset.creditTotal}`);
    } else if (item.creditAmount !== undefined) {
      fail('creditAmount applies to cloud_voucher items only');
    }
    if (kind !== 'physical' && item.loanDays !== undefined) fail('loanDays applies to physical items only');
  });

  if (problems.length > 0) throw badRequest('Invalid ticket items', problems);
}

const itemData = (items: TicketItemInput[]) =>
  items.map((i) => ({
    assetId: i.assetId,
    quantity: i.quantity,
    creditAmount: i.creditAmount === undefined ? null : new Prisma.Decimal(i.creditAmount.toFixed(2)),
    loanDays: i.loanDays ?? null,
    justification: i.justification ?? null,
  }));

/** POST /tickets — faculty only; the requester is the verified caller, never a body field. */
export async function createTicket(ctx: AuthContext, input: CreateTicketInput) {
  requireRole(ctx, ['faculty_instructor'], 'Submitting a ticket');
  const requester = await callerPerson(ctx);

  // Requests come from the course instructor or the lab's faculty advisor (local directory data).
  if (input.courseId) {
    const course = await prisma.course.findUnique({ where: { id: input.courseId } });
    if (!course) throw badRequest(`courseId ${input.courseId} does not reference a known course`);
    if (course.instructorId !== requester.id) throw forbidden(`${ctx.sub} is not the instructor of course ${course.id}`);
  } else {
    const lab = await prisma.researchLab.findUnique({ where: { id: input.labId! } });
    if (!lab) throw badRequest(`labId ${input.labId} does not reference a known research lab`);
    if (lab.facultyAdvisorId !== requester.id) throw forbidden(`${ctx.sub} is not the faculty advisor of lab ${lab.id}`);
  }

  const ticketId = await prisma.$transaction(async (tx) => {
    await validateItems(input.items, tx);
    const created = await tx.ticket.create({
      data: {
        title: input.title,
        description: input.description ?? null,
        projectName: input.projectName ?? null,
        priority: input.priority,
        requesterId: requester.id,
        requesterSub: ctx.sub,
        courseId: input.courseId ?? null,
        labId: input.labId ?? null,
        items: { create: itemData(input.items) },
      },
    });
    await recordEvent(
      tx,
      { ticketId: created.id, fromStatus: null, toStatus: TicketStatus.pending, note: 'submitted' },
      { personId: requester.id, sub: ctx.sub },
    );
    await audit(tx, ctx, {
      action: 'ticket.created',
      entityType: 'ticket',
      entityId: created.id,
      details: { courseId: input.courseId ?? null, labId: input.labId ?? null, itemCount: input.items.length },
    });
    return created.id;
  });
  // Detail (with relation includes) is read after commit, outside the transaction connection.
  const ticket = await loadTicket(ticketId);
  const metrics = ticketMetrics(ticket);
  logger.info('ticket_submitted', {
    ticketId,
    requesterSub: ctx.sub,
    priority: ticket.priority,
    itemCount: metrics.itemCount,
    unitsRequested: metrics.unitsRequested,
    creditRequested: metrics.creditRequested,
  });
  return serializeTicketDetail(ticket, ctx);
}

/** GET /tickets/:id — read-only (no sweep, no transaction); row-level check first. */
export async function getTicket(ctx: AuthContext, id: string) {
  requireRole(ctx, ['admin', 'faculty_instructor'], 'Reading tickets');
  await loadReadableTicket(ctx, id);
  return respondWithTicket(ctx, id);
}

/** GET /tickets — only rows the caller may read (students: none). */
export async function listTickets(ctx: AuthContext, query: TicketQuery) {
  const { rows, total, byStatus } = await findTickets(buildTicketWhere(query, readableTicketsWhere(ctx)), query.limit, query.offset);
  return {
    data: rows.map((r) => serializeTicketSummary(r, ctx)),
    total,
    limit: query.limit,
    offset: query.offset,
    metrics: {
      byStatus: Object.fromEntries(byStatus.map((g) => [g.status, g._count._all])),
    },
  };
}

const CONTENT_FIELDS = ['title', 'description', 'projectName', 'priority', 'items'] as const;

/**
 * PUT /tickets/:id — edits the contents of a pending ticket and/or performs a review
 * transition (approve, reject, close). Both happen in one transaction.
 *  - Transitions (`status`) are admin-only (403 for anyone else).
 *  - Content edits: admin, or the faculty requester while the ticket is pending.
 *  - Any other caller gets 404 (row-level rule), the same as for a missing ticket.
 */
export async function updateTicket(ctx: AuthContext, id: string, input: UpdateTicketInput) {
  requireRole(ctx, ['admin', 'faculty_instructor'], 'Updating tickets');
  if (input.status !== undefined || input.rejectionReason !== undefined) {
    requireRole(ctx, ['admin'], 'Approving, rejecting or closing a ticket');
  }
  const current = await loadAccessibleTicket(ctx, id);
  const editsContent = CONTENT_FIELDS.some((f) => input[f] !== undefined);
  const target = input.status !== undefined && input.status !== current.status ? input.status : undefined;

  if (editsContent && current.status !== TicketStatus.pending) {
    throw conflict(`only pending tickets can be edited; ticket ${id} is ${current.status}`);
  }

  if (target) {
    if (target === TicketStatus.allocated) {
      throw conflict('tickets move to allocated only through POST /api/v1/assets/tickets/{ticket_id}/allocate');
    }
    if (!TRANSITIONS[current.status].includes(target)) {
      throw conflict(`cannot move ticket ${id} from ${current.status} to ${target}`);
    }
    if (target === TicketStatus.rejected && !input.rejectionReason) {
      throw badRequest('rejectionReason is required to reject a ticket');
    }
    if (target === TicketStatus.closed) {
      const outstanding = current.allocations.filter(
        (a) => a.status === AllocationStatus.checkedout || a.status === AllocationStatus.overdue,
      );
      if (outstanding.length > 0) {
        throw conflict('ticket still has physical devices checked out', { outstandingAllocationIds: outstanding.map((a) => a.id) });
      }
    }
  }

  // State changes record a directory person (reviewer / event actor) behind the verified token.
  const actor = await callerPerson(ctx);
  const fieldsEdited = CONTENT_FIELDS.filter((f) => input[f] !== undefined);

  await prisma.$transaction(async (tx) => {
    if (editsContent) {
      if (input.items) {
        await validateItems(input.items, tx);
        await tx.ticketItem.deleteMany({ where: { ticketId: id } });
        await tx.ticketItem.createMany({
          data: itemData(input.items).map((d) => ({
            ticketId: id,
            assetId: d.assetId,
            quantity: d.quantity,
            creditAmount: d.creditAmount,
            loanDays: d.loanDays,
            justification: d.justification,
          })),
        });
      }
      // Guarded by status so a concurrent approval cannot be followed by an edit.
      const edited = await tx.ticket.updateMany({
        where: { id, status: TicketStatus.pending },
        data: {
          title: input.title,
          description: input.description,
          projectName: input.projectName,
          priority: input.priority,
        },
      });
      if (edited.count !== 1) throw conflict(`ticket ${id} changed state concurrently`);
      await audit(tx, ctx, { action: 'ticket.edited', entityType: 'ticket', entityId: id, details: { fields: fieldsEdited } });
    }

    if (target) {
      const now = new Date();
      const data: Prisma.TicketUncheckedUpdateManyInput = { status: target };
      if (target === TicketStatus.approved || target === TicketStatus.rejected) {
        data.reviewedById = actor.id;
        data.reviewedAt = now;
        data.rejectionReason = target === TicketStatus.rejected ? input.rejectionReason : null;
      }
      if (target === TicketStatus.closed) data.closedAt = now;

      const moved = await tx.ticket.updateMany({ where: { id, status: current.status }, data });
      if (moved.count !== 1) throw conflict(`ticket ${id} changed state concurrently`);
      await recordEvent(
        tx,
        { ticketId: id, fromStatus: current.status, toStatus: target, note: input.note ?? input.rejectionReason ?? null },
        { personId: actor.id, sub: ctx.sub },
      );
      await audit(tx, ctx, {
        action: 'ticket.transition',
        entityType: 'ticket',
        entityId: id,
        details: { from: current.status, to: target },
      });
    } else if (editsContent) {
      await recordEvent(
        tx,
        {
          ticketId: id,
          fromStatus: TicketStatus.pending,
          toStatus: TicketStatus.pending,
          note: input.note ?? `edited: ${fieldsEdited.join(', ')}`,
        },
        { personId: actor.id, sub: ctx.sub },
      );
    }

    // Approval reserves (flags) the requested pools; rejection releases them.
    const assetIds = (await tx.ticketItem.findMany({ where: { ticketId: id }, select: { assetId: true } })).map(
      (i) => i.assetId,
    );
    const previousIds = current.items.map((i) => i.assetId);
    await refreshAssetStatuses(tx, [...new Set([...assetIds, ...previousIds])]);
  });

  if (target) logger.info('ticket_transition', { ticketId: id, from: current.status, to: target, actorSub: ctx.sub });
  if (editsContent) logger.info('ticket_edited', { ticketId: id, fields: fieldsEdited, actorSub: ctx.sub });

  // A faculty requester who just edited still may read the (still pending) ticket.
  return respondWithTicket(ctx, id);
}

/**
 * DELETE /tickets/:id — only pending requests, by admin or by the faculty requester (row-level
 * rule; others get 404). Reviewed tickets stay for the audit trail. The deletion itself is audited.
 */
export async function deleteTicket(ctx: AuthContext, id: string) {
  requireRole(ctx, ['admin', 'faculty_instructor'], 'Deleting tickets');
  const current = await loadAccessibleTicket(ctx, id);
  await prisma.$transaction(async (tx) => {
    const deleted = await tx.ticket.deleteMany({ where: { id, status: TicketStatus.pending } });
    if (deleted.count !== 1) {
      const existing = await tx.ticket.findUnique({ where: { id }, select: { status: true } });
      if (!existing) throw notFound(`ticket ${id} not found`);
      throw conflict(`only pending tickets can be deleted; ticket ${id} is ${existing.status}`);
    }
    await audit(tx, ctx, {
      action: 'ticket.deleted',
      entityType: 'ticket',
      entityId: id,
      details: { status: current.status, title: current.title, requesterSub: current.requesterSub },
    });
  });
  logger.info('ticket_deleted', { ticketId: id, actorSub: ctx.sub, byAdmin: isAdmin(ctx) });
}
