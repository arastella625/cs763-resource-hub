// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — tests for field encryption at rest (AES-256-GCM), the append-only audit trail,
//                 rate limiting, generic errors and the encryption-key startup checks
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { decryptToken, encryptToken, isEncryptedToken, maskToken, parseEncryptionKey } from '../src/lib/fieldCrypto.js';
import { prisma } from '../src/lib/prisma.js';
import { as, type Caller } from './helpers/auth.js';
import { createFixtures, type Fixtures } from './helpers/fixtures.js';

const app = createApp();
const TICKETS = '/api/v1/assets/tickets';
let fx: Fixtures;
let admin: Caller;
let owner: Caller;

beforeAll(async () => {
  fx = await createFixtures('controls');
  admin = as(app, fx.tokens.admin);
  owner = as(app, fx.tokens.instructor);
});

afterAll(async () => {
  await fx?.cleanup();
});

async function allocatedTicket() {
  const created = await owner.post(TICKETS).send({ title: 'keys', courseId: fx.course.id, items: [{ assetId: fx.license.id }] });
  await admin.put(`${TICKETS}/${created.body.id}`).send({ status: 'approved' });
  const allocated = await admin.post(`${TICKETS}/${created.body.id}/allocate`).send({});
  expect(allocated.status).toBe(200);
  return { ticketId: created.body.id as string, allocation: allocated.body.allocations[0] as { id: string; token: string } };
}

describe('application-layer encryption of Allocation.token', () => {
  it('round-trips with a unique nonce per value and binds the allocation id', () => {
    const key = randomBytes(32);
    const a = encryptToken('LIC-AAAAA-BBBBB', 'id-1', key);
    const b = encryptToken('LIC-AAAAA-BBBBB', 'id-1', key);
    expect(a).not.toBe(b);
    expect(isEncryptedToken(a)).toBe(true);
    expect(decryptToken(a, 'id-1', key)).toBe('LIC-AAAAA-BBBBB');
    expect(() => decryptToken(a, 'id-2', key)).toThrow(); // moved to another row
    expect(() => decryptToken(a, 'id-1', randomBytes(32))).toThrow(); // wrong key
    const [prefix, ver, nonce, tag, ct] = a.split(':');
    const flipped = Buffer.from(ct, 'base64url');
    flipped[0] ^= 1;
    expect(() => decryptToken([prefix, ver, nonce, tag, flipped.toString('base64url')].join(':'), 'id-1', key)).toThrow();
  });

  it('masks keys to the kind prefix and last four characters', () => {
    expect(maskToken('LIC-ABCDE-FGHJK-LMNPQ-RSTUV-WXYZ2')).toBe('LIC-****-XYZ2');
    expect(maskToken('HW-ABCD-EFGH-JKLM')).toBe('HW-****-JKLM');
  });

  it('refuses a missing, non-base64 or wrong-length key', () => {
    expect(() => parseEncryptionKey(undefined)).toThrow('TOKEN_ENCRYPTION_KEY is required');
    expect(() => parseEncryptionKey('replace-with-openssl-rand-base64-32')).toThrow('base64');
    expect(() => parseEncryptionKey(randomBytes(16).toString('base64'))).toThrow('32 bytes');
    expect(parseEncryptionKey(randomBytes(32).toString('base64'))).toHaveLength(32);
  });

  it('stores only ciphertext in the database', async () => {
    const { allocation } = await allocatedTicket();
    const [row] = await prisma.$queryRaw<{ token: string; tokenPreview: string }[]>`
      SELECT "token", "tokenPreview" FROM "Allocation" WHERE "id" = ${allocation.id}::uuid`;
    expect(row.token.startsWith('enc:v1:')).toBe(true);
    expect(row.token).not.toContain(allocation.token);
    expect(row.tokenPreview).toBe(maskToken(allocation.token));
    expect(decryptToken(row.token, allocation.id)).toBe(allocation.token);
  });

  it('the database refuses a cleartext token', async () => {
    const { allocation } = await allocatedTicket();
    await expect(
      prisma.$executeRaw`UPDATE "Allocation" SET "token" = 'LIC-PLAIN-TEXT' WHERE "id" = ${allocation.id}::uuid`,
    ).rejects.toThrow();
  });
});

describe('append-only audit trail', () => {
  it('records state changes and key reveals with the actor from the token', async () => {
    const { ticketId, allocation } = await allocatedTicket();
    const rows = await prisma.auditEvent.findMany({ where: { OR: [{ entityId: ticketId }, { entityId: allocation.id }] } });
    const actions = rows.map((r) => `${r.action}:${r.actorSub}`);
    expect(actions).toEqual(
      expect.arrayContaining([
        `ticket.created:${fx.instructor.sub}`,
        `ticket.transition:${fx.admin.sub}`,
        `ticket.allocated:${fx.admin.sub}`,
        `allocation.created:${fx.admin.sub}`,
        `allocation.token_revealed:${fx.admin.sub}`,
      ]),
    );
    // Audit details never carry the key.
    expect(JSON.stringify(rows)).not.toContain(allocation.token);

    await owner.get('/api/v1/assets/allocations').query({ courseId: fx.course.id });
    const reveals = await prisma.auditEvent.count({
      where: { action: 'allocation.token_revealed', entityId: allocation.id, actorSub: fx.instructor.sub! },
    });
    expect(reveals).toBe(1);
  });

  it('records asset changes', async () => {
    const created = await admin
      .post('/api/v1/assets')
      .send({ name: `Audit ${fx.tag}`, category: 'hardware', department: fx.department, totalStock: 1 });
    await admin.put(`/api/v1/assets/${created.body.id}`).send({ totalStock: 2 });
    await admin.delete(`/api/v1/assets/${created.body.id}`);
    const rows = await prisma.auditEvent.findMany({ where: { entityId: created.body.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual(['asset.created', 'asset.updated', 'asset.retired']);
    expect(rows.every((r) => r.actorSub === fx.admin.sub)).toBe(true);
  });

  it('the database refuses UPDATE, DELETE and TRUNCATE of audit rows', async () => {
    const row = await prisma.auditEvent.findFirstOrThrow({ where: { actorSub: fx.admin.sub! } });
    await expect(prisma.auditEvent.update({ where: { id: row.id }, data: { action: 'forged' } })).rejects.toThrow();
    await expect(prisma.auditEvent.delete({ where: { id: row.id } })).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe('TRUNCATE "AuditEvent"')).rejects.toThrow();
    expect((await prisma.auditEvent.findUniqueOrThrow({ where: { id: row.id } })).action).toBe(row.action);
  });

  it('ticket events cannot be edited or deleted while their ticket exists', async () => {
    const { ticketId } = await allocatedTicket();
    const event = await prisma.ticketEvent.findFirstOrThrow({ where: { ticketId } });
    await expect(prisma.ticketEvent.update({ where: { id: event.id }, data: { note: 'forged' } })).rejects.toThrow();
    await expect(prisma.ticketEvent.delete({ where: { id: event.id } })).rejects.toThrow();
  });

  it('exposes no API to change or remove audit rows', async () => {
    for (const method of ['get', 'put', 'delete'] as const) {
      expect((await admin[method]('/api/v1/audit')).status).toBe(404);
    }
  });
});

describe('availability: rate limiting', () => {
  it('limits each authenticated client independently (429)', async () => {
    const limited = createApp({ rateLimit: { perClientMax: 3 } });
    const a = as(limited, fx.tokens.student);
    const b = as(limited, fx.tokens.admin);
    for (let i = 0; i < 3; i++) expect((await a.get('/api/v1/assets').query({ limit: 1 })).status).toBe(200);
    const blocked = await a.get('/api/v1/assets').query({ limit: 1 });
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: { message: 'Too many requests' } });
    expect((await b.get('/api/v1/assets').query({ limit: 1 })).status).toBe(200);
  });

  it('limits unauthenticated floods per IP before token verification', async () => {
    const limited = createApp({ rateLimit: { perIpMax: 2 } });
    expect((await request(limited).get('/api/v1/assets')).status).toBe(401);
    expect((await request(limited).get('/api/v1/assets')).status).toBe(401);
    expect((await request(limited).get('/api/v1/assets')).status).toBe(429);
  });
});

describe('generic errors', () => {
  it('malformed JSON and unknown routes get fixed messages', async () => {
    const bad = await admin.post('/api/v1/assets').set('Content-Type', 'application/json').send('{"name":');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: { message: 'Invalid request' } });

    const missing = await admin.get('/api/v1/nope');
    expect(missing.body).toEqual({ error: { message: 'Not found' } });
  });
});
