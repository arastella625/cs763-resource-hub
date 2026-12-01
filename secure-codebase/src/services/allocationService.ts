// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — allocation engine (admin only; tokens encrypted before they reach the database,
//                 every allocation audited) and caller-scoped, read-only allocation reporting
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client.js';
import { AllocationStatus, AssetCategory, TicketStatus } from '../generated/prisma/enums.js';
import { DEFAULT_CHECKOUT_PERIOD_DAYS, issueToken, kindOf } from '../lib/assetKinds.js';
import { conflict, notFound } from '../lib/errors.js';
import { encryptToken, maskToken } from '../lib/fieldCrypto.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import type { AuthContext } from '../middleware/authenticate.js';
import { buildAllocationWhere, findAllocations } from '../repositories/allocationRepository.js';
import { deductStock, refreshAssetStatuses } from '../repositories/assetRepository.js';
import { findTicketDetail, recordEvent } from '../repositories/ticketRepository.js';
import type { AllocateTicketInput, AllocationQuery } from '../validation/schemas.js';
import { callerPerson, isAdmin, readableAllocationsWhere, requireRole } from './access.js';
import { audit, auditTokenReveals } from './audit.js';
import {
  revealedAllocationIds,
  serializeAllocationRow,
  serializeTicketDetail,
  ticketMetrics,
  toNumber,
} from './serializers.js';

const DAY_MS = 86_400_000;

/**
 * POST /tickets/:id/allocate — the only code path that changes inventory for a request.
 * In a single transaction it claims the approved ticket, deducts every line from its pool
 * (all-or-nothing), and issues a license key / voucher code / hardware token per line.
 */
export async function allocateTicket(ctx: AuthContext, ticketId: string, input: AllocateTicketInput) {
  requireRole(ctx, ['admin'], 'Executing an allocation');
  const actor = await callerPerson(ctx);

  await prisma.$transaction(async (tx) => {
    const now = new Date();

    // Claim the ticket first: the status guard makes a second, concurrent allocate fail.
    const claimed = await tx.ticket.updateMany({
      where: { id: ticketId, status: TicketStatus.approved },
      data: { status: TicketStatus.allocated, allocatedById: actor.id, allocatedAt: now },
    });
    if (claimed.count !== 1) {
      const existing = await tx.ticket.findUnique({ where: { id: ticketId }, select: { status: true } });
      if (!existing) throw notFound(`ticket ${ticketId} not found`);
      throw conflict(`only approved tickets can be allocated; ticket ${ticketId} is ${existing.status}`);
    }

    // Flat queries only: relation includes inside an interactive transaction make Prisma
    // issue parallel queries on the single transaction connection.
    const t = await tx.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    const items = await tx.ticketItem.findMany({ where: { ticketId }, orderBy: { id: 'asc' } });
    const assets = await tx.asset.findMany({ where: { id: { in: items.map((i) => i.assetId) } } });
    const assetById = new Map(assets.map((a) => [a.id, a]));

    for (const item of items) {
      const asset = assetById.get(item.assetId)!;
      const kind = kindOf(asset.category);
      const credit = kind === 'voucher' ? (item.creditAmount ?? undefined) : undefined;

      const ok = await deductStock(tx, item.assetId, item.quantity, credit);
      if (!ok) {
        // Throwing rolls back every deduction made so far and the ticket claim.
        const fresh = await tx.asset.findUnique({ where: { id: item.assetId } });
        throw conflict(`insufficient inventory for asset ${item.assetId}`, {
          assetId: item.assetId,
          requestedUnits: item.quantity,
          availableStock: fresh?.retiredAt ? 0 : (fresh?.availableStock ?? 0),
          requestedCredit: toNumber(item.creditAmount),
          creditBalance: toNumber(fresh?.creditBalance),
        });
      }

      const loanDays = item.loanDays ?? asset.checkoutPeriodDays ?? DEFAULT_CHECKOUT_PERIOD_DAYS;
      // The key is encrypted before it reaches the database (allocation id bound as AAD) and
      // only the masked preview is stored next to it. The plaintext is never logged.
      const allocationId = randomUUID();
      const plaintext = issueToken(kind);
      await tx.allocation.create({
        data: {
          id: allocationId,
          ticketId,
          ticketItemId: item.id,
          assetId: item.assetId,
          courseId: t.courseId,
          labId: t.labId,
          quantity: item.quantity,
          creditAmount: credit ?? null,
          token: encryptToken(plaintext, allocationId),
          tokenPreview: maskToken(plaintext),
          status: kind === 'physical' ? AllocationStatus.checkedout : AllocationStatus.issued,
          allocatedById: actor.id,
          allocatedAt: now,
          dueAt: kind === 'physical' ? new Date(now.getTime() + loanDays * DAY_MS) : null,
        },
      });
      await audit(tx, ctx, {
        action: 'allocation.created',
        entityType: 'allocation',
        entityId: allocationId,
        details: { ticketId, assetId: item.assetId, quantity: item.quantity, creditAmount: toNumber(credit) },
      });
    }

    await recordEvent(
      tx,
      { ticketId, fromStatus: TicketStatus.approved, toStatus: TicketStatus.allocated, note: input.note ?? null },
      { personId: actor.id, sub: ctx.sub },
    );
    await audit(tx, ctx, {
      action: 'ticket.allocated',
      entityType: 'ticket',
      entityId: ticketId,
      details: { from: TicketStatus.approved, to: TicketStatus.allocated, allocations: items.length },
    });
    await refreshAssetStatuses(tx, [...assetById.keys()]);
  });

  const ticket = (await findTicketDetail(ticketId))!;
  const metrics = ticketMetrics(ticket);
  logger.info('ticket_allocated', {
    ticketId,
    actorSub: ctx.sub,
    allocations: ticket.allocations.length,
    unitsAllocated: metrics.unitsAllocated,
    creditAllocated: metrics.creditAllocated,
    hoursToAllocation: metrics.hoursToAllocation,
  });
  // The response carries the decrypted keys for the admin; that reveal is audited too.
  const body = serializeTicketDetail(ticket, ctx);
  await auditTokenReveals(ctx, revealedAllocationIds(body.allocations));
  return body;
}

type MetricRow = {
  status: AllocationStatus;
  quantity: number;
  creditAmount: Prisma.Decimal | null;
  asset: { category: AssetCategory };
};

function allocationMetrics(rows: MetricRow[]) {
  const m = {
    allocations: rows.length,
    activeAllocations: 0,
    checkedOutUnits: 0,
    overdueUnits: 0,
    returnedUnits: 0,
    licenseKeysIssued: 0,
    licenseSeatsIssued: 0,
    voucherCodesIssued: 0,
    voucherCreditIssued: 0,
  };
  for (const r of rows) {
    const kind = kindOf(r.asset.category);
    if (r.status !== AllocationStatus.returned) m.activeAllocations += 1;
    if (r.status === AllocationStatus.checkedout || r.status === AllocationStatus.overdue) m.checkedOutUnits += r.quantity;
    if (r.status === AllocationStatus.overdue) m.overdueUnits += r.quantity;
    if (r.status === AllocationStatus.returned) m.returnedUnits += r.quantity;
    if (kind === 'license') {
      m.licenseKeysIssued += 1;
      m.licenseSeatsIssued += r.quantity;
    }
    if (kind === 'voucher') {
      m.voucherCodesIssued += r.quantity;
      m.voucherCreditIssued += Number(r.creditAmount ?? 0);
    }
  }
  m.voucherCreditIssued = Math.round(m.voucherCreditIssued * 100) / 100;
  return m;
}

/**
 * GET /assets/allocations — allocations, checked-out metrics and issued keys per course or lab.
 * Read-only: no overdue sweep and no transaction (the scheduled job keeps statuses fresh). Rows
 * and metrics cover only allocations the caller may read; decrypted keys only where allowed.
 */
export async function listAllocations(ctx: AuthContext, query: AllocationQuery) {
  // A faculty member may name only a course they teach or a lab they advise; anything else is
  // indistinguishable from an unknown id (404).
  const own = isAdmin(ctx) ? {} : { sub: ctx.sub };
  let group: { type: 'course' | 'lab'; id: string; name: string } | null = null;
  if (query.courseId) {
    const course =
      ctx.role === 'student'
        ? null
        : await prisma.course.findFirst({ where: { id: query.courseId, instructor: own } });
    if (!course) throw notFound(`course ${query.courseId} not found or not visible to ${ctx.sub}`);
    group = { type: 'course', id: course.id, name: `${course.code}-${course.section} ${course.title}` };
  } else if (query.labId) {
    const lab =
      ctx.role === 'student'
        ? null
        : await prisma.researchLab.findFirst({ where: { id: query.labId, facultyAdvisor: own } });
    if (!lab) throw notFound(`lab ${query.labId} not found or not visible to ${ctx.sub}`);
    group = { type: 'lab', id: lab.id, name: lab.name };
  }

  const now = new Date();
  const where = buildAllocationWhere(query, readableAllocationsWhere(ctx));
  const { rows, total, all } = await findAllocations(where, query.limit, query.offset);
  const data = rows.map((r) => serializeAllocationRow(r, ctx, now));
  await auditTokenReveals(ctx, revealedAllocationIds(data));
  return {
    group,
    data,
    total,
    limit: query.limit,
    offset: query.offset,
    metrics: allocationMetrics(all),
  };
}
