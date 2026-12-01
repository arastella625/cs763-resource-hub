// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — integration tests for the full ticket flow, allocation engine, allocation listing and
//                 device returns, as authenticated callers; overdue flagging now comes from the scheduled sweep
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { sweepOverdue } from '../src/services/assetService.js';
import { as, type Caller } from './helpers/auth.js';
import { createFixtures, type Fixtures } from './helpers/fixtures.js';

const app = createApp();
const TICKETS = '/api/v1/assets/tickets';
let fx: Fixtures;
let instructor: Caller;
let advisor: Caller;
let admin: Caller;
let itDirector: Caller;

beforeAll(async () => {
  fx = await createFixtures('flow');
  instructor = as(app, fx.tokens.instructor);
  advisor = as(app, fx.tokens.advisor);
  admin = as(app, fx.tokens.admin);
  itDirector = as(app, fx.tokens.itDirector);
});

afterAll(async () => {
  await fx?.cleanup();
});

const getAsset = async (id: string) => (await as(app, fx.tokens.student).get(`/api/v1/assets/${id}`)).body;

/** Submitted by the lab's faculty advisor, approved by the IT director (an admin). */
async function approvedTicket(body: Record<string, unknown>) {
  const created = await advisor.post(TICKETS).send(body);
  expect(created.status).toBe(201);
  const approved = await itDirector.put(`${TICKETS}/${created.body.id}`).send({ status: 'approved' });
  expect(approved.status).toBe(200);
  return created.body.id as string;
}

describe('full ticket flow: pending -> approved -> allocated -> closed', () => {
  let ticketId: string;
  let laptopAllocationId: string;

  it('submits a multi-kind request (pending)', async () => {
    const res = await instructor
      .post(TICKETS)
      .send({
        title: 'Semester project kit',
        projectName: `Flow ${fx.tag}`,
        courseId: fx.course.id,
        items: [
          { assetId: fx.laptop.id, quantity: 2, loanDays: 7 },
          { assetId: fx.license.id, quantity: 3 },
          { assetId: fx.voucher.id, quantity: 1, creditAmount: 250 },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending');
    ticketId = res.body.id;
  });

  it('IT director (admin role) approves (approved) without changing inventory', async () => {
    const res = await itDirector.put(`${TICKETS}/${ticketId}`).send({ status: 'approved', note: 'Approved for the semester' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('approved');

    expect(await getAsset(fx.laptop.id)).toMatchObject({ availableStock: 5, status: 'reserved' });
    expect(await getAsset(fx.voucher.id)).toMatchObject({ availableStock: 5, creditBalance: 1000 });
  });

  it('only an administrator can execute the allocation', async () => {
    expect((await instructor.post(`${TICKETS}/${ticketId}/allocate`).send({})).status).toBe(403);
    expect((await as(app, fx.tokens.student).post(`${TICKETS}/${ticketId}/allocate`).send({})).status).toBe(403);
  });

  it('administrator executes the allocation (allocated): stock deducted, keys and tokens issued', async () => {
    const res = await admin.post(`${TICKETS}/${ticketId}/allocate`).send({ note: 'Picked up at the IT desk' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'allocated', allocatedBy: { id: fx.admin.id } });
    expect(res.body.allocations).toHaveLength(3);
    expect(res.body.metrics).toMatchObject({ unitsAllocated: 6, creditAllocated: 250, outstandingPhysicalUnits: 2 });

    const byKind = Object.fromEntries(
      res.body.allocations.map((a: { kind: string }) => [a.kind, a]),
    ) as Record<string, { id: string; token: string; tokenRevealed: boolean; status: string; dueAt: string | null; tracking: unknown }>;
    // The admin who allocated sees the decrypted keys.
    expect(Object.values(byKind).every((a) => a.tokenRevealed)).toBe(true);
    expect(byKind.physical.token).toMatch(/^HW-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(byKind.physical.status).toBe('checkedout');
    expect(byKind.physical.dueAt).not.toBeNull();
    expect(byKind.physical.tracking).toMatchObject({ isOverdue: false });
    expect(byKind.license.token).toMatch(/^LIC-([A-Z2-9]{5}-){4}[A-Z2-9]{5}$/);
    expect(byKind.license.status).toBe('issued');
    expect(byKind.voucher.token).toMatch(/^VCH-([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/);
    laptopAllocationId = byKind.physical.id;

    expect(await getAsset(fx.laptop.id)).toMatchObject({ availableStock: 3, status: 'available' });
    expect(await getAsset(fx.license.id)).toMatchObject({ availableStock: 7 });
    expect(await getAsset(fx.voucher.id)).toMatchObject({ availableStock: 4, creditBalance: 750, metrics: { creditUsed: 250 } });
  });

  it('cannot allocate the same ticket twice', async () => {
    const res = await admin.post(`${TICKETS}/${ticketId}/allocate`).send({});
    expect(res.status).toBe(409);
    expect(await getAsset(fx.laptop.id)).toMatchObject({ availableStock: 3 });
  });

  it('lists the active allocations and metrics for the course', async () => {
    const res = await instructor.get('/api/v1/assets/allocations').query({ courseId: fx.course.id });

    expect(res.status).toBe(200);
    expect(res.body.group).toMatchObject({ type: 'course', id: fx.course.id });
    expect(res.body.total).toBe(3);
    expect(res.body.metrics).toMatchObject({
      activeAllocations: 3,
      checkedOutUnits: 2,
      overdueUnits: 0,
      licenseKeysIssued: 1,
      licenseSeatsIssued: 3,
      voucherCodesIssued: 1,
      voucherCreditIssued: 250,
    });

    // The requester sees their own decrypted license key.
    const licenses = await instructor
      .get('/api/v1/assets/allocations')
      .query({ courseId: fx.course.id, category: 'software_license' });
    expect(licenses.body.data).toHaveLength(1);
    expect(licenses.body.data[0].token).toMatch(/^LIC-([A-Z2-9]{5}-){4}[A-Z2-9]{5}$/);
    expect(licenses.body.data[0].tokenRevealed).toBe(true);
  });

  it('shows the course in the asset catalog filter', async () => {
    const res = await as(app, fx.tokens.student).get('/api/v1/assets').query({ courseId: fx.course.id });
    expect(res.body.data.map((a: { id: string }) => a.id).sort()).toEqual(
      [fx.laptop.id, fx.license.id, fx.voucher.id].sort(),
    );
  });

  it('refuses to shrink the pool below the allocated units', async () => {
    const res = await admin.put(`/api/v1/assets/${fx.laptop.id}`).send({ totalStock: 1 });
    expect(res.status).toBe(409);
  });

  it('refuses to close while devices are still checked out', async () => {
    const res = await admin.put(`${TICKETS}/${ticketId}`).send({ status: 'closed' });
    expect(res.status).toBe(409);
    // Generic message only: which allocation is outstanding stays in the server log (CWE-209).
    expect(res.body.error).toEqual({ message: 'The request conflicts with the current state of the resource' });
  });

  it('processes the physical device return', async () => {
    expect(
      (await instructor.post(`/api/v1/assets/${fx.laptop.id}/return`).send({ allocationId: laptopAllocationId })).status,
    ).toBe(403);

    const res = await admin
      .post(`/api/v1/assets/${fx.laptop.id}/return`)
      .send({ allocationId: laptopAllocationId, note: 'Both units intact' });

    expect(res.status).toBe(200);
    expect(res.body.allocation).toMatchObject({
      id: laptopAllocationId,
      status: 'returned',
      returnedBy: { id: fx.admin.id },
      returnNote: 'Both units intact',
    });
    expect(res.body.allocation.returnedAt).not.toBeNull();
    expect(res.body.allocation.tracking).toMatchObject({ returnedLate: false });
    expect(res.body.allocation.tracking.checkoutDurationHours).toBeGreaterThanOrEqual(0);
    expect(res.body.asset).toMatchObject({ id: fx.laptop.id, availableStock: 5, status: 'available' });

    const again = await admin.post(`/api/v1/assets/${fx.laptop.id}/return`).send({ allocationId: laptopAllocationId });
    expect(again.status).toBe(409);
  });

  it('closes the ticket (closed) with the full event log and metrics', async () => {
    const res = await admin.put(`${TICKETS}/${ticketId}`).send({ status: 'closed' });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('closed');
    expect(res.body.events.map((e: { toStatus: string }) => e.toStatus)).toEqual([
      'pending',
      'approved',
      'allocated',
      'closed',
    ]);
    expect(res.body.metrics).toMatchObject({ outstandingPhysicalUnits: 0, unitsReturned: 2, eventCount: 4 });

    const active = await instructor.get('/api/v1/assets/allocations').query({ courseId: fx.course.id });
    expect(active.body.metrics.checkedOutUnits).toBe(0);
    const all = await instructor.get('/api/v1/assets/allocations').query({ courseId: fx.course.id, status: 'all' });
    expect(all.body.metrics.returnedUnits).toBe(2);
    // A returned unit is back in the pool: its token is masked for the requester, shown to admin.
    const returned = all.body.data.find((a: { id: string }) => a.id === laptopAllocationId);
    expect(returned).toMatchObject({ status: 'returned', tokenRevealed: false });
    expect(returned.token).toMatch(/^HW-\*\*\*\*-[A-Z2-9]{4}$/);
    const adminView = await admin.get('/api/v1/assets/allocations').query({ courseId: fx.course.id, status: 'returned' });
    expect(adminView.body.data[0]).toMatchObject({ id: laptopAllocationId, tokenRevealed: true });
    expect(adminView.body.data[0].token).toMatch(/^HW-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });
});

describe('allocation engine guarantees', () => {
  it('allocates all-or-nothing when a pool runs short', async () => {
    const first = await approvedTicket({
      title: 'first',
      labId: fx.lab.id,
      items: [{ assetId: fx.iot.id, quantity: 3 }],
    });
    const second = await approvedTicket({
      title: 'second',
      labId: fx.lab.id,
      items: [
        { assetId: fx.license.id, quantity: 2 },
        { assetId: fx.iot.id, quantity: 3 },
      ],
    });
    const licenseBefore = (await getAsset(fx.license.id)).availableStock;

    expect((await admin.post(`${TICKETS}/${first}/allocate`).send({})).status).toBe(200);
    const short = await admin.post(`${TICKETS}/${second}/allocate`).send({});

    expect(short.status).toBe(409);
    expect(short.body.error).toEqual({ message: 'The request conflicts with the current state of the resource' });
    // The license line of the failed ticket was rolled back and the ticket is still approved.
    expect((await getAsset(fx.license.id)).availableStock).toBe(licenseBefore);
    expect((await getAsset(fx.iot.id)).availableStock).toBe(1);
    expect((await admin.get(`${TICKETS}/${second}`)).body.status).toBe('approved');
  });

  it('never lets voucher credit drop below zero', async () => {
    const a = await approvedTicket({
      title: 'credit a',
      labId: fx.lab.id,
      items: [{ assetId: fx.voucher.id, quantity: 1, creditAmount: 600 }],
    });
    const b = await approvedTicket({
      title: 'credit b',
      labId: fx.lab.id,
      items: [{ assetId: fx.voucher.id, quantity: 1, creditAmount: 600 }],
    });

    expect((await admin.post(`${TICKETS}/${a}/allocate`).send({})).status).toBe(200);
    const res = await admin.post(`${TICKETS}/${b}/allocate`).send({});
    expect(res.status).toBe(409);
    expect((await getAsset(fx.voucher.id)).creditBalance).toBe(150);
  });

  it('lets only one of two concurrent allocate commands win', async () => {
    const id = await approvedTicket({
      title: 'race',
      labId: fx.lab.id,
      items: [{ assetId: fx.license.id, quantity: 1 }],
    });
    const before = (await getAsset(fx.license.id)).availableStock;

    const results = await Promise.all([
      admin.post(`${TICKETS}/${id}/allocate`).send({}),
      admin.post(`${TICKETS}/${id}/allocate`).send({}),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await getAsset(fx.license.id)).availableStock).toBe(before - 1);
  });

  it('refuses to allocate a ticket that is not approved', async () => {
    const created = await advisor
      .post(TICKETS)
      .send({ title: 'pending', labId: fx.lab.id, items: [{ assetId: fx.license.id }] });
    const res = await admin.post(`${TICKETS}/${created.body.id}/allocate`).send({});
    expect(res.status).toBe(409);
  });
});

describe('overdue tracking and returns', () => {
  it('flags an overdue check-out (scheduled sweep, not reads) and records a late return', async () => {
    const id = await approvedTicket({
      title: 'overdue',
      labId: fx.lab.id,
      items: [{ assetId: fx.laptop.id, quantity: 1, loanDays: 1 }],
    });
    const allocated = await admin.post(`${TICKETS}/${id}/allocate`).send({});
    const allocationId = allocated.body.allocations[0].id as string;

    // Move the check-out three days into the past so its 1-day loan has expired.
    const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
    await prisma.allocation.update({
      where: { id: allocationId },
      data: { allocatedAt: threeDaysAgo, dueAt: new Date(threeDaysAgo.getTime() + 86_400_000) },
    });

    // Reads never write: the allocation stays 'checkedout' until the scheduled sweep runs.
    const before = await advisor.get('/api/v1/assets/allocations').query({ labId: fx.lab.id, category: 'laptop' });
    expect(before.body.data[0]).toMatchObject({ id: allocationId, status: 'checkedout' });
    expect(await getAsset(fx.laptop.id)).not.toMatchObject({ status: 'overdue' });

    await sweepOverdue(); // what jobs/overdueJob.ts runs on its timer

    const list = await advisor.get('/api/v1/assets/allocations').query({ labId: fx.lab.id, category: 'laptop' });
    expect(list.body.data[0]).toMatchObject({ id: allocationId, status: 'overdue', tracking: { isOverdue: true } });
    expect(list.body.data[0].tracking.overdueByHours).toBeGreaterThan(47);
    expect(list.body.metrics.overdueUnits).toBe(1);
    expect(await getAsset(fx.laptop.id)).toMatchObject({ status: 'overdue', metrics: { overdueAllocations: 1 } });

    const ret = await itDirector.post(`/api/v1/assets/${fx.laptop.id}/return`).send({ allocationId });
    expect(ret.status).toBe(200);
    expect(ret.body.allocation.tracking).toMatchObject({ returnedLate: true });
    expect(ret.body.allocation.tracking.checkoutDurationHours).toBeGreaterThan(71);
    expect(ret.body.asset.status).toBe('available');
  });

  it('only physical assets can be returned', async () => {
    const res = await admin
      .post(`/api/v1/assets/${fx.license.id}/return`)
      .send({ allocationId: '00000000-0000-4000-8000-000000000000' });
    expect(res.status).toBe(400);
  });

  it('refuses to retire an asset that has devices checked out', async () => {
    const id = await approvedTicket({
      title: 'retire guard',
      labId: fx.lab.id,
      items: [{ assetId: fx.laptop.id, quantity: 1 }],
    });
    await admin.post(`${TICKETS}/${id}/allocate`).send({});

    const res = await admin.delete(`/api/v1/assets/${fx.laptop.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ message: 'The request conflicts with the current state of the resource' });
  });
});
