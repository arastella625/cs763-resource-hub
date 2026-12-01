// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — central authorization policy: the only place that knows the role model and the row-level read scopes
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import type { Prisma } from '../generated/prisma/client.js';
import { forbidden } from '../lib/errors.js';
import type { Principal, Role } from './principal.js';

// Role model (from the token claim "roles"):
//   admin               approves/rejects tickets, allocates, manages assets, processes returns, sees everything
//   faculty_instructor  creates tickets, reads/edits/deletes (while pending) only their own tickets,
//                       sees allocations of the courses/labs they are associated with
//   student             reads the asset catalog only
// Handlers and repositories call these functions; no other file compares role strings.

const has = (p: Principal, role: Role) => p.roles.includes(role);

export const isAdmin = (p: Principal) => has(p, 'admin');
export const isFaculty = (p: Principal) => has(p, 'faculty_instructor');

/** 403 for an authenticated caller who lacks the role for an admin-only operation. */
export function requireAdmin(p: Principal): void {
  if (!isAdmin(p)) throw forbidden();
}

export function requireFaculty(p: Principal): void {
  if (!isFaculty(p)) throw forbidden();
}

/** Only the admin role may approve or reject a ticket (the PUT state transition). */
export const canReview = isAdmin;

/** Closing a reviewed ticket: admin, or the requester of that ticket. */
export const canClose = (p: Principal, requesterSub: string) => isAdmin(p) || p.sub === requesterSub;

/** Editing content or deleting a ticket is limited to its requester (and the caller must be faculty). */
export const canModifyOwnTicket = (p: Principal, requesterSub: string) => isFaculty(p) && p.sub === requesterSub;

/**
 * Row-level read scope for tickets, applied inside the SQL WHERE (rule Z1).
 * Admin reads all; everyone else reads only tickets whose requester_sub is their own sub.
 */
export function ticketReadScope(p: Principal): Prisma.TicketWhereInput {
  return isAdmin(p) ? {} : { requesterSub: p.sub };
}

/**
 * Row-level read scope for allocations, applied inside the SQL WHERE.
 * Faculty see allocations of courses they teach and labs they advise (the local mock mapping
 * stored in Course.instructorId / ResearchLab.facultyAdvisorId) plus those of their own tickets.
 */
export function allocationReadScope(p: Principal): Prisma.AllocationWhereInput {
  if (isAdmin(p)) return {};
  const own: Prisma.AllocationWhereInput = { ticket: { requesterSub: p.sub } };
  if (!isFaculty(p)) return own;
  return { OR: [own, { course: { instructorId: p.sub } }, { lab: { facultyAdvisorId: p.sub } }] };
}

/** Course/lab a faculty member is associated with (mock directory): the only groups they may file tickets for. */
export const courseAssociation = (p: Principal): Prisma.CourseWhereInput => ({ instructorId: p.sub });
export const labAssociation = (p: Principal): Prisma.ResearchLabWhereInput => ({ facultyAdvisorId: p.sub });

/** Groups a caller may name in an allocation filter: admin any, everyone else only their own associations. */
export const courseReadScope = (p: Principal): Prisma.CourseWhereInput => (isAdmin(p) ? {} : courseAssociation(p));
export const labReadScope = (p: Principal): Prisma.ResearchLabWhereInput => (isAdmin(p) ? {} : labAssociation(p));

/** Key values (license keys, voucher codes, hardware tokens): admin and the allocation's requester only. */
export const canSeeKey = (p: Principal, requesterSub: string) => isAdmin(p) || p.sub === requesterSub;
