// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — shapes database rows into API responses with explicit field allow-lists
//                 (CWE-200/T3): no object spreads, masked license keys unless the viewer may see them,
//                 other users' ids/emails only for admins, roles never
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { Allocation, Asset, Prisma } from '../generated/prisma/client.js';
import { AllocationStatus } from '../generated/prisma/enums.js';
import { kindOf } from '../lib/assetKinds.js';
import { decryptToken } from '../lib/fieldCrypto.js';
import { HttpError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { AuthContext } from '../middleware/authenticate.js';
import type { AllocationRow } from '../repositories/allocationRepository.js';
import type { TicketDetail, TicketListRow } from '../repositories/ticketRepository.js';
import { canRevealToken, isAdmin } from './access.js';

const HOUR_MS = 3_600_000;

export const toNumber = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const hoursBetween = (from: Date, to: Date) => Math.round(((to.getTime() - from.getTime()) / HOUR_MS) * 100) / 100;

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

type PersonRef = { id: string; name: string; email: string; sub: string | null } | null;

/**
 * A person as seen by `viewer`: admins and the person themself get id, name and email; everyone
 * else gets the display name only. Roles and token subjects are never returned.
 */
export function personView(p: PersonRef, viewer: AuthContext) {
  if (!p) return null;
  if (isAdmin(viewer) || (p.sub !== null && p.sub === viewer.sub)) return { id: p.id, name: p.name, email: p.email };
  return { name: p.name };
}

// ---------------------------------------------------------------------------
// Assets (catalog data: readable by any authenticated caller)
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
 * The token field of an allocation for this viewer: the decrypted key only when `canRevealToken`
 * allows it, otherwise the stored masked preview (decryption is not even attempted).
 */
function tokenFor(a: Allocation, viewer: AuthContext, ticketRequesterSub: string | null) {
  if (!canRevealToken(viewer, a, ticketRequesterSub)) return { value: a.tokenPreview, revealed: false };
  try {
    return { value: decryptToken(a.token, a.id), revealed: true };
  } catch (err) {
    logger.error('token_decrypt_failed', { allocationId: a.id, reason: err instanceof Error ? err.message : 'unknown' });
    throw new HttpError(500, 'stored token could not be decrypted');
  }
}

type AllocationInput = Allocation & {
  asset: { id: string; name: string; category: Asset['category']; department?: string };
  allocatedBy?: PersonRef;
  returnedBy?: PersonRef;
  ticket?: { id: string; title: string; projectName: string | null; status: string };
  course?: { id: string; code: string; section: string; title: string } | null;
  lab?: { id: string; name: string } | null;
};

/**
 * One allocation for `viewer`. `ticketRequesterSub` is the submitter of the allocation's ticket
 * (decides whether the decrypted key may be shown). Relation summaries appear when loaded.
 */
export function serializeAllocation(
  a: AllocationInput,
  viewer: AuthContext,
  ticketRequesterSub: string | null,
  now = new Date(),
) {
  const token = tokenFor(a, viewer, ticketRequesterSub);
  return {
    id: a.id,
    ticketId: a.ticketId,
    ticketItemId: a.ticketItemId,
    assetId: a.assetId,
    courseId: a.courseId,
    labId: a.labId,
    kind: kindOf(a.asset.category),
    quantity: a.quantity,
    creditAmount: toNumber(a.creditAmount),
    status: a.status,
    token: token.value,
    tokenRevealed: token.revealed,
    allocatedAt: a.allocatedAt,
    dueAt: a.dueAt,
    returnedAt: a.returnedAt,
    returnNote: a.returnNote,
    allocatedBy: a.allocatedBy === undefined ? undefined : personView(a.allocatedBy, viewer),
    returnedBy: a.returnedBy === undefined ? undefined : personView(a.returnedBy, viewer),
    tracking: checkoutTracking(a, a.asset.category, now),
    asset: { id: a.asset.id, name: a.asset.name, category: a.asset.category, department: a.asset.department },
    ticket: a.ticket
      ? { id: a.ticket.id, title: a.ticket.title, projectName: a.ticket.projectName, status: a.ticket.status }
      : undefined,
    course:
      a.course === undefined
        ? undefined
        : a.course && { id: a.course.id, code: a.course.code, section: a.course.section, title: a.course.title },
    lab: a.lab === undefined ? undefined : a.lab && { id: a.lab.id, name: a.lab.name },
  };
}

/** Allocation listing row (includes its ticket, so the requester is known). */
export const serializeAllocationRow = (a: AllocationRow, viewer: AuthContext, now = new Date()) =>
  serializeAllocation(a, viewer, a.ticket.requesterSub, now);

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

function serializeItems(items: TicketListRow['items']) {
  return items.map((i) => ({
    id: i.id,
    assetId: i.assetId,
    asset: { id: i.asset.id, name: i.asset.name, category: i.asset.category },
    quantity: i.quantity,
    creditAmount: toNumber(i.creditAmount),
    loanDays: i.loanDays,
    justification: i.justification,
  }));
}

function ticketFields(t: TicketListRow, viewer: AuthContext, detail: TicketDetail | null, now: Date) {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    projectName: t.projectName,
    priority: t.priority,
    status: t.status,
    requester: personView(t.requester, viewer),
    courseId: t.courseId,
    labId: t.labId,
    course: t.course
      ? { id: t.course.id, code: t.course.code, title: t.course.title, section: t.course.section, term: t.course.term }
      : null,
    lab: t.lab ? { id: t.lab.id, name: t.lab.name } : null,
    group: t.course
      ? { type: 'course' as const, id: t.course.id, name: `${t.course.code}-${t.course.section}` }
      : { type: 'lab' as const, id: t.lab!.id, name: t.lab!.name },
    items: serializeItems(t.items),
    rejectionReason: t.rejectionReason,
    reviewedAt: t.reviewedAt,
    allocatedAt: t.allocatedAt,
    closedAt: t.closedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    // Detail-only fields (omitted from listings).
    reviewedBy: detail ? personView(detail.reviewedBy, viewer) : undefined,
    allocatedBy: detail ? personView(detail.allocatedBy, viewer) : undefined,
    events: detail?.events.map((e) => ({
      id: e.id,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      createdAt: e.createdAt,
      actor: personView(e.actor, viewer),
    })),
    allocations: detail?.allocations.map((a) => serializeAllocation(a, viewer, detail.requesterSub, now)),
    metrics: detail ? ticketMetrics(detail, now) : undefined,
  };
}

export const serializeTicketSummary = (t: TicketListRow, viewer: AuthContext) => ticketFields(t, viewer, null, new Date());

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

export const serializeTicketDetail = (t: TicketDetail, viewer: AuthContext, now = new Date()) =>
  ticketFields(t, viewer, t, now);

/** Ids of allocations whose decrypted token is in a serialized response (for the reveal audit). */
export const revealedAllocationIds = (allocations: { id: string; tokenRevealed: boolean }[] | undefined) =>
  (allocations ?? []).filter((a) => a.tokenRevealed).map((a) => a.id);
