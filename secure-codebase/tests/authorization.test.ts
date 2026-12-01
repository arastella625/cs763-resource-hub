// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — row-level authorization tests: cross-user access to another faculty member's
//                 ticket (404), role gates (403), caller-scoped listings, license-key reveal rules, response minimization
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { as, type Caller } from './helpers/auth.js';
import { createFixtures, type Fixtures } from './helpers/fixtures.js';

const app = createApp();
const TICKETS = '/api/v1/assets/tickets';
const ALLOCATIONS = '/api/v1/assets/allocations';
let fx: Fixtures;
let owner: Caller; // faculty_instructor: instructor of fx.course
let intruder: Caller; // a second faculty_instructor
let student: Caller;
let admin: Caller;
let ticketId: string;

beforeAll(async () => {
  fx = await createFixtures('authz');
  owner = as(app, fx.tokens.instructor);
  intruder = as(app, fx.tokens.otherInstructor);
  student = as(app, fx.tokens.student);
  admin = as(app, fx.tokens.admin);

  const created = await owner.post(TICKETS).send({
    title: `Owner ticket ${fx.tag}`,
    courseId: fx.course.id,
    items: [{ assetId: fx.license.id, quantity: 2 }],
  });
  expect(created.status).toBe(201);
  ticketId = created.body.id;
});

afterAll(async () => {
  await fx?.cleanup();
});

describe("cross-user access to another faculty member's ticket", () => {
  it('the owner can read their pending ticket', async () => {
    expect((await owner.get(`${TICKETS}/${ticketId}`)).status).toBe(200);
  });

  it('a second faculty_instructor gets 404 on read, update and delete', async () => {
    const url = `${TICKETS}/${ticketId}`;
    const read = await intruder.get(url);
    expect(read.status).toBe(404);
    expect(read.body).toEqual({ error: { message: 'Not found' } });
    expect((await intruder.put(url).send({ title: 'hijacked' })).status).toBe(404);
    expect((await intruder.delete(url)).status).toBe(404);

    // Unchanged and still there.
    const after = await owner.get(url);
    expect(after.status).toBe(200);
    expect(after.body.title).toBe(`Owner ticket ${fx.tag}`);
  });

  it('the response for a foreign ticket is identical to a nonexistent one', async () => {
    const foreign = await intruder.get(`${TICKETS}/${ticketId}`);
    const missing = await intruder.get(`${TICKETS}/00000000-0000-4000-8000-000000000000`);
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body).toEqual(missing.body);
  });

  it('a student is refused (403) on any single ticket and cannot change it', async () => {
    const url = `${TICKETS}/${ticketId}`;
    expect((await student.get(url)).status).toBe(403);
    expect((await student.put(url).send({ title: 'x' })).status).toBe(403);
    expect((await student.delete(url)).status).toBe(403);
  });

  it('a faculty member cannot approve (admin-only transition), even their own ticket', async () => {
    expect((await owner.put(`${TICKETS}/${ticketId}`).send({ status: 'approved' })).status).toBe(403);
    expect((await intruder.put(`${TICKETS}/${ticketId}`).send({ status: 'approved' })).status).toBe(403);
  });

  it('listings only contain rows the caller may read', async () => {
    const mine = await owner.get(TICKETS);
    expect(mine.body.data.map((t: { id: string }) => t.id)).toContain(ticketId);

    const theirs = await intruder.get(TICKETS).query({ status: 'pending,approved,rejected,allocated,closed' });
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.map((t: { id: string }) => t.id)).not.toContain(ticketId);

    const students = await student.get(TICKETS);
    expect(students.body).toMatchObject({ data: [], total: 0 });

    const all = await admin.get(TICKETS).query({ courseId: fx.course.id });
    expect(all.body.data.map((t: { id: string }) => t.id)).toContain(ticketId);
  });
});

describe('allocations and the license key (Allocation.token)', () => {
  let allocationId: string;
  let plaintextKey: string;

  beforeAll(async () => {
    expect((await admin.put(`${TICKETS}/${ticketId}`).send({ status: 'approved' })).status).toBe(200);
    const allocated = await admin.post(`${TICKETS}/${ticketId}/allocate`).send({});
    expect(allocated.status).toBe(200);
    allocationId = allocated.body.allocations[0].id;
    plaintextKey = allocated.body.allocations[0].token;
    expect(plaintextKey).toMatch(/^LIC-([A-Z2-9]{5}-){4}[A-Z2-9]{5}$/);
  });

  it('the requester sees the decrypted key of their allocation', async () => {
    const res = await owner.get(ALLOCATIONS).query({ courseId: fx.course.id });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({ id: allocationId, token: plaintextKey, tokenRevealed: true });
  });

  it("another faculty member sees none of the owner's allocations", async () => {
    const res = await intruder.get(ALLOCATIONS).query({ status: 'all' });
    expect(res.status).toBe(200);
    expect(res.body.data.map((a: { id: string }) => a.id)).not.toContain(allocationId);
    expect(JSON.stringify(res.body)).not.toContain(plaintextKey);
    // Naming a course they do not teach is the same as naming an unknown one.
    expect((await intruder.get(ALLOCATIONS).query({ courseId: fx.course.id })).status).toBe(404);
  });

  it('a student sees no allocations at all', async () => {
    const res = await student.get(ALLOCATIONS).query({ status: 'all' });
    expect(res.body).toMatchObject({ data: [], total: 0, metrics: { allocations: 0 } });
  });

  it('a faculty member associated with the course who is not the requester sees only the masked preview', async () => {
    // Reassign the course in the local directory: the other instructor now teaches it, but the
    // allocation's ticket was requested by the original instructor.
    await prisma.course.update({ where: { id: fx.course.id }, data: { instructorId: fx.otherInstructor.id } });
    try {
      const res = await intruder.get(ALLOCATIONS).query({ courseId: fx.course.id });
      expect(res.status).toBe(200);
      expect(res.body.data[0]).toMatchObject({ id: allocationId, tokenRevealed: false });
      expect(res.body.data[0].token).toMatch(/^LIC-\*\*\*\*-[A-Z2-9]{4}$/);
      expect(plaintextKey.endsWith(res.body.data[0].token.slice(-4))).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain(plaintextKey);
    } finally {
      await prisma.course.update({ where: { id: fx.course.id }, data: { instructorId: fx.instructor.id } });
    }
  });

  it("a lab's allocations are visible to its advisor and admin, not to other faculty", async () => {
    const advisor = as(app, fx.tokens.advisor);
    const created = await advisor.post(TICKETS).send({ title: 'lab keys', labId: fx.lab.id, items: [{ assetId: fx.license.id }] });
    await admin.put(`${TICKETS}/${created.body.id}`).send({ status: 'approved' });
    const allocated = await admin.post(`${TICKETS}/${created.body.id}/allocate`).send({});
    const labAllocationId = allocated.body.allocations[0].id;

    const advisorView = await advisor.get(ALLOCATIONS).query({ labId: fx.lab.id });
    expect(advisorView.body.data[0]).toMatchObject({ id: labAllocationId, tokenRevealed: true });

    const ownerView = await owner.get(ALLOCATIONS).query({ status: 'all' });
    expect(ownerView.body.data.map((a: { id: string }) => a.id)).not.toContain(labAllocationId);

    const adminView = await admin.get(ALLOCATIONS).query({ labId: fx.lab.id });
    expect(adminView.body.data[0]).toMatchObject({ id: labAllocationId, tokenRevealed: true });
  });

  it('responses never expose other users’ emails or ids, nor anyone’s role', async () => {
    const res = await owner.get(ALLOCATIONS).query({ courseId: fx.course.id });
    const row = res.body.data[0];
    expect(row.allocatedBy).toEqual({ name: fx.admin.name }); // the admin: name only
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(fx.admin.email);
    expect(text).not.toContain(fx.admin.id);
    expect(text).not.toMatch(/"role"|"sub"|"requesterSub"|"tokenPreview"/);
  });
});
