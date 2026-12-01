// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — Vitest config: env loading (database, JWT/JWKS, encryption key, test signing key),
//                 migration global setup, sequential DB tests
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests talk to the real PostgreSQL in DATABASE_URL and need the auth/crypto settings
// (JWT_*, JWKS_PATH, TOKEN_ENCRYPTION_KEY, TEST_SIGNING_KEY_PATH). Locally they come from .env;
// variables already set in the environment (CI) take precedence over the file.
if (existsSync('.env')) process.loadEnvFile('.env');
process.env.LOG_LEVEL ??= 'silent';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/helpers/globalSetup.ts'],
    // Test files share one database; run them one after another.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**'],
      reporter: ['text', 'lcov'],
    },
  },
});
