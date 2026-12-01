// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests (STRIDE T2, V6, H1-H3) — headers, CORS, rate limiting, read path without write transactions, statement timeout, Dockerfile
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { errorHandler } from '../../src/lib/errors.js';
import { prisma } from '../../src/lib/prisma.js';
import { sweepOverdue } from '../../src/services/assetService.js';
import { createFixtures, type Fixtures } from '../helpers/fixtures.js';
import { tokenFor } from '../helpers/auth.js';
import { api, ASSETS, ticketFlow, type Tokens, tokensFor } from '../helpers/world.js';

const app = createApp();
let fx: Fixtures;
let t: Tokens;

beforeAll(async () => {
  fx = await createFixtures('platform');
  t = await tokensFor(fx);
});
afterAll(async () => {
  await fx?.cleanup();
});

describe('H1 headers, CORS and error handler', () => {
  it('sets security headers and hides the framework', async () => {
    for (const res of [await request(app).get('/api/v1/health'), await api(app, t.admin).get(ASSETS)]) {
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBeDefined();
      expect(res.headers['strict-transport-security']).toBeDefined();
      expect(res.headers['content-security-policy']).toBeDefined();
    }
  });

  it('is deny-by-default for CORS (no allow headers, preflight refused)', async () => {
    const simple = await api(app, t.admin).get(ASSETS).set('Origin', 'https://evil.example');
    expect(simple.headers['access-control-allow-origin']).toBeUndefined();
    const preflight = await request(app)
      .options(ASSETS)
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'DELETE');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
    expect(preflight.status).toBe(401);
  });

  it('answers unexpected errors with a generic body and no stack', async () => {
    const mini = express();
    mini.get('/boom', () => {
      throw new Error('secret detail /srv/app/db.ts');
    });
    mini.get('/reject', async () => {
      throw new Error('async secret');
    });
    mini.use(errorHandler);
    for (const path of ['/boom', '/reject']) {
      const res = await request(mini).get(path);
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { message: 'Internal server error' } });
    }
  });
});

describe('H2 rate limiting (STRIDE T2)', () => {
  it('limits per token sub, with separate buckets for different callers', async () => {
    const limited = createApp({ rateLimit: { limit: 3, windowMs: 60_000 } });
    const a = await tokenFor('aaaaaaaa-0000-4000-8000-000000000001', ['student']);
    const b = await tokenFor('aaaaaaaa-0000-4000-8000-000000000002', ['student']);
    const call = (tok: string) => request(limited).get(ASSETS).set('Authorization', `Bearer ${tok}`);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await call(a)).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect((await call(b)).status).toBe(200);
    const blocked = await call(a);
    expect(blocked.body).toEqual({ error: { message: 'Too many requests' } });
    expect(blocked.headers['retry-after'] ?? blocked.headers['ratelimit']).toBeDefined();
  });

  it('limits unauthenticated clients by IP', async () => {
    const limited = createApp({ rateLimit: { limit: 2, windowMs: 60_000 } });
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await request(limited).get(ASSETS)).status);
    expect(codes).toContain(429);
  });
});

describe('T2 reads do not start write transactions or wait on allocation locks', () => {
  it('does not write when nothing is overdue', async () => {
    const before = await prisma.asset.findUniqueOrThrow({ where: { id: fx.laptop.id } });
    expect(await sweepOverdue()).toEqual([]);
    const after = await prisma.asset.findUniqueOrThrow({ where: { id: fx.laptop.id } });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('skips rows that the allocation engine holds locked instead of blocking', async () => {
    const id = await ticketFlow(app, t, { title: 'lock', courseId: fx.course.id, items: [{ assetId: fx.laptop.id }] }, { allocate: true });
    const alloc = await prisma.allocation.findFirstOrThrow({ where: { ticketId: id } });
    const past = new Date(Date.now() - 5 * 86_400_000);
    await prisma.allocation.update({ where: { id: alloc.id }, data: { allocatedAt: past, dueAt: new Date(past.getTime() + 86_400_000) } });

    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const lockTaken = new Promise<void>((r) => (locked = r));
    const holder = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Allocation" WHERE "id" = ${alloc.id}::uuid FOR UPDATE`;
      locked();
      await held;
    });
    await lockTaken;
    const started = Date.now();
    try {
      const flagged = await sweepOverdue();
      expect(Date.now() - started).toBeLessThan(2000);
      expect(flagged).toEqual([]);
      expect((await prisma.allocation.findUniqueOrThrow({ where: { id: alloc.id } })).status).toBe('checkedout');
    } finally {
      release();
      await holder;
    }
    expect((await sweepOverdue()).length).toBeGreaterThanOrEqual(1);
    expect((await prisma.allocation.findUniqueOrThrow({ where: { id: alloc.id } })).status).toBe('overdue');
  });

  it('sets a statement timeout on database connections', async () => {
    const rows = await prisma.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`;
    expect(rows[0]!.statement_timeout).not.toBe('0');
  });
});

describe('V6 container hardening (Dockerfile)', () => {
  const docker = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  const runtime = docker.slice(docker.indexOf('AS runtime'));

  it('runs the runtime stage as a non-root user with a HEALTHCHECK', () => {
    expect(runtime).toMatch(/^USER\s+(node|\d+:?\d*)\s*$/m);
    expect(runtime).not.toMatch(/^USER\s+(root|0)\b/m);
    expect(runtime).toMatch(/^HEALTHCHECK\b/m);
  });

  it('keeps the package manager out of the runtime image', () => {
    expect(runtime).toMatch(/rm -rf[^\n]*\/usr\/local\/lib\/node_modules\/npm/);
  });

  it('bakes no secrets into the image or compose file', () => {
    const compose = readFileSync(new URL('../../docker-compose.yml', import.meta.url), 'utf8');
    expect(docker + compose).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|FIELD_ENCRYPTION_KEY=\S/);
    expect(compose).not.toMatch(/^\s*POSTGRES_PASSWORD:\s*(?!\$\{)\S/m);
  });
});
