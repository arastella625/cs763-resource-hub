// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — negative authentication tests: expired, wrong-audience, wrong-issuer, alg:none,
//                 HS256 key confusion, bad/unknown keys, jku injection, malformed; plus fail-fast configuration
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalJWKSet, type JWTPayload, SignJWT } from 'jose';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { loadAuthConfig } from '../src/lib/config.js';
import { roleFromClaims, verifyAccessToken } from '../src/middleware/authenticate.js';
import { AUDIENCE, ISSUER, mintToken, TEST_KID } from './helpers/auth.js';

const app = createApp();
const PROTECTED = '/api/v1/assets';
const fixtures = JSON.parse(readFileSync('tests/fixtures/negative-tokens.json', 'utf8')) as Record<
  string,
  { expect: 'accept' | 'reject'; why: string; token: string }
>;

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);
const baseClaims = () => ({ iss: ISSUER, aud: AUDIENCE, sub: 'alice', iat: now(), nbf: now(), exp: now() + 3600, jti: randomUUID(), roles: ['student'] });

async function expect401(token: string | undefined, header?: string) {
  const req = request(app).get(PROTECTED);
  if (header !== undefined) req.set('Authorization', header);
  else if (token !== undefined) req.set('Authorization', `Bearer ${token}`);
  const res = await req;
  expect(res.status).toBe(401);
  expect(res.body).toEqual({ error: { message: 'Unauthorized' } });
  expect(res.headers['www-authenticate']).toBe('Bearer realm="cs763-api"');
}

describe('authentication middleware', () => {
  it('accepts a freshly minted RS256 token with the right iss, aud and kid', async () => {
    const res = await request(app).get(PROTECTED).set('Authorization', `Bearer ${await mintToken('alice', ['student'])}`);
    expect(res.status).toBe(200);
  });

  it('accepts an aud array that contains the expected audience', async () => {
    const token = await mintToken('alice', ['student'], { claims: { aud: [AUDIENCE, 'some-other-api'] } });
    expect((await request(app).get(PROTECTED).set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('rejects a request without a token, with a non-Bearer scheme, or with garbage', async () => {
    await expect401(undefined);
    await expect401(undefined, `Basic ${Buffer.from('a:b').toString('base64')}`);
    await expect401(undefined, 'Bearer');
    await expect401('not.a.jwt');
  });

  it('protects unknown routes too (401 before 404)', async () => {
    expect((await request(app).get('/api/v1/does-not-exist')).status).toBe(401);
  });

  // Freshly crafted rejection cases: each differs from a valid token in exactly one way.
  it('rejects an expired token (exp one hour ago)', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { iat: now() - 7200, nbf: now() - 7200, exp: now() - 3600 } }));
  });

  it('rejects a token expired two minutes ago (beyond the clock tolerance)', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { exp: now() - 120 } }));
  });

  it('rejects a token without exp', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { exp: undefined } }));
  });

  it('rejects a token that is not yet valid (nbf in the future)', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { nbf: now() + 3600 } }));
  });

  it('rejects a wrong audience', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { aud: 'some-other-api' } }));
  });

  it('rejects a wrong issuer', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { iss: 'https://evil.example.com' } }));
  });

  it('rejects alg:none (unsigned) tokens', async () => {
    const token = `${b64url({ alg: 'none', typ: 'JWT', kid: TEST_KID })}.${b64url({ ...baseClaims(), roles: ['admin'] })}.`;
    await expect401(token);
  });

  it('rejects HS256 tokens signed with the public key as HMAC secret (key confusion)', async () => {
    const secret = readFileSync('keys/public.pem');
    const token = await new SignJWT({ ...baseClaims(), roles: ['admin'] } as JWTPayload)
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: TEST_KID })
      .sign(secret);
    await expect401(token);
  });

  it("rejects a token signed by another key that claims the issuer's kid", async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const token = await new SignJWT(baseClaims() as JWTPayload).setProtectedHeader({ alg: 'RS256', kid: TEST_KID }).sign(privateKey);
    await expect401(token);
  });

  it('rejects an unknown kid, a missing kid and a jku header', async () => {
    await expect401(await mintToken('alice', ['admin'], { header: { kid: 'unknown-key-id' } }));
    await expect401(await mintToken('alice', ['admin'], { header: { kid: undefined } }));
    await expect401(await mintToken('alice', ['admin'], { header: { jku: 'https://evil.example.com/jwks.json' } }));
  });

  it('rejects a tampered payload', async () => {
    const [h, , sig] = (await mintToken('alice', ['student'])).split('.');
    await expect401(`${h}.${b64url({ ...baseClaims(), roles: ['admin'] })}.${sig}`);
  });

  it('rejects malformed roles and empty sub', async () => {
    await expect401(await mintToken('alice', ['admin'], { claims: { roles: 'admin' } }));
    await expect401(await mintToken('', ['admin']));
  });

  // The provided harness fixtures: every "reject" entry must be refused.
  const rejectCases = Object.entries(fixtures).filter(([, f]) => f.expect === 'reject');
  it.each(rejectCases)('rejects fixture token %s', async (_name, f) => {
    await expect401(f.token);
  });

  it('covers the required fixture rejection cases', () => {
    const names = rejectCases.map(([n]) => n);
    expect(names).toEqual(expect.arrayContaining(['expired', 'wrong_audience', 'alg_none', 'hs256_key_confusion']));
  });
});

describe('verification routine (unit)', () => {
  const cfg = loadAuthConfig();
  const keySet = createLocalJWKSet(cfg.jwks);
  const verify = (token: string) => verifyAccessToken(`Bearer ${token}`, cfg, keySet);

  it('refuses alg:none and HS256 at the allowlist, before any key is used', async () => {
    await expect(verify(fixtures.alg_none.token)).rejects.toThrow('alg_not_allowed');
    await expect(verify(fixtures.hs256_key_confusion.token)).rejects.toThrow('alg_not_allowed');
    await expect(verify(fixtures.alg_not_allowed.token)).rejects.toThrow('alg_not_allowed');
  });

  it('refuses the jku injection fixture for its header', async () => {
    await expect(verify(fixtures.jku_injection.token)).rejects.toThrow('forbidden_header_param');
  });

  it('returns the verified identity with the mapped role', async () => {
    await expect(verify(await mintToken('carol', ['faculty_instructor']))).resolves.toEqual({
      sub: 'carol',
      roles: ['faculty_instructor'],
      role: 'faculty_instructor',
    });
  });

  it('maps token roles: admin > faculty_instructor > student', () => {
    expect(roleFromClaims(['faculty_instructor', 'admin'])).toBe('admin');
    expect(roleFromClaims(['faculty_instructor'])).toBe('faculty_instructor');
    expect(roleFromClaims(['user'])).toBe('student');
    expect(roleFromClaims([])).toBe('student');
  });
});

describe('fail-fast configuration', () => {
  const env = { JWT_ISSUER: ISSUER, JWT_AUDIENCE: AUDIENCE, JWT_ALGORITHMS: 'RS256,ES256', JWKS_PATH: 'keys/jwks.json' };
  let good: ReturnType<typeof loadAuthConfig>;
  beforeAll(() => {
    good = loadAuthConfig(env);
  });

  it('loads the local JWKS', () => {
    expect(good.algorithms).toEqual(['RS256', 'ES256']);
    expect(good.jwks.keys[0].kid).toBe(TEST_KID);
  });

  it.each(['JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ALGORITHMS', 'JWKS_PATH'])('refuses to start without %s', (name) => {
    expect(() => loadAuthConfig({ ...env, [name]: undefined })).toThrow(name);
  });

  it('refuses a missing JWKS file and private key material in the JWKS', () => {
    expect(() => loadAuthConfig({ ...env, JWKS_PATH: 'keys/does-not-exist.json' })).toThrow('JWKS_PATH');
    expect(() => loadAuthConfig({ ...env, JWKS_PATH: 'tests/fixtures/negative-tokens.json' })).toThrow('no keys');

    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const leaked = join(mkdtempSync(join(tmpdir(), 'jwks-')), 'jwks.json');
    writeFileSync(leaked, JSON.stringify({ keys: [{ ...privateKey.export({ format: 'jwk' }), kid: 'x', alg: 'RS256' }] }));
    expect(() => loadAuthConfig({ ...env, JWKS_PATH: leaked })).toThrow('private key material');
  });

  it('refuses to configure none or HS256', () => {
    expect(() => loadAuthConfig({ ...env, JWT_ALGORITHMS: 'RS256,none' })).toThrow('JWT_ALGORITHMS');
    expect(() => loadAuthConfig({ ...env, JWT_ALGORITHMS: 'HS256' })).toThrow('JWT_ALGORITHMS');
  });

  it('createApp throws when the auth configuration is missing', () => {
    const saved = process.env.JWKS_PATH;
    delete process.env.JWKS_PATH;
    try {
      expect(() => createApp()).toThrow('JWKS_PATH');
    } finally {
      process.env.JWKS_PATH = saved;
    }
  });
});
