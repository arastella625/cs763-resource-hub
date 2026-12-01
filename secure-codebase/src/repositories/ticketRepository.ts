// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — data access for help desk tickets: the caller's read scope is part of every query; no person data is joined
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import type { Prisma } from '../generated/prisma/client.js';
import { TicketStatus } from '../generated/prisma/enums.js';
import { prisma } from '../lib/prisma.js';
import type { Principal } from '../auth/principal.js';
import { ticketReadScope } from '../auth/policy.js';
import type { TicketQuery } from '../validation/schemas.js';
import type { Db } from './assetRepository.js';

/** Statuses listed when no status filter is given ("active requests"). */
export const ACTIVE_TICKET_STATUSES: TicketStatus[] = [
  TicketStatus.pending,
  TicketStatus.approved,
  TicketStatus.allocated,
];

export const ticketListInclude = {
  course: { select: { id: true, code: true, title: true, section: true, term: true } },
  lab: { select: { id: true, name: true } },
  items: {
    include: { asset: { select: { id: true, name: true, category: true } } },
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.TicketInclude;

export const ticketDetailInclude = {
  ...ticketListInclude,
  events: { orderBy: { createdAt: 'asc' } },
  allocations: {
    include: { asset: { select: { id: true, name: true, category: true } } },
    orderBy: { allocatedAt: 'asc' },
  },
} satisfies Prisma.TicketInclude;

export type TicketDetail = Prisma.TicketGetPayload<{ include: typeof ticketDetailInclude }>;
export type TicketListRow = Prisma.TicketGetPayload<{ include: typeof ticketListInclude }>;

/** The read scope is ANDed first, so no filter combination can reach another caller's tickets. */
export function buildTicketWhere(query: TicketQuery, principal: Principal): Prisma.TicketWhereInput {
  const and: Prisma.TicketWhereInput[] = [ticketReadScope(principal), { status: { in: query.status ?? ACTIVE_TICKET_STATUSES } }];

  if (query.priority) and.push({ priority: { in: query.priority } });
  if (query.courseId) and.push({ courseId: query.courseId });
  if (query.labId) and.push({ labId: query.labId });
  if (query.requesterSub) and.push({ requesterSub: query.requesterSub });
  if (query.courseCode) and.push({ course: { code: { equals: query.courseCode, mode: 'insensitive' } } });
  if (query.section) and.push({ course: { section: { equals: query.section, mode: 'insensitive' } } });
  if (query.project) {
    and.push({
      OR: [
        { projectName: { contains: query.project, mode: 'insensitive' } },
        { lab: { name: { contains: query.project, mode: 'insensitive' } } },
      ],
    });
  }
  if (query.category) and.push({ items: { some: { asset: { category: { in: query.category } } } } });
  if (query.assetId) and.push({ items: { some: { assetId: query.assetId } } });
  return { AND: and };
}

export async function findTickets(where: Prisma.TicketWhereInput, limit: number, offset: number) {
  const [rows, total, byStatus] = await Promise.all([
    prisma.ticket.findMany({
      where,
      include: ticketListInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    }),
    prisma.ticket.count({ where }),
    prisma.ticket.groupBy({ by: ['status'], where, _count: { _all: true } }),
  ]);
  return { rows, total, byStatus };
}

/** Single-record read: id AND the caller's read scope in one query; null means missing or not readable. */
export function findTicketDetail(id: string, principal: Principal, db: Db = prisma) {
  return db.ticket.findFirst({ where: { AND: [{ id }, ticketReadScope(principal)] }, include: ticketDetailInclude });
}

export function recordEvent(
  db: Db,
  event: { ticketId: string; fromStatus: TicketStatus | null; toStatus: TicketStatus; actorSub: string; note?: string | null },
) {
  return db.ticketEvent.create({
    data: {
      ticketId: event.ticketId,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      actorSub: event.actorSub,
      note: event.note ?? null,
    },
  });
}
