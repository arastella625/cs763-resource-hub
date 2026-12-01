// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests V5 (CWE-209/204) — generic 401/403/404 bodies, no names, roles or id existence in errors
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { api, ASSETS, TICKETS, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
let fx: Fixtures;
let t: Tokens;

beforeAll(async () => {
  fx = await createFixtures('errors');
  t = await tokensFor(fx);
});
afterAll(async () => {
  await fx?.cleanup();
});

describe('V5 errors do not disclose names, roles or id existence', () => {
  it('uses one generic 403 body for a missing role', async () => {
    const res = await api(app, t.student).post(ASSETS).send({ name: 'x', category: 'hardware', department: 'd', totalStock: 1 });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: { message: 'Forbidden' } });
    const faculty = await api(app, t.instructor).post(`${TICKETS}/00000000-0000-4000-8000-000000000000/allocate`).send({});
    expect(faculty.body).toEqual({ error: { message: 'Forbidden' } });
  });

  it('answers a missing and a not-yours ticket identically (no id oracle)', async () => {
    const mine = (await api(app, t.instructor).post(TICKETS).send({ title: 'x', courseId: fx.course.id, items: [{ assetId: fx.license.id }] })).body.id;
    const foreign = await api(app, t.otherInstructor).get(`${TICKETS}/${mine}`);
    const missing = await api(app, t.otherInstructor).get(`${TICKETS}/00000000-0000-4000-8000-000000000000`);
    expect(foreign.status).toBe(404);
    expect(foreign.body).toEqual({ error: { message: 'Not found' } });
    expect(missing.body).toEqual(foreign.body);
  });

  it('never names a person or a role in any error', async () => {
    const bodies = [
      await api(app, t.otherInstructor).post(TICKETS).send({ title: 'x', courseId: fx.course.id, items: [{ assetId: fx.license.id }] }),
      await api(app, t.student).post(TICKETS).send({ title: 'x', courseId: fx.course.id, items: [{ assetId: fx.license.id }] }),
      await api(app, t.admin).put(`${TICKETS}/00000000-0000-4000-8000-000000000000`).send({ status: 'approved' }),
      await api(app, t.admin).post(`${ASSETS}/${fx.laptop.id}/return`).send({ allocationId: '00000000-0000-4000-8000-000000000000' }),
    ];
    for (const res of bodies) {
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(fx.instructor.name);
      expect(text).not.toContain(fx.otherInstructor.name);
      expect(text).not.toMatch(/instructor|faculty|it_director|admin|requires role|actorId|requesterId|is not the/i);
    }
  });

  it('does not echo the requested path on unknown routes', async () => {
    const res = await api(app, t.admin).get('/api/v1/assets/tickets/x/y/secret-path');
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('secret-path');
    expect(res.body).toEqual({ error: { message: 'Not found' } });
  });

  it('keeps validation errors field-level and generic', async () => {
    const res = await api(app, t.admin).post(ASSETS).send({ name: '', unknown: 1 });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error)).toEqual(['message', 'details']);
    expect(res.body.error.details.every((d: object) => Object.keys(d).sort().join() === 'message,path')).toBe(true);
  });

  it('has no unauthenticated behavior difference between known and unknown ids', async () => {
    const a = await request(app).get(`${TICKETS}/00000000-0000-4000-8000-000000000000`);
    const b = await request(app).get(`${TICKETS}/not-a-uuid`);
    expect(a.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });
});
