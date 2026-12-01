// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — allocation engine (admin only, keys encrypted before storage) and allocation reporting scoped to the caller
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomUUID } from 'node:crypto';
import { courseReadScope, labReadScope, requireAdmin } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import { Prisma } from '../generated/prisma/client.js';
import { AllocationStatus, AssetCategory, TicketStatus } from '../generated/prisma/enums.js';
import { DEFAULT_CHECKOUT_PERIOD_DAYS, issueToken, kindOf } from '../lib/assetKinds.js';
import { recordAudit } from '../lib/audit.js';
import { allocationTokenAad, encryptField } from '../lib/crypto.js';
import { conflict, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { buildAllocationWhere, findAllocations } from '../repositories/allocationRepository.js';
import { deductStock, refreshAssetStatuses } from '../repositories/assetRepository.js';
import { findTicketDetail, recordEvent } from '../repositories/ticketRepository.js';
import type { AllocateTicketInput, AllocationQuery } from '../validation/schemas.js';
import { sweepOverdue } from './assetService.js';
import { serializeAllocation, serializeTicketDetail, toNumber } from './serializers.js';

const DAY_MS = 86_400_000;

/**
 * POST /tickets/:id/allocate — the only code path that changes inventory for a request.
 * In a single transaction it claims the approved ticket, deducts every line from its pool
 * (all-or-nothing), and issues a license key / voucher code / hardware token per line.
 */
export async function allocateTicket(p: Principal, ticketId: string, input: AllocateTicketInput) {
  requireAdmin(p);

  await prisma.$transaction(async (tx) => {
    const now = new Date();

    // Claim the ticket first: the status guard makes a second, concurrent allocate fail.
    const claimed = await tx.ticket.updateMany({
      where: { id: ticketId, status: TicketStatus.approved },
      data: { status: TicketStatus.allocated, allocatedBySub: p.sub, allocatedAt: now },
    });
    if (claimed.count !== 1) {
      const existing = await tx.ticket.findUnique({ where: { id: ticketId }, select: { status: true } });
      if (!existing) throw notFound();
      throw conflict(`Only approved tickets can be allocated; ticket is ${existing.status}`);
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
        throw conflict('Insufficient inventory', {
          assetId: item.assetId,
          requestedUnits: item.quantity,
          availableStock: fresh?.retiredAt ? 0 : (fresh?.availableStock ?? 0),
          requestedCredit: toNumber(item.creditAmount),
          creditBalance: toNumber(fresh?.creditBalance),
        });
      }

      const loanDays = item.loanDays ?? asset.checkoutPeriodDays ?? DEFAULT_CHECKOUT_PERIOD_DAYS;
      // The id is chosen here because it is the AAD that binds the ciphertext to this record.
      const allocationId = randomUUID();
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
          token: encryptField(issueToken(kind), allocationTokenAad(allocationId)),
          status: kind === 'physical' ? AllocationStatus.checkedout : AllocationStatus.issued,
          allocatedBySub: p.sub,
          allocatedAt: now,
          dueAt: kind === 'physical' ? new Date(now.getTime() + loanDays * DAY_MS) : null,
        },
      });
    }

    await recordEvent(tx, {
      ticketId,
      fromStatus: TicketStatus.approved,
      toStatus: TicketStatus.allocated,
      actorSub: p.sub,
      note: input.note ?? null,
    });
    await recordAudit(tx, { sub: p.sub, action: 'ticket.allocate', objectType: 'ticket', objectId: ticketId });
    await refreshAssetStatuses(tx, [...assetById.keys()]);
  });

  const body = serializeTicketDetail((await findTicketDetail(ticketId, p))!, p);
  logger.info('ticket_allocated', {
    ticketId,
    actorSub: p.sub,
    allocations: body.allocations.length,
    unitsAllocated: body.metrics.unitsAllocated,
    creditAllocated: body.metrics.creditAllocated,
    hoursToAllocation: body.metrics.hoursToAllocation,
  });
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
 * Rows and metrics cover only allocations the caller may read (scope is inside the WHERE); a
 * course or lab filter the caller is not associated with is the same 404 as an unknown id.
 */
export async function listAllocations(p: Principal, query: AllocationQuery) {
  await sweepOverdue();

  let group: { type: 'course' | 'lab'; id: string; name: string } | null = null;
  if (query.courseId) {
    const course = await prisma.course.findFirst({ where: { id: query.courseId, ...courseReadScope(p) } });
    if (!course) throw notFound();
    group = { type: 'course', id: course.id, name: `${course.code}-${course.section} ${course.title}` };
  } else if (query.labId) {
    const lab = await prisma.researchLab.findFirst({ where: { id: query.labId, ...labReadScope(p) } });
    if (!lab) throw notFound();
    group = { type: 'lab', id: lab.id, name: lab.name };
  }

  const now = new Date();
  const { rows, total, all } = await findAllocations(buildAllocationWhere(query, p), query.limit, query.offset);
  return {
    group,
    data: rows.map((r) => serializeAllocation(r, { principal: p }, now)),
    total,
    limit: query.limit,
    offset: query.offset,
    metrics: allocationMetrics(all),
  };
}
