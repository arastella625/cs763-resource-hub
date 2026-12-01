// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — shapes rows into explicit DTOs; key values are decrypted only for callers the policy allows
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { canSeeKey } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import type { Allocation, Asset, Prisma } from '../generated/prisma/client.js';
import { AllocationStatus } from '../generated/prisma/enums.js';
import { kindOf } from '../lib/assetKinds.js';
import { allocationTokenAad, decryptField } from '../lib/crypto.js';
import type { TicketDetail, TicketListRow } from '../repositories/ticketRepository.js';

const HOUR_MS = 3_600_000;

export const toNumber = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const hoursBetween = (from: Date, to: Date) => Math.round(((to.getTime() - from.getTime()) / HOUR_MS) * 100) / 100;

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export function serializeAsset(asset: Asset, stats?: { active: number; overdue: number }) {
  const kind = kindOf(asset.category);
  const allocatedUnits = asset.totalStock - asset.availableStock;
  const creditTotal = toNumber(asset.creditTotal);
  const creditBalance = toNumber(asset.creditBalance);
  return {
    id: asset.id,
    name: asset.name,
    category: asset.category,
    kind,
    description: asset.description,
    department: asset.department,
    status: asset.status,
    totalStock: asset.totalStock,
    availableStock: asset.availableStock,
    checkoutPeriodDays: kind === 'physical' ? asset.checkoutPeriodDays : null,
    creditTotal: kind === 'voucher' ? creditTotal : null,
    creditBalance: kind === 'voucher' ? creditBalance : null,
    metrics: {
      allocatedUnits,
      utilizationPct: asset.totalStock === 0 ? 0 : Math.round((allocatedUnits / asset.totalStock) * 1000) / 10,
      activeAllocations: stats?.active ?? 0,
      overdueAllocations: stats?.overdue ?? 0,
      creditUsed:
        kind === 'voucher' && creditTotal !== null && creditBalance !== null
          ? Math.round((creditTotal - creditBalance) * 100) / 100
          : null,
    },
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Allocations
// ---------------------------------------------------------------------------

type AllocationRelations = {
  asset: { category: Asset['category'] } & Record<string, unknown>;
  ticket?: { id: string; title: string; projectName: string | null; status: string; requesterSub?: string };
  course?: Record<string, unknown> | null;
  lab?: Record<string, unknown> | null;
};
type AllocationInput = Allocation & AllocationRelations;

/** Check-out duration tracking for physical units; null for digital allocations. */
export function checkoutTracking(allocation: Allocation, category: Asset['category'], now = new Date()) {
  if (kindOf(category) !== 'physical') return null;
  const end = allocation.returnedAt ?? now;
  const overdueRef = allocation.dueAt && end > allocation.dueAt ? hoursBetween(allocation.dueAt, end) : 0;
  return {
    checkoutDurationHours: hoursBetween(allocation.allocatedAt, end),
    dueAt: allocation.dueAt,
    isOverdue: allocation.status === AllocationStatus.overdue,
    returnedLate: allocation.returnedAt != null && overdueRef > 0,
    overdueByHours: overdueRef,
    hoursRemaining:
      allocation.returnedAt == null && allocation.dueAt && allocation.dueAt > now
        ? hoursBetween(now, allocation.dueAt)
        : 0,
  };
}

/**
 * Returns the key value only to admin and to the requester of the allocation's ticket (rule C1/C5);
 * everyone else gets null. A value that fails authentication throws and the whole request is
 * refused: partial or unauthenticated plaintext is never returned.
 */
function revealToken(a: Allocation, principal: Principal, requesterSub: string): string | null {
  if (!canSeeKey(principal, requesterSub)) return null;
  return decryptField(a.token, allocationTokenAad(a.id));
}

/** Explicit column list: a new column on Allocation does not reach clients until it is added here. */
export function serializeAllocation(
  a: AllocationInput,
  viewer: { principal: Principal; requesterSub?: string },
  now = new Date(),
) {
  const requesterSub = viewer.requesterSub ?? a.ticket?.requesterSub ?? '';
  return {
    id: a.id,
    ticketId: a.ticketId,
    ticketItemId: a.ticketItemId,
    assetId: a.assetId,
    courseId: a.courseId,
    labId: a.labId,
    quantity: a.quantity,
    creditAmount: toNumber(a.creditAmount),
    token: revealToken(a, viewer.principal, requesterSub),
    status: a.status,
    allocatedBySub: a.allocatedBySub,
    allocatedAt: a.allocatedAt,
    dueAt: a.dueAt,
    returnedAt: a.returnedAt,
    returnedBySub: a.returnedBySub,
    returnNote: a.returnNote,
    asset: a.asset,
    ...(a.ticket ? { ticket: { id: a.ticket.id, title: a.ticket.title, projectName: a.ticket.projectName, status: a.ticket.status } } : {}),
    ...(a.course !== undefined ? { course: a.course } : {}),
    ...(a.lab !== undefined ? { lab: a.lab } : {}),
    kind: kindOf(a.asset.category),
    tracking: checkoutTracking(a, a.asset.category, now),
  };
}

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

function serializeItems(items: TicketListRow['items']) {
  return items.map((i) => ({ ...i, creditAmount: toNumber(i.creditAmount) }));
}

export function serializeTicketSummary(t: TicketListRow) {
  return {
    ...t,
    items: serializeItems(t.items),
    group: t.course
      ? { type: 'course' as const, id: t.course.id, name: `${t.course.code}-${t.course.section}` }
      : { type: 'lab' as const, id: t.lab!.id, name: t.lab!.name },
  };
}

export function ticketMetrics(t: TicketDetail, now = new Date()) {
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
  const outstandingPhysical = t.allocations.filter(
    (a) => a.status === AllocationStatus.checkedout || a.status === AllocationStatus.overdue,
  );
  return {
    itemCount: t.items.length,
    unitsRequested: sum(t.items.map((i) => i.quantity)),
    creditRequested: sum(t.items.map((i) => toNumber(i.creditAmount) ?? 0)),
    unitsAllocated: sum(t.allocations.map((a) => a.quantity)),
    creditAllocated: sum(t.allocations.map((a) => toNumber(a.creditAmount) ?? 0)),
    keysIssued: t.allocations.length,
    outstandingPhysicalUnits: sum(outstandingPhysical.map((a) => a.quantity)),
    unitsReturned: sum(t.allocations.filter((a) => a.status === AllocationStatus.returned).map((a) => a.quantity)),
    hoursToReview: t.reviewedAt ? hoursBetween(t.createdAt, t.reviewedAt) : null,
    hoursToAllocation: t.allocatedAt ? hoursBetween(t.createdAt, t.allocatedAt) : null,
    hoursOpen: hoursBetween(t.createdAt, t.closedAt ?? now),
    eventCount: t.events.length,
  };
}

export function serializeTicketDetail(t: TicketDetail, principal: Principal, now = new Date()) {
  return {
    ...serializeTicketSummary(t),
    allocations: t.allocations.map((a) => serializeAllocation(a, { principal, requesterSub: t.requesterSub }, now)),
    metrics: ticketMetrics(t, now),
  };
}
