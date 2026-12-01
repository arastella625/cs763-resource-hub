// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — data access for allocations: filters, includes (with the ticket requester for key reveal), listing
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import type { Prisma } from '../generated/prisma/client.js';
import type { AllocationStatus } from '../generated/prisma/enums.js';
import { prisma } from '../lib/prisma.js';
import type { AllocationQuery } from '../validation/schemas.js';
import { ACTIVE_ALLOCATION_STATUSES } from './assetRepository.js';

const personRef = { select: { id: true, name: true, email: true, sub: true } } as const;

export const allocationInclude = {
  asset: { select: { id: true, name: true, category: true, department: true } },
  // requesterSub decides whether the caller may see the decrypted token; it is not serialized.
  ticket: { select: { id: true, title: true, projectName: true, status: true, requesterSub: true } },
  course: { select: { id: true, code: true, section: true, title: true } },
  lab: { select: { id: true, name: true } },
  allocatedBy: personRef,
  returnedBy: personRef,
} satisfies Prisma.AllocationInclude;

export type AllocationRow = Prisma.AllocationGetPayload<{ include: typeof allocationInclude }>;

/** `scope` is the caller's row-level filter (access.readableAllocationsWhere); it is always ANDed in. */
export function buildAllocationWhere(query: AllocationQuery, scope: Prisma.AllocationWhereInput): Prisma.AllocationWhereInput {
  const and: Prisma.AllocationWhereInput[] = [scope];

  const status = query.status ?? 'active';
  if (status === 'active') and.push({ status: { in: ACTIVE_ALLOCATION_STATUSES } });
  else if (Array.isArray(status)) and.push({ status: { in: status as AllocationStatus[] } });

  if (query.courseId) and.push({ courseId: query.courseId });
  if (query.labId) and.push({ labId: query.labId });
  if (query.assetId) and.push({ assetId: query.assetId });
  if (query.ticketId) and.push({ ticketId: query.ticketId });
  if (query.category) and.push({ asset: { category: { in: query.category } } });
  return { AND: and };
}

export async function findAllocations(where: Prisma.AllocationWhereInput, limit: number, offset: number) {
  const [rows, total, all] = await Promise.all([
    prisma.allocation.findMany({
      where,
      include: allocationInclude,
      orderBy: [{ allocatedAt: 'desc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    }),
    prisma.allocation.count({ where }),
    // Light projection of the whole filtered set for the metrics block.
    prisma.allocation.findMany({
      where,
      select: { status: true, quantity: true, creditAmount: true, asset: { select: { category: true } } },
    }),
  ]);
  return { rows, total, all };
}
