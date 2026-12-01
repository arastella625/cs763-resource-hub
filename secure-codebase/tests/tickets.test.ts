// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — integration tests for help desk ticket submission, listing, review and deletion,
//                 now as authenticated callers (faculty requester, admin reviewer)
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { as, type Caller } from './helpers/auth.js';
import { createFixtures, type Fixtures } from './helpers/fixtures.js';

const app = createApp();
const TICKETS = '/api/v1/assets/tickets';
let fx: Fixtures;
let instructor: Caller;
let otherInstructor: Caller;
let advisor: Caller;
let admin: Caller;

beforeAll(async () => {
  fx = await createFixtures('tickets');
  instructor = as(app, fx.tokens.instructor);
  otherInstructor = as(app, fx.tokens.otherInstructor);
  advisor = as(app, fx.tokens.advisor);
  admin = as(app, fx.tokens.admin);
});

afterAll(async () => {
  await fx?.cleanup();
});

function courseTicket(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Laptops and seats for lab week',
    projectName: `Alpha ${fx.tag}`,
    priority: 'high',
    courseId: fx.course.id,
    items: [
      { assetId: fx.laptop.id, quantity: 2, loanDays: 7, justification: 'pair programming' },
      { assetId: fx.license.id, quantity: 3 },
    ],
    ...overrides,
  };
}

function labTicket(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Cloud credit for experiments',
    projectName: `Beta ${fx.tag}`,
    labId: fx.lab.id,
    items: [{ assetId: fx.voucher.id, quantity: 1, creditAmount: 150.25 }],
    ...overrides,
  };
}

describe('POST /api/v1/assets/tickets', () => {
  it('accepts a multi-item request from the course instructor as pending', async () => {
    const res = await instructor.post(TICKETS).send(courseTicket());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      status: 'pending',
      priority: 'high',
      requester: { id: fx.instructor.id, name: fx.instructor.name },
      courseId: fx.course.id,
      labId: null,
      group: { type: 'course', id: fx.course.id },
      metrics: { itemCount: 2, unitsRequested: 5, unitsAllocated: 0, eventCount: 1 },
    });
    expect(res.body.items).toHaveLength(2);
    expect(res.body.events[0]).toMatchObject({ fromStatus: null, toStatus: 'pending' });
  });

  it('accepts a voucher request from the lab faculty advisor', async () => {
    const res = await advisor.post(TICKETS).send(labTicket());

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ labId: fx.lab.id, group: { type: 'lab', name: fx.lab.name } });
    expect(res.body.items[0].creditAmount).toBe(150.25);
    expect(res.body.metrics.creditRequested).toBe(150.25);
  });

  it('refuses requests from someone who is not the group instructor or advisor', async () => {
    const res = await otherInstructor.post(TICKETS).send(courseTicket());
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: { message: 'Forbidden' } });
  });

  it('refuses ticket submission by admins and students (faculty only)', async () => {
    expect((await admin.post(TICKETS).send(courseTicket())).status).toBe(403);
    expect((await as(app, fx.tokens.student).post(TICKETS).send(courseTicket())).status).toBe(403);
  });

  it('refuses a caller-supplied requester identity (unknown field)', async () => {
    const res = await instructor.post(TICKETS).send(courseTicket({ requesterId: fx.instructor.id }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'Validation failed' } });
  });

  it('validates items against the asset kind without naming the failing fields', async () => {
    const res = await advisor
      .post(TICKETS)
      .send(labTicket({ items: [{ assetId: fx.voucher.id, quantity: 1 }, { assetId: fx.license.id, loanDays: 3 }] }));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'Invalid request' } });
  });

  it('requires exactly one of courseId or labId', async () => {
    const res = await instructor.post(TICKETS).send(courseTicket({ labId: fx.lab.id }));
    expect(res.status).toBe(400);
  });
});

describe('GET /api/v1/assets/tickets', () => {
  it('lists active requests filtered by course, section, project and category (admin)', async () => {
    const byCourse = await admin.get(TICKETS).query({ courseId: fx.course.id });
    expect(byCourse.status).toBe(200);
    expect(byCourse.body.total).toBe(1);

    const bySection = await admin.get(TICKETS).query({ courseCode: fx.course.code, section: 'z9' });
    expect(bySection.body.total).toBe(1);

    const byProject = await admin.get(TICKETS).query({ project: `beta ${fx.tag}` });
    expect(byProject.body.total).toBe(1);
    expect(byProject.body.data[0].labId).toBe(fx.lab.id);

    const byCategory = await admin.get(TICKETS).query({ category: 'cloud_voucher', labId: fx.lab.id });
    expect(byCategory.body.total).toBe(1);
    expect(byCategory.body.metrics.byStatus).toEqual({ pending: 1 });
  });

  it('filters by status and by asset category together', async () => {
    const res = await admin.get(TICKETS).query({ status: 'pending,approved', category: 'laptop', courseId: fx.course.id });
    expect(res.body.total).toBe(1);

    const none = await admin.get(TICKETS).query({ status: 'allocated', courseId: fx.course.id });
    expect(none.body.total).toBe(0);
  });

  it('shows a faculty member only their own tickets', async () => {
    const own = await instructor.get(TICKETS);
    expect(own.status).toBe(200);
    expect(own.body.total).toBe(1);
    expect(own.body.data[0].courseId).toBe(fx.course.id);

    const someoneElses = await instructor.get(TICKETS).query({ labId: fx.lab.id });
    expect(someoneElses.body.total).toBe(0);
  });

  it('rejects unknown query parameters', async () => {
    const res = await admin.get(TICKETS).query({ requesterId: fx.instructor.id });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/v1/assets/tickets/:ticket_id', () => {
  it('returns the ticket with items, event log and metrics', async () => {
    const created = await advisor.post(TICKETS).send(labTicket({ title: 'Metrics probe' }));
    const res = await advisor.get(`${TICKETS}/${created.body.id}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: created.body.id, title: 'Metrics probe', allocations: [] });
    expect(res.body.metrics).toMatchObject({
      itemCount: 1,
      unitsRequested: 1,
      creditRequested: 150.25,
      hoursToReview: null,
      hoursToAllocation: null,
    });
    expect(res.body.metrics.hoursOpen).toBeGreaterThanOrEqual(0);
  });

  it('returns 404 for an unknown ticket', async () => {
    const res = await admin.get(`${TICKETS}/00000000-0000-4000-8000-000000000000`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { message: 'Not found' } });
  });
});

describe('PUT /api/v1/assets/tickets/:ticket_id', () => {
  it('lets the requester edit the contents of their pending ticket', async () => {
    const created = await instructor.post(TICKETS).send(courseTicket());
    const res = await instructor
      .put(`${TICKETS}/${created.body.id}`)
      .send({ title: 'Edited', priority: 'urgent', items: [{ assetId: fx.iot.id, quantity: 1 }] });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Edited', priority: 'urgent', status: 'pending' });
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].assetId).toBe(fx.iot.id);
  });

  it('approves only as admin and does not touch inventory', async () => {
    const created = await instructor.post(TICKETS).send(courseTicket());
    const url = `${TICKETS}/${created.body.id}`;

    const byRequester = await instructor.put(url).send({ status: 'approved' });
    expect(byRequester.status).toBe(403);

    const approved = await admin.put(url).send({ status: 'approved', note: 'ok' });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'approved', reviewedBy: { id: fx.admin.id, name: fx.admin.name } });
    expect(approved.body.metrics.hoursToReview).toBeGreaterThanOrEqual(0);

    const laptop = await admin.get(`/api/v1/assets/${fx.laptop.id}`);
    expect(laptop.body).toMatchObject({ availableStock: 5, status: 'reserved' });

    // Approved tickets can no longer be edited, and PUT cannot allocate.
    expect((await admin.put(url).send({ title: 'too late' })).status).toBe(409);
    expect((await admin.put(url).send({ status: 'allocated' })).status).toBe(409);
    // Relaxed (Domain 2 spec): the requester may still READ their reviewed ticket, but no longer edit it.
    const reviewedRead = await instructor.get(url);
    expect(reviewedRead.status).toBe(200);
    expect(reviewedRead.body.status).toBe('approved');
    expect((await instructor.put(url).send({ title: 'too late' })).status).toBe(404);
  });

  it('rejects with a reason and then closes the ticket (admin)', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const url = `${TICKETS}/${created.body.id}`;

    expect((await admin.put(url).send({ status: 'rejected' })).status).toBe(400);

    const rejected = await admin.put(url).send({ status: 'rejected', rejectionReason: 'Budget exhausted' });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ status: 'rejected', rejectionReason: 'Budget exhausted' });

    // The requester can no longer act on a reviewed ticket; only an admin closes it.
    expect((await advisor.put(url).send({ status: 'closed' })).status).toBe(403);

    const closed = await admin.put(url).send({ status: 'closed' });
    expect(closed.status).toBe(200);
    expect(closed.body.status).toBe('closed');
    expect(closed.body.closedAt).not.toBeNull();
    expect(closed.body.events.map((e: { toStatus: string }) => e.toStatus)).toEqual(['pending', 'rejected', 'closed']);
  });

  it('refuses transitions that skip the lifecycle', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const res = await admin.put(`${TICKETS}/${created.body.id}`).send({ status: 'closed' });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { message: 'The request conflicts with the current state of the resource' } });
  });

  it('refuses a caller-supplied actor identity (unknown field)', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const res = await admin.put(`${TICKETS}/${created.body.id}`).send({ status: 'approved', actorId: fx.admin.id });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/v1/assets/tickets/:ticket_id', () => {
  it('lets the requester delete their pending request', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const url = `${TICKETS}/${created.body.id}`;

    expect((await advisor.delete(url)).status).toBe(204);
    expect((await admin.get(url)).status).toBe(404);
  });

  it('refuses to delete a reviewed request', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const url = `${TICKETS}/${created.body.id}`;
    await admin.put(url).send({ status: 'approved' });

    expect((await admin.delete(url)).status).toBe(409);
    expect((await advisor.delete(url)).status).toBe(404);
  });

  it('rejects a request body on DELETE', async () => {
    const created = await advisor.post(TICKETS).send(labTicket());
    const res = await advisor.delete(`${TICKETS}/${created.body.id}`).send({ actorId: fx.advisor.id });
    expect(res.status).toBe(400);
  });
});
