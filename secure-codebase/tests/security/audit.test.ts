// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests (STRIDE T1 repudiation) — append-only audit log of writes and authorization failures, token sub in ticket events
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/lib/prisma.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { api, ASSETS, ticketFlow, TICKETS, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
let fx: Fixtures;
let t: Tokens;

beforeAll(async () => {
  fx = await createFixtures('audit');
  t = await tokensFor(fx);
});
afterAll(async () => {
  await fx?.cleanup();
});

const rows = (objectId: string) => prisma.auditLog.findMany({ where: { objectId }, orderBy: { createdAt: 'asc' } });

describe('audit log', () => {
  it('records asset create, update and delete with sub, action, object id and request id', async () => {
    const created = await api(app, t.admin).post(ASSETS).send({ name: `Audit ${fx.tag}`, category: 'hardware', department: fx.department, totalStock: 2 });
    const id = created.body.id as string;
    const reqId = created.headers['x-request-id'] as string;
    expect(reqId).toMatch(/^[0-9a-f-]{36}$/);
    await api(app, t.admin).put(`${ASSETS}/${id}`).send({ totalStock: 3 }).expect(200);
    await api(app, t.admin).delete(`${ASSETS}/${id}`).expect(204);

    const log = await rows(id);
    expect(log.map((r) => r.action)).toEqual(['asset.create', 'asset.update', 'asset.delete']);
    expect(log.every((r) => r.sub === fx.admin.id && r.objectType === 'asset' && r.outcome === 'success')).toBe(true);
    expect(log[0]!.requestId).toBe(reqId);
    expect(log.every((r) => r.requestId)).toBe(true);
  });

  it('records ticket create, transition, allocate and delete under the token sub', async () => {
    const id = await ticketFlow(app, t, { title: 'a', courseId: fx.course.id, items: [{ assetId: fx.license.id }] }, { allocate: true });
    const log = await rows(id);
    expect(log.map((r) => r.action)).toEqual(['ticket.create', 'ticket.update', 'ticket.allocate']);
    expect(log.map((r) => r.sub)).toEqual([fx.instructor.id, fx.admin.id, fx.admin.id]);

    const pending = (await api(app, t.instructor).post(TICKETS).send({ title: 'b', courseId: fx.course.id, items: [{ assetId: fx.license.id }] })).body.id;
    await api(app, t.instructor).delete(`${TICKETS}/${pending}`).expect(204);
    expect((await rows(pending)).map((r) => r.action)).toEqual(['ticket.create', 'ticket.delete']);
  });

  it('records authorization failures, including the sub of the denied caller', async () => {
    const id = (await api(app, t.instructor).post(TICKETS).send({ title: 'c', courseId: fx.course.id, items: [{ assetId: fx.license.id }] })).body.id;
    await api(app, t.student).post(ASSETS).send({ name: 'x', category: 'hardware', department: 'd', totalStock: 1 }).expect(403);
    await api(app, t.otherInstructor).get(`${TICKETS}/${id}`).expect(404);
    await api(app, t.instructor).put(`${TICKETS}/${id}`).send({ status: 'approved' }).expect(403);

    const denied = await prisma.auditLog.findMany({ where: { sub: { in: [t.studentSub, fx.otherInstructor.id, fx.instructor.id] }, outcome: { in: ['denied', 'not_found'] } } });
    expect(denied.some((r) => r.sub === t.studentSub && r.outcome === 'denied')).toBe(true);
    expect(denied.some((r) => r.sub === fx.otherInstructor.id && r.objectId === id && r.outcome === 'not_found')).toBe(true);
    expect(denied.some((r) => r.sub === fx.instructor.id && r.objectId === id && r.outcome === 'denied')).toBe(true);
  });

  it('is append-only at the database level', async () => {
    const any = await prisma.auditLog.findFirstOrThrow();
    await expect(prisma.auditLog.update({ where: { id: any.id }, data: { action: 'tampered' } })).rejects.toThrow();
    await expect(prisma.auditLog.delete({ where: { id: any.id } })).rejects.toThrow();
    await expect(prisma.auditLog.deleteMany({ where: { id: any.id } })).rejects.toThrow();
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: any.id } })).action).toBe(any.action);
  });

  it('never stores tokens or key values', async () => {
    const all = JSON.stringify(await prisma.auditLog.findMany({ where: { sub: { in: [fx.admin.id, fx.instructor.id] } } }));
    expect(all).not.toMatch(/(LIC|VCH|HW)-|v1:|eyJ/);
  });

  it('signs ticket events with the token sub (no spoofable actor)', async () => {
    const id = await ticketFlow(app, t, { title: 'e', courseId: fx.course.id, items: [{ assetId: fx.license.id }] });
    const events = await prisma.ticketEvent.findMany({ where: { ticketId: id }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.actorSub)).toEqual([fx.instructor.id, fx.admin.id]);
  });
});
