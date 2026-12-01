// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — bearer tokens for each role and small API helpers shared by the integration tests
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { createApp } from '../../src/app.js';
import type { Fixtures } from './fixtures.js';
import { tokenFor } from './auth.js';

export const TICKETS = '/api/v1/assets/tickets';
export const ASSETS = '/api/v1/assets';
export const ALLOCATIONS = '/api/v1/assets/allocations';

type App = ReturnType<typeof createApp>;

/** One token per actor of the fixtures. `sub` is the person id, so the mock course/lab mapping applies. */
export async function tokensFor(fx: Fixtures) {
  const studentSub = randomUUID();
  return {
    admin: await tokenFor(fx.admin.id, ['admin']),
    director: await tokenFor(fx.itDirector.id, ['admin']),
    instructor: await tokenFor(fx.instructor.id, ['faculty_instructor']),
    otherInstructor: await tokenFor(fx.otherInstructor.id, ['faculty_instructor']),
    advisor: await tokenFor(fx.advisor.id, ['faculty_instructor']),
    student: await tokenFor(studentSub, ['student']),
    studentSub,
  };
}
export type Tokens = Awaited<ReturnType<typeof tokensFor>>;

export function api(app: App, token: string) {
  const authed = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  return {
    get: (url: string) => authed(request(app).get(url)),
    post: (url: string) => authed(request(app).post(url)),
    put: (url: string) => authed(request(app).put(url)),
    delete: (url: string) => authed(request(app).delete(url)),
  };
}

/** Creates a ticket as `token`, approves it and (optionally) allocates it as admin. Returns the ticket id. */
export async function ticketFlow(
  app: App,
  t: Tokens,
  body: Record<string, unknown>,
  { owner = t.instructor, approve = true, allocate = false } = {},
) {
  const created = await api(app, owner).post(TICKETS).send(body);
  if (created.status !== 201) throw new Error(`ticket creation failed with ${created.status}`);
  const id = created.body.id as string;
  if (approve) await api(app, t.admin).put(`${TICKETS}/${id}`).send({ status: 'approved' }).expect(200);
  if (allocate) await api(app, t.admin).post(`${TICKETS}/${id}/allocate`).send({}).expect(200);
  return id;
}
