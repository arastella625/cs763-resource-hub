// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests T2 — row-level authorization on tickets and allocations, role checks, identity from the token only, no person data in responses
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/lib/prisma.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { ALLOCATIONS, api, ASSETS, ticketFlow, TICKETS, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
const UNKNOWN = '00000000-0000-4000-8000-000000000000';
let fx: Fixtures;
let t: Tokens;

beforeAll(async () => {
  fx = await createFixtures('authz');
  t = await tokensFor(fx);
});
afterAll(async () => {
  await fx?.cleanup();
});

const courseTicket = (over: Record<string, unknown> = {}) => ({
  title: 'Seats for lab week',
  courseId: fx.course.id,
  items: [{ assetId: fx.license.id, quantity: 2 }, { assetId: fx.laptop.id, quantity: 1 }],
  ...over,
});
const labTicket = () => ({ title: 'Cloud credit', labId: fx.lab.id, items: [{ assetId: fx.voucher.id, quantity: 1, creditAmount: 50 }] });

describe('ticket creation', () => {
  it('stores the creator sub from the token as requesterSub', async () => {
    const res = await api(app, t.instructor).post(TICKETS).send(courseTicket());
    expect(res.status).toBe(201);
    expect(res.body.requesterSub).toBe(fx.instructor.id);
  });

  it('refuses the requester/actor identity in the body, query or headers', async () => {
    const body = await api(app, t.instructor).post(TICKETS).send(courseTicket({ requesterId: fx.otherInstructor.id }));
    expect(body.status).toBe(400);
    const sub = await api(app, t.instructor).post(TICKETS).send(courseTicket({ requesterSub: fx.otherInstructor.id }));
    expect(sub.status).toBe(400);
    const hdr = await api(app, t.instructor)
      .post(TICKETS)
      .set('X-User-Id', fx.otherInstructor.id)
      .set('X-Owner', fx.otherInstructor.id)
      .send(courseTicket());
    expect(hdr.body.requesterSub).toBe(fx.instructor.id);
  });

  it('is limited to faculty_instructor for their own course or lab', async () => {
    expect((await api(app, t.student).post(TICKETS).send(courseTicket())).status).toBe(403);
    expect((await api(app, t.admin).post(TICKETS).send(courseTicket())).status).toBe(403);
    expect((await api(app, t.otherInstructor).post(TICKETS).send(courseTicket())).status).toBe(403);
    expect((await api(app, t.instructor).post(TICKETS).send(labTicket())).status).toBe(403);
    expect((await api(app, t.advisor).post(TICKETS).send(labTicket())).status).toBe(201);
    // unknown course gives the same answer as someone else's course
    const unknown = await api(app, t.instructor).post(TICKETS).send(courseTicket({ courseId: UNKNOWN }));
    const foreign = await api(app, t.otherInstructor).post(TICKETS).send(courseTicket());
    expect(unknown.status).toBe(foreign.status);
    expect(unknown.body).toEqual(foreign.body);
  });
});

describe('reading tickets (row level)', () => {
  let mine: string;
  let theirs: string;
  beforeAll(async () => {
    mine = (await api(app, t.instructor).post(TICKETS).send(courseTicket({ title: `mine ${fx.tag}` }))).body.id;
    theirs = (await api(app, t.advisor).post(TICKETS).send({ ...labTicket(), title: `theirs ${fx.tag}` })).body.id;
  });

  it('returns 404 for another user\'s ticket, identical to an unknown id', async () => {
    const foreign = await api(app, t.otherInstructor).get(`${TICKETS}/${mine}`);
    const unknown = await api(app, t.otherInstructor).get(`${TICKETS}/${UNKNOWN}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect((await api(app, t.advisor).get(`${TICKETS}/${mine}`)).status).toBe(404);
    expect((await api(app, t.student).get(`${TICKETS}/${mine}`)).status).toBe(404);
  });

  it('lets the owner and an admin read it', async () => {
    expect((await api(app, t.instructor).get(`${TICKETS}/${mine}`)).status).toBe(200);
    expect((await api(app, t.admin).get(`${TICKETS}/${mine}`)).status).toBe(200);
    expect((await api(app, t.admin).get(`${TICKETS}/${theirs}`)).status).toBe(200);
  });

  it('lists only readable tickets', async () => {
    const inst = await api(app, t.instructor).get(TICKETS).query({ limit: 200 });
    expect(inst.body.data.every((x: { requesterSub: string }) => x.requesterSub === fx.instructor.id)).toBe(true);
    expect(inst.body.data.map((x: { id: string }) => x.id)).toContain(mine);
    expect(inst.body.data.map((x: { id: string }) => x.id)).not.toContain(theirs);
    expect(inst.body.total).toBe(inst.body.data.length);

    const adv = await api(app, t.advisor).get(TICKETS).query({ limit: 200 });
    expect(adv.body.data.map((x: { id: string }) => x.id)).toContain(theirs);
    expect(adv.body.data.map((x: { id: string }) => x.id)).not.toContain(mine);

    const admin = await api(app, t.admin).get(TICKETS).query({ limit: 200 });
    expect(admin.body.data.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([mine, theirs]));

    const student = await api(app, t.student).get(TICKETS);
    expect(student.status).toBe(200);
    expect(student.body).toMatchObject({ total: 0, data: [] });
  });

  it('cannot widen the listing with filters', async () => {
    const res = await api(app, t.instructor).get(TICKETS).query({ requesterSub: fx.advisor.id });
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    const byLab = await api(app, t.instructor).get(TICKETS).query({ labId: fx.lab.id });
    expect(byLab.body.total).toBe(0);
    expect(byLab.body.metrics.byStatus).toEqual({});
  });
});

describe('updating, reviewing and deleting tickets', () => {
  it('refuses edits and deletes by anyone but the owner', async () => {
    const id = (await api(app, t.instructor).post(TICKETS).send(courseTicket())).body.id;
    const url = `${TICKETS}/${id}`;
    expect((await api(app, t.otherInstructor).put(url).send({ title: 'x' })).status).toBe(404);
    expect((await api(app, t.otherInstructor).delete(url)).status).toBe(404);
    expect((await api(app, t.student).put(url).send({ title: 'x' })).status).toBe(404);
    // an admin can read the ticket but is not the owner
    expect((await api(app, t.admin).put(url).send({ title: 'x' })).status).toBe(403);
    expect((await api(app, t.admin).delete(url)).status).toBe(403);
    expect((await api(app, t.instructor).get(url)).body.title).toBe(courseTicket().title);
    expect((await api(app, t.instructor).delete(url)).status).toBe(204);
  });

  it('allows approval and rejection only for admin', async () => {
    const id = (await api(app, t.instructor).post(TICKETS).send(courseTicket())).body.id;
    const url = `${TICKETS}/${id}`;
    // owner can read it, lacks the role -> 403 (cannot approve their own ticket)
    expect((await api(app, t.instructor).put(url).send({ status: 'approved' })).status).toBe(403);
    expect((await api(app, t.instructor).put(url).send({ status: 'rejected', rejectionReason: 'x' })).status).toBe(403);
    // another faculty member cannot even see it
    expect((await api(app, t.otherInstructor).put(url).send({ status: 'approved' })).status).toBe(404);
    expect((await api(app, t.student).put(url).send({ status: 'approved' })).status).toBe(404);

    const ok = await api(app, t.admin).put(url).send({ status: 'approved', note: 'ok' });
    expect(ok.status).toBe(200);
    expect(ok.body.reviewedBySub).toBe(fx.admin.id);
    expect(ok.body.events.at(-1).actorSub).toBe(fx.admin.id);
  });

  it('keeps own tickets editable only while pending', async () => {
    const id = await ticketFlow(app, t, courseTicket());
    const url = `${TICKETS}/${id}`;
    expect((await api(app, t.instructor).put(url).send({ title: 'late' })).status).toBe(409);
    expect((await api(app, t.instructor).delete(url)).status).toBe(409);
  });

  it('lets only admin or the owner close a ticket', async () => {
    const id = (await api(app, t.instructor).post(TICKETS).send(courseTicket())).body.id;
    const url = `${TICKETS}/${id}`;
    await api(app, t.admin).put(url).send({ status: 'rejected', rejectionReason: 'no' }).expect(200);
    expect((await api(app, t.otherInstructor).put(url).send({ status: 'closed' })).status).toBe(404);
    expect((await api(app, t.instructor).put(url).send({ status: 'closed' })).status).toBe(200);
  });

  it('does not let a body field raise privilege', async () => {
    const id = (await api(app, t.instructor).post(TICKETS).send(courseTicket())).body.id;
    const url = `${TICKETS}/${id}`;
    for (const extra of [{ actorId: fx.admin.id }, { roles: ['admin'] }, { role: 'admin' }]) {
      expect((await api(app, t.instructor).put(url).send({ status: 'approved', ...extra })).status).toBe(400);
    }
    const spoof = await api(app, t.instructor).put(url).set('X-Roles', 'admin').set('X-User-Id', fx.admin.id).send({ status: 'approved' });
    expect(spoof.status).toBe(403);
  });
});

describe('admin-only operations', () => {
  const newAsset = () => ({ name: `Router ${randomUUID().slice(0, 6)}`, category: 'hardware', department: fx.department, totalStock: 3 });

  it('refuses asset writes for faculty and students with 403', async () => {
    for (const token of [t.instructor, t.advisor, t.student]) {
      expect((await api(app, token).post(ASSETS).send(newAsset())).status).toBe(403);
      expect((await api(app, token).put(`${ASSETS}/${fx.laptop.id}`).send({ totalStock: 99 })).status).toBe(403);
      expect((await api(app, token).delete(`${ASSETS}/${fx.laptop.id}`)).status).toBe(403);
      expect((await api(app, token).post(`${ASSETS}/${fx.laptop.id}/return`).send({ allocationId: UNKNOWN })).status).toBe(403);
    }
    expect((await prisma.asset.findUniqueOrThrow({ where: { id: fx.laptop.id } })).totalStock).toBe(5);
  });

  it('lets admin create, update and delete assets', async () => {
    const created = await api(app, t.admin).post(ASSETS).send(newAsset());
    expect(created.status).toBe(201);
    const url = `${ASSETS}/${created.body.id}`;
    expect((await api(app, t.admin).put(url).send({ totalStock: 4 })).status).toBe(200);
    expect((await api(app, t.admin).delete(url)).status).toBe(204);
  });

  it('lets every authenticated caller read and search the catalog', async () => {
    for (const token of [t.student, t.instructor, t.admin]) {
      const list = await api(app, token).get(ASSETS).query({ q: fx.tag });
      expect(list.status).toBe(200);
      expect(list.body.total).toBeGreaterThan(0);
      expect((await api(app, token).get(`${ASSETS}/${fx.laptop.id}`)).status).toBe(200);
    }
  });

  it('refuses allocate for faculty and students, and rejects an actorId body', async () => {
    const id = await ticketFlow(app, t, courseTicket());
    for (const token of [t.instructor, t.advisor, t.student]) {
      expect((await api(app, token).post(`${TICKETS}/${id}/allocate`).send({})).status).toBe(403);
    }
    expect((await api(app, t.admin).post(`${TICKETS}/${id}/allocate`).send({ actorId: fx.admin.id })).status).toBe(400);
    const ok = await api(app, t.admin).post(`${TICKETS}/${id}/allocate`).send({});
    expect(ok.status).toBe(200);
    expect(ok.body.allocatedBySub).toBe(fx.admin.id);
    expect(ok.body.events.at(-1).actorSub).toBe(fx.admin.id);
  });
});

describe('allocations (row level) and key visibility', () => {
  let ticketId: string;
  beforeAll(async () => {
    ticketId = await ticketFlow(app, t, courseTicket({ title: `alloc ${fx.tag}` }), { allocate: true });
  });
  const keyOf = (rows: { ticketId: string; kind: string; token: string | null }[]) =>
    rows.find((r) => r.ticketId === ticketId && r.kind === 'license');

  it('shows the allocation and the decrypted key to the requester and to admin', async () => {
    for (const token of [t.instructor, t.admin]) {
      const res = await api(app, token).get(ALLOCATIONS).query({ courseId: fx.course.id });
      expect(res.status).toBe(200);
      expect(keyOf(res.body.data)?.token).toMatch(/^LIC-/);
    }
    const detail = await api(app, t.instructor).get(`${TICKETS}/${ticketId}`);
    expect(detail.body.allocations.find((a: { kind: string }) => a.kind === 'license').token).toMatch(/^LIC-/);
  });

  it('hides the allocation from other faculty and students', async () => {
    for (const token of [t.otherInstructor, t.advisor, t.student]) {
      const res = await api(app, token).get(ALLOCATIONS).query({ limit: 200, status: 'all' });
      expect(res.status).toBe(200);
      expect(res.body.data.filter((r: { ticketId: string }) => r.ticketId === ticketId)).toEqual([]);
      expect(res.body.metrics.allocations).toBe(res.body.data.length);
    }
    const foreignCourse = await api(app, t.otherInstructor).get(ALLOCATIONS).query({ courseId: fx.course.id });
    const unknownCourse = await api(app, t.otherInstructor).get(ALLOCATIONS).query({ courseId: UNKNOWN });
    expect(foreignCourse.status).toBe(404);
    expect(foreignCourse.body).toEqual(unknownCourse.body);
  });

  it('does not reveal which assets a course holds through the catalog course filter', async () => {
    const own = await api(app, t.instructor).get(ASSETS).query({ courseId: fx.course.id });
    expect(own.body.total).toBeGreaterThan(0);
    for (const token of [t.otherInstructor, t.advisor, t.student]) {
      const res = await api(app, token).get(ASSETS).query({ courseId: fx.course.id });
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(0);
    }
    expect((await api(app, t.admin).get(ASSETS).query({ courseId: fx.course.id })).body.total).toBeGreaterThan(0);
  });

  it('gives an associated faculty member who is not the requester the row but no key', async () => {
    const stranger = randomUUID();
    await prisma.ticket.update({ where: { id: ticketId }, data: { requesterSub: stranger } });
    try {
      const res = await api(app, t.instructor).get(ALLOCATIONS).query({ courseId: fx.course.id });
      const row = keyOf(res.body.data);
      expect(row).toBeDefined();
      expect(row?.token).toBeNull();
      expect(JSON.stringify(row)).not.toMatch(/LIC-|v1:/);
      expect((await api(app, t.admin).get(ALLOCATIONS).query({ courseId: fx.course.id })).body.data[0].token).toBeTruthy();
    } finally {
      await prisma.ticket.update({ where: { id: ticketId }, data: { requesterSub: fx.instructor.id } });
    }
  });

  it('keeps returns admin-only', async () => {
    const laptopAlloc = (await prisma.allocation.findFirstOrThrow({ where: { ticketId, assetId: fx.laptop.id } })).id;
    expect((await api(app, t.instructor).post(`${ASSETS}/${fx.laptop.id}/return`).send({ allocationId: laptopAlloc })).status).toBe(403);
    const ok = await api(app, t.admin).post(`${ASSETS}/${fx.laptop.id}/return`).send({ allocationId: laptopAlloc });
    expect(ok.status).toBe(200);
    expect(ok.body.allocation.returnedBySub).toBe(fx.admin.id);
  });
});

describe('T3 no person data in ticket responses', () => {
  it('omits names, e-mails and roles of requester and staff', async () => {
    const id = await ticketFlow(app, t, courseTicket(), { allocate: true });
    const detail = await api(app, t.admin).get(`${TICKETS}/${id}`);
    const list = await api(app, t.admin).get(TICKETS).query({ limit: 200 });
    for (const res of [detail, list]) {
      const text = JSON.stringify(res.body);
      for (const p of [fx.instructor, fx.admin, fx.itDirector]) {
        expect(text).not.toContain(p.name);
        expect(text).not.toContain(p.email);
      }
      expect(text).not.toMatch(/"(requester|reviewedBy|allocatedBy|actor)":/);
      expect(text).not.toMatch(/"(email|role)":/);
    }
  });

  it('keeps the shared allocation list free of person data too', async () => {
    const res = await api(app, t.admin).get(ALLOCATIONS).query({ limit: 200 });
    expect(JSON.stringify(res.body)).not.toContain('@test.example');
    expect(JSON.stringify(res.body)).not.toMatch(/"(email|role)":/);
  });
});
