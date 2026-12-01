// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 security tests T1 — JWT verification, algorithm allowlist, claim validation, deny-by-default routing, startup checks
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calculateJwkThumbprint, exportJWK } from 'jose';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { loadAuthConfig } from '../../src/auth/config.js';
import { b64url, makeToken, TEST_AUDIENCE, TEST_ISSUER, testKeys, testPublicPem } from '../helpers/auth.js';

const app = createApp();
const PROTECTED = '/api/v1/assets';

const get = (token?: string, scheme = 'Bearer') => {
  const req = request(app).get(PROTECTED);
  return token === undefined ? req : req.set('Authorization', `${scheme} ${token}`);
};

function expectDenied(res: request.Response) {
  expect(res.status).toBe(401);
  expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
  expect(res.body).toEqual({ error: { message: 'Unauthorized' } });
}

describe('T1 token verification on a protected route', () => {
  it('accepts a valid token', async () => {
    const res = await get(await makeToken());
    expect(res.status).toBe(200);
  });

  it('rejects a request without an Authorization header', async () => {
    expectDenied(await get());
  });

  it('rejects other schemes and malformed headers', async () => {
    const good = await makeToken();
    expectDenied(await get(good, 'Basic'));
    expectDenied(await request(app).get(PROTECTED).set('Authorization', 'Bearer'));
    expectDenied(await request(app).get(PROTECTED).set('Authorization', `Bearer ${good} extra`));
    expectDenied(await get('x'.repeat(20_000)));
  });

  it.each(['abc', 'a.b.c', '....', 'eyJhbGciOiJSUzI1NiJ9.e30.', '%%%.%%%.%%%'])('rejects the malformed token %s', async (t) => {
    expectDenied(await get(t));
  });

  it('rejects an expired token but allows 60 s of clock skew', async () => {
    expectDenied(await get(await makeToken({ exp: -3600 })));
    expectDenied(await get(await makeToken({ exp: -120 })));
    expect((await get(await makeToken({ exp: -30 }))).status).toBe(200);
  });

  it('rejects a token that is not valid yet (nbf in the future)', async () => {
    expectDenied(await get(await makeToken({ nbf: 3600 })));
    expect((await get(await makeToken({ nbf: 30 }))).status).toBe(200);
  });

  it('rejects a token without exp', async () => {
    expectDenied(await get(await makeToken({ exp: null })));
  });

  it('rejects a wrong issuer and a wrong audience', async () => {
    expectDenied(await get(await makeToken({ issuer: 'https://evil.example' })));
    expectDenied(await get(await makeToken({ audience: 'someone-else' })));
    expectDenied(await get(await makeToken({ audience: ['a', 'b'] })));
  });

  it('accepts an audience array that contains ours', async () => {
    expect((await get(await makeToken({ audience: ['other', TEST_AUDIENCE] }))).status).toBe(200);
  });

  it('rejects alg none', async () => {
    const payload = { sub: 's', roles: ['admin'], iss: TEST_ISSUER, aud: TEST_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 600 };
    expectDenied(await get(`${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.`));
    expectDenied(await get(`${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.AAAA`));
  });

  it('rejects HS256 signed with the public key as the HMAC secret', async () => {
    const secret = new TextEncoder().encode(testPublicPem);
    for (const alg of ['HS256', 'HS384', 'HS512']) expectDenied(await get(await makeToken({ alg, key: secret, roles: ['admin'] })));
  });

  it('rejects PS256 even when signed with the right key', async () => {
    expectDenied(await get(await makeToken({ alg: 'PS256' })));
  });

  it('rejects a token signed by a different key', async () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expectDenied(await get(await makeToken({ key: other.privateKey })));
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = (await makeToken({ roles: ['student'] })).split('.');
    const forged = { sub: 'x', roles: ['admin'], iss: TEST_ISSUER, aud: TEST_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 600 };
    expectDenied(await get(`${h}.${b64url(forged)}.${s}`));
  });

  it('rejects an unknown kid and accepts the right one', async () => {
    expectDenied(await get(await makeToken({ header: { kid: 'does-not-exist' } })));
    const kid = await calculateJwkThumbprint(await exportJWK(testKeys.publicKey));
    expect((await get(await makeToken({ header: { kid } }))).status).toBe(200);
  });

  it('rejects jku, x5u, jwk and x5c headers (keys are never taken from the token)', async () => {
    expectDenied(await get(await makeToken({ header: { jku: 'https://evil.example/jwks.json' } })));
    expectDenied(await get(await makeToken({ header: { x5u: 'https://evil.example/cert.pem' } })));
    expectDenied(await get(await makeToken({ header: { x5c: ['MIIB'] } })));
    const attacker = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = await exportJWK(attacker.publicKey);
    expectDenied(await get(await makeToken({ key: attacker.privateKey, header: { jwk } })));
  });

  it('rejects a token without sub or with roles that are not an array', async () => {
    expectDenied(await get(await makeToken({ omitSub: true })));
    expectDenied(await get(await makeToken({ roles: 'admin' })));
    expectDenied(await get(await makeToken({ roles: [1, 2] })));
  });

  it('never echoes token contents or library error text', async () => {
    const token = await makeToken({ exp: -3600 });
    const res = await get(token);
    const text = JSON.stringify(res.body) + JSON.stringify(res.headers);
    expect(text).not.toContain(token.split('.')[1]);
    expect(text.toLowerCase()).not.toMatch(/exp|claim|signature|jwt|jose/);
  });
});

describe('A1 deny by default', () => {
  it('keeps only the health endpoint open', async () => {
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });

  it.each([
    ['get', '/api/v1/assets'],
    ['post', '/api/v1/assets'],
    ['get', '/api/v1/assets/11111111-1111-4111-8111-111111111111'],
    ['put', '/api/v1/assets/11111111-1111-4111-8111-111111111111'],
    ['delete', '/api/v1/assets/11111111-1111-4111-8111-111111111111'],
    ['post', '/api/v1/assets/11111111-1111-4111-8111-111111111111/return'],
    ['get', '/api/v1/assets/tickets'],
    ['post', '/api/v1/assets/tickets'],
    ['get', '/api/v1/assets/tickets/11111111-1111-4111-8111-111111111111'],
    ['put', '/api/v1/assets/tickets/11111111-1111-4111-8111-111111111111'],
    ['delete', '/api/v1/assets/tickets/11111111-1111-4111-8111-111111111111'],
    ['post', '/api/v1/assets/tickets/11111111-1111-4111-8111-111111111111/allocate'],
    ['get', '/api/v1/assets/allocations'],
    ['get', '/api/v1/does-not-exist'],
    ['get', '/anything-else'],
  ] as const)('%s %s without a token is 401', async (method, url) => {
    expectDenied(await request(app)[method](url));
  });
});

describe('A7 startup configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rh-cfg-'));
  const pemPath = join(dir, 'pub.pem');
  writeFileSync(pemPath, testPublicPem);
  const ok = { JWT_PUBLIC_KEY_PATH: pemPath, JWT_ISSUER: TEST_ISSUER, JWT_AUDIENCE: TEST_AUDIENCE };

  it('loads a valid configuration', () => {
    expect(loadAuthConfig(ok).issuer).toBe(TEST_ISSUER);
  });

  it('fails fast when key, issuer or audience are missing or invalid', () => {
    expect(() => loadAuthConfig({ ...ok, JWT_PUBLIC_KEY_PATH: undefined })).toThrow();
    expect(() => loadAuthConfig({ ...ok, JWT_ISSUER: undefined })).toThrow();
    expect(() => loadAuthConfig({ ...ok, JWT_AUDIENCE: '' })).toThrow();
    expect(() => loadAuthConfig({ ...ok, JWT_PUBLIC_KEY_PATH: join(dir, 'missing.pem') })).toThrow();
    const junk = join(dir, 'junk.pem');
    writeFileSync(junk, 'not a pem');
    expect(() => loadAuthConfig({ ...ok, JWT_PUBLIC_KEY_PATH: junk })).toThrow();
    const priv = join(dir, 'priv.pem');
    writeFileSync(priv, testKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    expect(() => loadAuthConfig({ ...ok, JWT_PUBLIC_KEY_PATH: priv })).toThrow();
    const ed = generateKeyPairSync('ed25519');
    const edPath = join(dir, 'ed.pem');
    writeFileSync(edPath, ed.publicKey.export({ type: 'spki', format: 'pem' }));
    expect(() => loadAuthConfig({ ...ok, JWT_PUBLIC_KEY_PATH: edPath })).toThrow();
  });

  it('accepts a JWKS file with RS256 and ES256 keys and rejects private keys inside it', async () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const rsaJwk = { ...(await exportJWK(testKeys.publicKey)), kid: 'rsa-1' };
    const ecJwk = { ...(await exportJWK(ec.publicKey)), kid: 'ec-1' };
    const jwks = join(dir, 'jwks.json');
    writeFileSync(jwks, JSON.stringify({ keys: [rsaJwk, ecJwk] }));
    const env = { JWT_JWKS_PATH: jwks, JWT_ISSUER: TEST_ISSUER, JWT_AUDIENCE: TEST_AUDIENCE };
    const jwksApp = createApp({ auth: loadAuthConfig(env) });

    const viaRsa = await makeToken({ header: { kid: 'rsa-1' } });
    const viaEc = await makeToken({ alg: 'ES256', key: ec.privateKey, header: { kid: 'ec-1' } });
    const unknown = await makeToken({ header: { kid: 'rsa-2' } });
    const call = (t: string) => request(jwksApp).get(PROTECTED).set('Authorization', `Bearer ${t}`);
    expect((await call(viaRsa)).status).toBe(200);
    expect((await call(viaEc)).status).toBe(200);
    expect((await call(unknown)).status).toBe(401);

    const leaked = join(dir, 'leaked.json');
    writeFileSync(leaked, JSON.stringify({ keys: [{ ...(await exportJWK(testKeys.privateKey)), kid: 'x' }] }));
    expect(() => loadAuthConfig({ ...env, JWT_JWKS_PATH: leaked })).toThrow();
  });
});
