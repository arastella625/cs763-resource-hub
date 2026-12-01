// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests T4 — allowlist validation on every write endpoint, path and query parameter, body limit, ReDoS inputs
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { ALLOCATIONS, api, ASSETS, TICKETS, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
const BAD_ID = 'not-a-uuid';
const GOOD_ID = '00000000-0000-4000-8000-000000000000';
let fx: Fixtures;
let t: Tokens;

beforeAll(async () => {
  fx = await createFixtures('valid');
  t = await tokensFor(fx);
});
afterAll(async () => {
  await fx?.cleanup();
});

type Body = () => Record<string, unknown>;
const asset = (over: Record<string, unknown> = {}) => ({ name: 'Switch', category: 'hardware', department: 'IT', totalStock: 1, ...over });
// Ticket bodies reference the fixtures, which exist only after beforeAll, so tables hold factories.
const ticket = (over: Record<string, unknown> = {}) => ({
  title: 'T',
  courseId: fx.course.id,
  items: [{ assetId: fx.license.id, quantity: 1 }],
  ...over,
});

const invalidAssetBodies: [string, Record<string, unknown>][] = [
  ['unknown field', asset({ owner: 'x' })],
  ['wrong type', asset({ totalStock: '3' })],
  ['too long', asset({ name: 'a'.repeat(201) })],
  ['bad enum', asset({ category: 'rocket' })],
  ['negative number', asset({ totalStock: -1 })],
  ['fractional number', asset({ totalStock: 1.5 })],
  ['huge number', asset({ totalStock: 10 ** 9 })],
];

describe.each(invalidAssetBodies)('POST /assets with %s', (_name, body) => {
  it('returns 400 with a field-level message only', async () => {
    const res = await api(app, t.admin).post(ASSETS).send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.message).toBe('Validation failed');
    expect(JSON.stringify(res.body)).not.toMatch(/stack|prisma|at \w+\.|node_modules/i);
  });
});

describe('PUT /assets/:id', () => {
  it.each([
    ['unknown field', { retiredAt: null }],
    ['wrong type', { totalStock: 'x' }],
    ['too long', { description: 'd'.repeat(2001) }],
    ['empty body', {}],
  ])('rejects %s', async (_n, body) => {
    expect((await api(app, t.admin).put(`${ASSETS}/${fx.laptop.id}`).send(body)).status).toBe(400);
  });
  it('rejects a bad id', async () => {
    expect((await api(app, t.admin).put(`${ASSETS}/${BAD_ID}`).send({ name: 'x' })).status).toBe(400);
    expect((await api(app, t.admin).delete(`${ASSETS}/${BAD_ID}`)).status).toBe(400);
    expect((await api(app, t.admin).get(`${ASSETS}/${BAD_ID}`)).status).toBe(400);
  });
});

describe('POST /assets/:id/return', () => {
  it.each([
    ['unknown field', { allocationId: GOOD_ID, actorId: GOOD_ID }],
    ['bad id', { allocationId: BAD_ID }],
    ['wrong type', { allocationId: 5 }],
    ['too long note', { allocationId: GOOD_ID, note: 'n'.repeat(1001) }],
  ])('rejects %s', async (_n, body) => {
    expect((await api(app, t.admin).post(`${ASSETS}/${fx.laptop.id}/return`).send(body)).status).toBe(400);
  });
});

describe('POST /tickets', () => {
  const cases: [string, Body][] = [
    ['unknown field', () => ticket({ priorityBoost: 1 })],
    ['actorId', () => ticket({ actorId: GOOD_ID })],
    ['wrong type', () => ticket({ title: 5 })],
    ['too long', () => ticket({ title: 't'.repeat(201) })],
    ['bad course id', () => ticket({ courseId: BAD_ID })],
    ['both course and lab', () => ticket({ labId: fx.lab.id })],
    ['no items', () => ticket({ items: [] })],
    ['too many items', () => ticket({ items: Array.from({ length: 26 }, () => ({ assetId: fx.license.id })) })],
    ['unknown item field', () => ticket({ items: [{ assetId: fx.license.id, price: 1 }] })],
    ['bad item id', () => ticket({ items: [{ assetId: BAD_ID }] })],
    ['bad priority', () => ticket({ priority: 'asap' })],
    ['huge quantity', () => ticket({ items: [{ assetId: fx.license.id, quantity: 100_000 }] })],
  ];
  it.each(cases)('rejects %s', async (_n, body) => {
    expect((await api(app, t.instructor).post(TICKETS).send(body())).status).toBe(400);
  });
});

describe('PUT /tickets/:id, DELETE and allocate', () => {
  it('rejects bad ids, unknown fields and wrong types', async () => {
    expect((await api(app, t.instructor).put(`${TICKETS}/${BAD_ID}`).send({ title: 'x' })).status).toBe(400);
    expect((await api(app, t.instructor).delete(`${TICKETS}/${BAD_ID}`)).status).toBe(400);
    expect((await api(app, t.admin).post(`${TICKETS}/${BAD_ID}/allocate`).send({})).status).toBe(400);
    const id = (await api(app, t.instructor).post(TICKETS).send(ticket())).body.id;
    const url = `${TICKETS}/${id}`;
    for (const body of [{ owner: 'x' }, { title: 5 }, { title: 't'.repeat(201) }, { status: 'weird' }, { items: 'x' }, {}]) {
      expect((await api(app, t.instructor).put(url).send(body)).status).toBe(400);
    }
    expect((await api(app, t.admin).post(`${url}/allocate`).send({ note: 'n'.repeat(2001) })).status).toBe(400);
    expect((await api(app, t.admin).post(`${url}/allocate`).send({ unknown: 1 })).status).toBe(400);
  });
});

describe('query parameters', () => {
  it.each([
    [ASSETS, { limit: 500 }],
    [ASSETS, { limit: 0 }],
    [ASSETS, { offset: 10_000_000 }],
    [ASSETS, { offset: -1 }],
    [ASSETS, { category: 'rocket' }],
    [ASSETS, { courseId: BAD_ID }],
    [ASSETS, { unknownParam: 'x' }],
    [ASSETS, { q: 'q'.repeat(201) }],
    [TICKETS, { status: 'weird' }],
    [TICKETS, { requesterSub: BAD_ID }],
    [TICKETS, { limit: 201 }],
    [TICKETS, { nope: 1 }],
    [ALLOCATIONS, { limit: 1000 }],
    [ALLOCATIONS, { courseId: BAD_ID }],
    [ALLOCATIONS, { zzz: 1 }],
  ])('GET %s %j is 400', async (url, query) => {
    expect((await api(app, t.admin).get(url).query(query)).status).toBe(400);
  });
});

describe('V2 ReDoS and size limits', () => {
  it('rejects pathological amount strings quickly', async () => {
    const started = Date.now();
    for (const bad of ['1'.repeat(50_000), `${'9'.repeat(40_000)}.x`, '9'.repeat(5000) + '!']) {
      const res = await api(app, t.admin).post(ASSETS).send(asset({ category: 'cloud_voucher', creditTotal: bad }));
      expect(res.status).toBe(400);
    }
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('answers an oversized body with 413 and a generic message', async () => {
    const res = await api(app, t.admin).post(ASSETS).send(asset({ description: 'x'.repeat(200_000) }));
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: { message: 'Payload too large' } });
  });

  it('answers malformed JSON with 400', async () => {
    const res = await api(app, t.admin).post(ASSETS).set('Content-Type', 'application/json').send('{"name":');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'Malformed JSON body' } });
  });
});
