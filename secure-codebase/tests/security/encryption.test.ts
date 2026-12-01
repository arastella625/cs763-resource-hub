// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests T3 — AES-256-GCM field encryption of Allocation.token: format, AAD binding, tamper refusal, key config, legacy re-encryption
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { decryptField, encryptField, loadEncryptionKey } from '../../src/lib/crypto.js';
import { encryptLegacyTokens } from '../../src/lib/legacyTokens.js';
import { prisma } from '../../src/lib/prisma.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { ALLOCATIONS, api, ticketFlow, TICKETS, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
const aad = (id: string) => `Allocation|token|${id}`;

describe('field encryption primitives', () => {
  it('round-trips and uses the versioned v1 format with a fresh nonce', () => {
    const a = encryptField('LIC-AAAAA-BBBBB', aad('x'));
    const b = encryptField('LIC-AAAAA-BBBBB', aad('x'));
    expect(a).toMatch(/^v1:[A-Za-z0-9+/]+=*:[A-Za-z0-9+/]+=*$/);
    expect(a).not.toContain('LIC-AAAAA');
    expect(a).not.toBe(b);
    expect(Buffer.from(a.split(':')[1]!, 'base64')).toHaveLength(12);
    expect(decryptField(a, aad('x'))).toBe('LIC-AAAAA-BBBBB');
  });

  it('refuses a different AAD, a flipped byte, a truncated value and an unknown version', () => {
    const enc = encryptField('secret-value', aad('one'));
    expect(() => decryptField(enc, aad('two'))).toThrow();
    const [v, nonce, body] = enc.split(':') as [string, string, string];
    const raw = Buffer.from(body, 'base64');
    raw[0] = raw[0]! ^ 0x01;
    expect(() => decryptField(`${v}:${nonce}:${raw.toString('base64')}`, aad('one'))).toThrow();
    const tag = Buffer.from(body, 'base64');
    tag[tag.length - 1] = tag[tag.length - 1]! ^ 0x80;
    expect(() => decryptField(`${v}:${nonce}:${tag.toString('base64')}`, aad('one'))).toThrow();
    expect(() => decryptField(`${v}:${nonce}:`, aad('one'))).toThrow();
    expect(() => decryptField(`v2:${nonce}:${body}`, aad('one'))).toThrow();
    expect(() => decryptField('LIC-PLAINTEXT', aad('one'))).toThrow();
  });

  it('refuses a ciphertext whose authentication tag was shortened to 12 bytes', () => {
    const [v, nonce, body] = encryptField('secret-value', aad('one')).split(':') as [string, string, string];
    const raw = Buffer.from(body, 'base64');
    const shortTag = Buffer.concat([raw.subarray(0, raw.length - 16), raw.subarray(raw.length - 16, raw.length - 4)]);
    expect(() => decryptField(`${v}:${nonce}:${shortTag.toString('base64')}`, aad('one'))).toThrow();
  });
});

describe('FIELD_ENCRYPTION_KEY loading (startup fails without a valid key)', () => {
  it('requires exactly 32 base64 bytes', () => {
    expect(loadEncryptionKey({ FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') })).toHaveLength(32);
    expect(() => loadEncryptionKey({})).toThrow();
    expect(() => loadEncryptionKey({ FIELD_ENCRYPTION_KEY: '' })).toThrow();
    expect(() => loadEncryptionKey({ FIELD_ENCRYPTION_KEY: randomBytes(16).toString('base64') })).toThrow();
    expect(() => loadEncryptionKey({ FIELD_ENCRYPTION_KEY: randomBytes(33).toString('base64') })).toThrow();
    expect(() => loadEncryptionKey({ FIELD_ENCRYPTION_KEY: 'replace-with-base64-key' })).toThrow();
  });
});

describe('Allocation.token at rest and on every output path', () => {
  let fx: Fixtures;
  let t: Tokens;
  let ticketId: string;
  let allocations: { id: string; assetId: string }[];
  const plain: Record<string, string> = {};

  beforeAll(async () => {
    fx = await createFixtures('enc');
    t = await tokensFor(fx);
    ticketId = await ticketFlow(
      app,
      t,
      {
        title: 'enc',
        courseId: fx.course.id,
        items: [{ assetId: fx.license.id }, { assetId: fx.laptop.id }, { assetId: fx.voucher.id, creditAmount: 10 }],
      },
      { allocate: true },
    );
    allocations = await prisma.allocation.findMany({ where: { ticketId }, select: { id: true, assetId: true } });
    const detail = await api(app, t.admin).get(`${TICKETS}/${ticketId}`);
    for (const a of detail.body.allocations) plain[a.id] = a.token;
  });
  afterAll(async () => {
    await fx?.cleanup();
  });

  const raw = (id: string) =>
    prisma.$queryRaw<{ token: string }[]>`SELECT "token" FROM "Allocation" WHERE "id" = ${id}::uuid`.then((r) => r[0]!.token);

  it('stores only v1 ciphertext, never the issued key', async () => {
    expect(allocations).toHaveLength(3);
    for (const a of allocations) {
      const stored = await raw(a.id);
      expect(stored.startsWith('v1:')).toBe(true);
      expect(stored).not.toMatch(/^(LIC|VCH|HW)-/);
      expect(stored).not.toContain(plain[a.id]!);
      expect(decryptField(stored, aad(a.id))).toBe(plain[a.id]);
    }
  });

  it('returns the byte-identical key on every output path for authorized callers', async () => {
    const list = await api(app, t.admin).get(ALLOCATIONS).query({ courseId: fx.course.id });
    const viaDetail = await api(app, t.instructor).get(`${TICKETS}/${ticketId}`);
    for (const a of allocations) {
      expect(list.body.data.find((r: { id: string }) => r.id === a.id).token).toBe(plain[a.id]);
      expect(viaDetail.body.allocations.find((r: { id: string }) => r.id === a.id).token).toBe(plain[a.id]);
    }
    const laptop = allocations.find((a) => a.assetId === fx.laptop.id)!;
    const returned = await api(app, t.admin)
      .post(`/api/v1/assets/${fx.laptop.id}/return`)
      .send({ allocationId: laptop.id });
    expect(returned.body.allocation.token).toBe(plain[laptop.id]);
  });

  it('gives no key value to callers who may not see it', async () => {
    for (const token of [t.otherInstructor, t.student]) {
      const res = await api(app, token).get(ALLOCATIONS).query({ limit: 200, status: 'all' });
      expect(JSON.stringify(res.body)).not.toMatch(/(LIC|VCH|HW)-|v1:/);
    }
    const asBystander = await api(app, t.otherInstructor).get(`${TICKETS}/${ticketId}`);
    expect(asBystander.status).toBe(404);
    expect(JSON.stringify(asBystander.body)).not.toMatch(/(LIC|VCH|HW)-|v1:/);
  });

  it('never returns the stored ciphertext either', async () => {
    const res = await api(app, t.admin).get(ALLOCATIONS).query({ courseId: fx.course.id });
    expect(JSON.stringify(res.body)).not.toContain('v1:');
  });

  it('refuses a ciphertext moved to another record and a flipped byte', async () => {
    const [a, b] = allocations as unknown as [{ id: string }, { id: string }];
    const original = await raw(b.id);
    const moved = await raw(a.id);
    try {
      await prisma.$executeRaw`UPDATE "Allocation" SET "token" = ${moved} WHERE "id" = ${b.id}::uuid`;
      // status=all: the returned laptop allocation is part of the listing whichever record was swapped
      const res = await api(app, t.admin).get(ALLOCATIONS).query({ courseId: fx.course.id, status: 'all' });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toMatch(/(LIC|VCH|HW)-/);
      expect(res.body).toEqual({ error: { message: 'Internal server error' } });

      const buf = Buffer.from(original.split(':')[2]!, 'base64');
      buf[2] = buf[2]! ^ 0x01;
      const flipped = `v1:${original.split(':')[1]}:${buf.toString('base64')}`;
      await prisma.$executeRaw`UPDATE "Allocation" SET "token" = ${flipped} WHERE "id" = ${b.id}::uuid`;
      const res2 = await api(app, t.admin).get(`${TICKETS}/${ticketId}`);
      expect(res2.status).toBe(500);
      expect(JSON.stringify(res2.body)).not.toMatch(/(LIC|VCH|HW)-/);
    } finally {
      await prisma.$executeRaw`UPDATE "Allocation" SET "token" = ${original} WHERE "id" = ${b.id}::uuid`;
    }
  });

  it('re-encrypts legacy plaintext rows so nothing sensitive stays in plaintext', async () => {
    const id = randomUUID();
    const legacyKey = `LIC-LEGACY-${id.slice(0, 5).toUpperCase()}`;
    const src = allocations[0]!;
    const existing = await prisma.allocation.findUniqueOrThrow({ where: { id: src.id } });
    const ticketItem = await prisma.ticketItem.create({ data: { ticketId, assetId: fx.license.id, quantity: 1 } });
    await prisma.allocation.create({
      data: {
        id,
        ticketId,
        ticketItemId: ticketItem.id,
        assetId: fx.license.id,
        courseId: existing.courseId,
        quantity: 1,
        token: legacyKey,
        status: 'issued',
        allocatedBySub: fx.admin.id,
      },
    });
    expect(await raw(id)).toBe(legacyKey);
    const count = await encryptLegacyTokens();
    expect(count).toBeGreaterThanOrEqual(1);
    const stored = await raw(id);
    expect(stored.startsWith('v1:')).toBe(true);
    expect(decryptField(stored, aad(id))).toBe(legacyKey);
    expect(await encryptLegacyTokens()).toBe(0);
  });
});
