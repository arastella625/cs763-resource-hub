// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — help desk ticket pipeline with row-level authorization, token-sub identity and audit rows
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { Prisma } from '../generated/prisma/client.js';
import {
  canClose,
  canModifyOwnTicket,
  canReview,
  courseAssociation,
  labAssociation,
  requireFaculty,
  ticketReadScope,
} from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import { AllocationStatus, TicketStatus } from '../generated/prisma/enums.js';
import { kindOf } from '../lib/assetKinds.js';
import { recordAudit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { type Db, refreshAssetStatuses } from '../repositories/assetRepository.js';
import { buildTicketWhere, findTicketDetail, findTickets, recordEvent } from '../repositories/ticketRepository.js';
import type { CreateTicketInput, TicketItemInput, TicketQuery, UpdateTicketInput } from '../validation/schemas.js';
import { sweepOverdue } from './assetService.js';
import { serializeTicketDetail, serializeTicketSummary } from './serializers.js';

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

/** One query with the caller's read scope; a ticket the caller may not read is indistinguishable from a missing one. */
async function loadTicket(id: string, p: Principal, db: Db = prisma) {
  const ticket = await findTicketDetail(id, p, db);
  if (!ticket) throw notFound();
  return ticket;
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

export async function createTicket(p: Principal, input: CreateTicketInput) {
  requireFaculty(p);

  // Requests come from the course instructor or the lab's faculty advisor, per the local mock
  // directory. The association is part of the query; an unknown group and someone else's group
  // give the same 403 so ids cannot be probed.
  const group = input.courseId
    ? await prisma.course.findFirst({ where: { id: input.courseId, ...courseAssociation(p) }, select: { id: true } })
    : await prisma.researchLab.findFirst({ where: { id: input.labId!, ...labAssociation(p) }, select: { id: true } });
  if (!group) throw forbidden();

  const ticketId = await prisma.$transaction(async (tx) => {
    await validateItems(input.items, tx);
    const created = await tx.ticket.create({
      data: {
        title: input.title,
        description: input.description ?? null,
        projectName: input.projectName ?? null,
        priority: input.priority,
        requesterSub: p.sub, // identity comes only from the verified token
        courseId: input.courseId ?? null,
        labId: input.labId ?? null,
        items: { create: itemData(input.items) },
      },
    });
    await recordEvent(tx, { ticketId: created.id, fromStatus: null, toStatus: TicketStatus.pending, actorSub: p.sub, note: 'submitted' });
    await recordAudit(tx, { sub: p.sub, action: 'ticket.create', objectType: 'ticket', objectId: created.id });
    return created.id;
  });
  // Detail (with relation includes) is read after commit, outside the transaction connection.
  const ticket = await loadTicket(ticketId, p);

  const body = serializeTicketDetail(ticket, p);
  logger.info('ticket_submitted', {
    ticketId: ticket.id,
    requesterSub: p.sub,
    group: body.group,
    priority: ticket.priority,
    itemCount: body.metrics.itemCount,
    unitsRequested: body.metrics.unitsRequested,
    creditRequested: body.metrics.creditRequested,
  });
  return body;
}

export async function getTicket(p: Principal, id: string) {
  await sweepOverdue();
  return serializeTicketDetail(await loadTicket(id, p), p);
}

export async function listTickets(p: Principal, query: TicketQuery) {
  const { rows, total, byStatus } = await findTickets(buildTicketWhere(query, p), query.limit, query.offset);
  return {
    data: rows.map(serializeTicketSummary),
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
 * PUT /tickets/:id — edits the contents of a pending ticket (its requester only) and/or performs a
 * review transition (approve or reject: admin only; close: admin or the requester).
 * A ticket the caller cannot read is 404; a readable ticket without the needed role is 403.
 */
export async function updateTicket(p: Principal, id: string, input: UpdateTicketInput) {
  const current = await loadTicket(id, p);
  const editsContent = CONTENT_FIELDS.some((f) => input[f] !== undefined);
  const target = input.status !== undefined && input.status !== current.status ? input.status : undefined;

  if (editsContent) {
    if (!canModifyOwnTicket(p, current.requesterSub)) throw forbidden();
    if (current.status !== TicketStatus.pending) throw conflict(`Only pending tickets can be edited; ticket is ${current.status}`);
  }

  if (target) {
    if (target === TicketStatus.approved || target === TicketStatus.rejected) {
      if (!canReview(p)) throw forbidden();
    } else if (!canClose(p, current.requesterSub)) {
      throw forbidden();
    }
    if (target === TicketStatus.allocated) {
      throw conflict('Tickets move to allocated only through POST /api/v1/assets/tickets/{ticket_id}/allocate');
    }
    if (!TRANSITIONS[current.status].includes(target)) {
      throw conflict(`Cannot move ticket from ${current.status} to ${target}`, {
        allowed: TRANSITIONS[current.status],
      });
    }
    if (target === TicketStatus.rejected && !input.rejectionReason) {
      throw badRequest('rejectionReason is required to reject a ticket');
    }
    if (target === TicketStatus.closed) {
      const outstanding = current.allocations.filter(
        (a) => a.status === AllocationStatus.checkedout || a.status === AllocationStatus.overdue,
      );
      if (outstanding.length > 0) {
        throw conflict('Ticket still has physical devices checked out; return them first', {
          outstandingAllocationIds: outstanding.map((a) => a.id),
        });
      }
    }
  }

  await prisma.$transaction(async (tx) => {
    if (editsContent) {
      if (input.items) {
        await validateItems(input.items, tx);
        await tx.ticketItem.deleteMany({ where: { ticketId: id } });
        await tx.ticketItem.createMany({ data: itemData(input.items).map((d) => ({ ...d, ticketId: id })) });
      }
      // Guarded by status and owner so a concurrent approval cannot be followed by an edit.
      const edited = await tx.ticket.updateMany({
        where: { id, status: TicketStatus.pending, requesterSub: p.sub },
        data: {
          title: input.title,
          description: input.description,
          projectName: input.projectName,
          priority: input.priority,
        },
      });
      if (edited.count !== 1) throw conflict('Ticket changed state concurrently; reload and retry');
    }

    if (target) {
      const now = new Date();
      const data: Prisma.TicketUncheckedUpdateManyInput = { status: target };
      if (target === TicketStatus.approved || target === TicketStatus.rejected) {
        data.reviewedBySub = p.sub;
        data.reviewedAt = now;
        data.rejectionReason = target === TicketStatus.rejected ? input.rejectionReason : null;
      }
      if (target === TicketStatus.closed) data.closedAt = now;

      const moved = await tx.ticket.updateMany({
        where: { AND: [{ id, status: current.status }, ticketReadScope(p)] },
        data,
      });
      if (moved.count !== 1) throw conflict('Ticket changed state concurrently; reload and retry');
      await recordEvent(tx, {
        ticketId: id,
        fromStatus: current.status,
        toStatus: target,
        actorSub: p.sub,
        note: input.note ?? input.rejectionReason ?? null,
      });
    } else if (editsContent) {
      await recordEvent(tx, {
        ticketId: id,
        fromStatus: TicketStatus.pending,
        toStatus: TicketStatus.pending,
        actorSub: p.sub,
        note: input.note ?? `edited: ${CONTENT_FIELDS.filter((f) => input[f] !== undefined).join(', ')}`,
      });
    }
    await recordAudit(tx, { sub: p.sub, action: 'ticket.update', objectType: 'ticket', objectId: id });

    // Approval reserves (flags) the requested pools; rejection releases them.
    const assetIds = (await tx.ticketItem.findMany({ where: { ticketId: id }, select: { assetId: true } })).map(
      (i) => i.assetId,
    );
    const previousIds = current.items.map((i) => i.assetId);
    await refreshAssetStatuses(tx, [...new Set([...assetIds, ...previousIds])]);
  });

  const body = serializeTicketDetail(await loadTicket(id, p), p);
  if (target) {
    logger.info('ticket_transition', {
      ticketId: id,
      from: current.status,
      to: target,
      actorSub: p.sub,
      hoursToReview: body.metrics.hoursToReview,
      hoursOpen: body.metrics.hoursOpen,
    });
  }
  if (editsContent) logger.info('ticket_edited', { ticketId: id, fields: CONTENT_FIELDS.filter((f) => input[f] !== undefined) });
  return body;
}

/** Only the requester can delete, and only while pending; anything reviewed stays for the audit trail. */
export async function deleteTicket(p: Principal, id: string) {
  const current = await prisma.ticket.findFirst({
    where: { AND: [{ id }, ticketReadScope(p)] },
    select: { status: true, requesterSub: true },
  });
  if (!current) throw notFound();
  if (!canModifyOwnTicket(p, current.requesterSub)) throw forbidden();

  await prisma.$transaction(async (tx) => {
    const deleted = await tx.ticket.deleteMany({ where: { id, status: TicketStatus.pending, requesterSub: p.sub } });
    if (deleted.count !== 1) throw conflict(`Only pending tickets can be deleted; ticket is ${current.status}`);
    await recordAudit(tx, { sub: p.sub, action: 'ticket.delete', objectType: 'ticket', objectId: id });
  });
  logger.info('ticket_deleted', { ticketId: id });
}
