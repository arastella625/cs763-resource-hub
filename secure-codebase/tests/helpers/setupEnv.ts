// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — per-file test environment: runtime public key file, issuer, audience and a random field-encryption key
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_AUDIENCE, TEST_ISSUER, testPublicPem } from './auth.js';

// Keys are generated at runtime, never committed (rule C3 / O4).
const dir = mkdtempSync(join(tmpdir(), 'rh-test-'));
const publicKeyPath = join(dir, 'jwt_public.pem');
writeFileSync(publicKeyPath, testPublicPem);

process.env.JWT_PUBLIC_KEY_PATH = publicKeyPath;
delete process.env.JWT_JWKS_PATH;
process.env.JWT_ISSUER = TEST_ISSUER;
process.env.JWT_AUDIENCE = TEST_AUDIENCE;
process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('base64');
process.env.RATE_LIMIT_MAX = '100000';
process.env.LOG_LEVEL = 'silent';
