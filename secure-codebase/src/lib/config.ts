// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — central configuration: database, port, rate limit (JWT and key settings are loaded and validated at startup in src/auth and src/lib/crypto)
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

const intFromEnv = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
};

export const config = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: required('DATABASE_URL'),
  // Per-caller budget: keyed by token sub when present, otherwise by client IP.
  rateLimit: {
    windowMs: intFromEnv('RATE_LIMIT_WINDOW_MS', 60_000),
    limit: intFromEnv('RATE_LIMIT_MAX', 300),
  },
  // Upper bound for any single statement (rule V4); also set on every pooled connection.
  statementTimeoutMs: intFromEnv('STATEMENT_TIMEOUT_MS', 10_000),
};
