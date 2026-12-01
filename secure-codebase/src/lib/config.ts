// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — environment configuration; validates the JWT/JWKS and rate-limit settings and
//                 fails fast when anything required is missing or unsafe
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { JSONWebKeySet } from 'jose';

type Env = Record<string, string | undefined>;

function required(name: string, env: Env = process.env): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: required('DATABASE_URL'),
};

// ---------------------------------------------------------------------------
// Authentication (JWT bearer tokens verified against a local JWKS file)
// ---------------------------------------------------------------------------

/** The only signature algorithms this service will ever accept (asymmetric only). */
export const SUPPORTED_JWT_ALGORITHMS = ['RS256', 'ES256'] as const;
export type JwtAlgorithm = (typeof SUPPORTED_JWT_ALGORITHMS)[number];

export type AuthConfig = {
  issuer: string;
  audience: string;
  algorithms: JwtAlgorithm[];
  jwksPath: string;
  jwks: JSONWebKeySet;
};

const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k', 'oth'];

function parseAlgorithms(raw: string): JwtAlgorithm[] {
  const algs = [...new Set(raw.split(',').map((a) => a.trim()).filter(Boolean))];
  if (algs.length === 0) throw new Error('JWT_ALGORITHMS must list at least one algorithm');
  for (const alg of algs) {
    if (!(SUPPORTED_JWT_ALGORITHMS as readonly string[]).includes(alg)) {
      // Refuse to start rather than silently accept "none", HS256 or anything else.
      throw new Error(`JWT_ALGORITHMS may contain only ${SUPPORTED_JWT_ALGORITHMS.join(', ')}; got "${alg}"`);
    }
  }
  return algs as JwtAlgorithm[];
}

/** Reads and sanity-checks the issuer's public key set. Never fetched over the network. */
function loadJwks(path: string, algorithms: JwtAlgorithm[]): JSONWebKeySet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`JWKS_PATH ${path} is missing or is not valid JSON`);
  }
  const keys = (parsed as { keys?: unknown })?.keys;
  if (!Array.isArray(keys) || keys.length === 0) throw new Error(`JWKS at ${path} contains no keys`);

  for (const key of keys as Record<string, unknown>[]) {
    if (typeof key !== 'object' || key === null) throw new Error(`JWKS at ${path} contains an invalid key`);
    if (key.kty !== 'RSA' && key.kty !== 'EC') throw new Error(`JWKS at ${path} may contain only RSA or EC public keys`);
    if (PRIVATE_JWK_MEMBERS.some((m) => m in key)) throw new Error(`JWKS at ${path} must not contain private key material`);
    if (typeof key.kid !== 'string' || key.kid.length === 0) throw new Error(`Every key in ${path} needs a kid`);
    if (key.use !== undefined && key.use !== 'sig') throw new Error(`JWKS key ${key.kid} is not a signing key`);
    if (key.alg !== undefined && !(algorithms as string[]).includes(key.alg as string)) {
      throw new Error(`JWKS key ${key.kid} uses an algorithm outside JWT_ALGORITHMS`);
    }
  }
  return parsed as JSONWebKeySet;
}

/** Loads all authentication settings. Throws (so startup fails) when any is missing or unsafe. */
export function loadAuthConfig(env: Env = process.env): AuthConfig {
  const issuer = required('JWT_ISSUER', env);
  const audience = required('JWT_AUDIENCE', env);
  const algorithms = parseAlgorithms(required('JWT_ALGORITHMS', env));
  const jwksPath = resolve(required('JWKS_PATH', env));
  return { issuer, audience, algorithms, jwksPath, jwks: loadJwks(jwksPath, algorithms) };
}

// ---------------------------------------------------------------------------
// Rate limiting (T2)
// ---------------------------------------------------------------------------

export type RateLimitConfig = {
  windowMs: number;
  /** Requests per window per authenticated subject. */
  perClientMax: number;
  /** Requests per window per source IP, applied before authentication. */
  perIpMax: number;
};

function positiveInt(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadRateLimitConfig(env: Env = process.env): RateLimitConfig {
  return {
    windowMs: positiveInt(env, 'RATE_LIMIT_WINDOW_MS', 60_000),
    perClientMax: positiveInt(env, 'RATE_LIMIT_PER_CLIENT', 300),
    perIpMax: positiveInt(env, 'RATE_LIMIT_PER_IP', 1_000),
  };
}
