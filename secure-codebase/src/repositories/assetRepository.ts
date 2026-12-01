// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — data access for assets: filters, lookups, atomic stock changes, status refresh, lock-friendly overdue flagging
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { Prisma } from '../generated/prisma/client.js';
import { AllocationStatus } from '../generated/prisma/enums.js';
import { allocationReadScope } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import { categoriesOfKind } from '../lib/assetKinds.js';
import { prisma } from '../lib/prisma.js';
import type { AssetQuery } from '../validation/schemas.js';

export type Db = Prisma.TransactionClient | typeof prisma;

export const ACTIVE_ALLOCATION_STATUSES: AllocationStatus[] = [
  AllocationStatus.checkedout,
  AllocationStatus.overdue,
  AllocationStatus.issued,
];

/**
 * The catalog itself is readable by every caller. The course/lab filter, however, reveals which group holds
 * which asset, so its subquery carries the caller's allocation read scope.
 */
export function buildAssetWhere(query: AssetQuery, principal: Principal): Prisma.AssetWhereInput {
  const and: Prisma.AssetWhereInput[] = [{ retiredAt: null }];

  if (query.category) and.push({ category: { in: query.category } });
  if (query.kind) and.push({ category: { in: categoriesOfKind(query.kind) } });
  if (query.status) and.push({ status: { in: query.status } });
  if (query.department) and.push({ department: { contains: query.department, mode: 'insensitive' } });
  if (query.q) {
    and.push({
      OR: [
        { name: { contains: query.q, mode: 'insensitive' } },
        { description: { contains: query.q, mode: 'insensitive' } },
      ],
    });
  }
  if (query.available === true) and.push({ availableStock: { gt: 0 } });
  if (query.available === false) and.push({ availableStock: 0 });
  if (query.courseId || query.labId) {
    and.push({
      allocations: {
        some: {
          AND: [allocationReadScope(principal)],
          status: { in: ACTIVE_ALLOCATION_STATUSES },
          ...(query.courseId ? { courseId: query.courseId } : {}),
          ...(query.labId ? { labId: query.labId } : {}),
        },
      },
    });
  }
  return { AND: and };
}

export async function findAssets(where: Prisma.AssetWhereInput, limit: number, offset: number) {
  const [rows, total] = await Promise.all([
    prisma.asset.findMany({ where, orderBy: [{ category: 'asc' }, { name: 'asc' }], take: limit, skip: offset }),
    prisma.asset.count({ where }),
  ]);
  return { rows, total };
}

export function findActiveAsset(id: string, db: Db = prisma) {
  return db.asset.findFirst({ where: { id, retiredAt: null } });
}

/** Active-allocation counts per asset, used for availability metrics. */
export async function allocationStatsByAsset(assetIds: string[]) {
  if (assetIds.length === 0) return new Map<string, { active: number; overdue: number }>();
  const grouped = await prisma.allocation.groupBy({
    by: ['assetId', 'status'],
    where: { assetId: { in: assetIds }, status: { in: ACTIVE_ALLOCATION_STATUSES } },
    _count: { _all: true },
  });
  const stats = new Map<string, { active: number; overdue: number }>();
  for (const g of grouped) {
    const s = stats.get(g.assetId) ?? { active: 0, overdue: 0 };
    s.active += g._count._all;
    if (g.status === AllocationStatus.overdue) s.overdue += g._count._all;
    stats.set(g.assetId, s);
  }
  return stats;
}

/**
 * Atomically takes `quantity` units (and `credit` for vouchers) out of the pool.
 * The WHERE clause makes the check-and-decrement a single row update, so concurrent
 * allocations can never drive stock or credit below zero. Returns false if the pool
 * does not hold enough.
 */
export async function deductStock(db: Db, assetId: string, quantity: number, credit?: Prisma.Decimal) {
  const result = await db.asset.updateMany({
    where: {
      id: assetId,
      retiredAt: null,
      availableStock: { gte: quantity },
      ...(credit ? { creditBalance: { gte: credit } } : {}),
    },
    data: {
      availableStock: { decrement: quantity },
      ...(credit ? { creditBalance: { decrement: credit } } : {}),
    },
  });
  return result.count === 1;
}

export function restoreStock(db: Db, assetId: string, quantity: number) {
  return db.asset.update({ where: { id: assetId }, data: { availableStock: { increment: quantity } } });
}

/**
 * Recomputes the pool status flag. Precedence: overdue (a unit is out past its due date)
 * > checkedout (no units left in the pool) > reserved (an approved ticket is waiting for
 * allocation) > available. With no ids, every active asset is refreshed.
 */
export function refreshAssetStatuses(db: Db, assetIds?: string[]) {
  const filter =
    assetIds === undefined ? Prisma.empty : Prisma.sql`AND a2."id" = ANY(${assetIds}::uuid[])`;
  return db.$executeRaw`
    UPDATE "Asset" a SET "status" = s.next_status, "updatedAt" = NOW()
    FROM (
      SELECT a2."id",
        (CASE
          WHEN EXISTS (SELECT 1 FROM "Allocation" al WHERE al."assetId" = a2."id" AND al."status" = 'overdue') THEN 'overdue'
          WHEN a2."availableStock" = 0 THEN 'checkedout'
          WHEN EXISTS (
            SELECT 1 FROM "TicketItem" ti JOIN "Ticket" t ON t."id" = ti."ticketId"
            WHERE ti."assetId" = a2."id" AND t."status" = 'approved'
          ) THEN 'reserved'
          ELSE 'available'
        END)::"AssetStatus" AS next_status
      FROM "Asset" a2
      WHERE a2."retiredAt" IS NULL ${filter}
    ) s
    WHERE s."id" = a."id" AND a."status" <> s.next_status`;
}

/** True when at least one checked-out unit is past its due date. A plain read: no locks, no write. */
export async function hasOverdueCandidates(db: Db, now = new Date()) {
  const row = await db.allocation.findFirst({
    where: { status: AllocationStatus.checkedout, dueAt: { lt: now } },
    select: { id: true },
  });
  return row !== null;
}

/**
 * Flags checked-out physical units whose due date has passed. Rows that another transaction
 * (the allocation engine, a return) holds locked are skipped and picked up by the next sweep,
 * so the sweep never waits on them. Returns the affected asset ids.
 */
export async function markOverdueAllocations(db: Db, now = new Date()) {
  const rows = await db.$queryRaw<{ assetId: string }[]>`
    UPDATE "Allocation" SET "status" = 'overdue'::"AllocationStatus"
    WHERE "id" IN (
      SELECT "id" FROM "Allocation"
      WHERE "status" = 'checkedout'::"AllocationStatus" AND "dueAt" < ${now.toISOString()}::timestamp
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "assetId"`;
  return [...new Set(rows.map((r) => r.assetId))];
}
