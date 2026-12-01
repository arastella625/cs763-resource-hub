// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — process entry point: validates configuration, connects to PostgreSQL, encrypts legacy keys, starts the HTTP server and the overdue job
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { createApp } from './app.js';
import { startOverdueJob } from './jobs/overdueJob.js';
import { config } from './lib/config.js';
import { fieldKey } from './lib/crypto.js';
import { encryptLegacyTokens } from './lib/legacyTokens.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';

// Fail fast: a missing or malformed encryption key, JWT key, issuer or audience stops the process here.
fieldKey();
const app = createApp();

await prisma.$connect();
await prisma.$queryRaw`SELECT 1`;
console.log('Connected to PostgreSQL');

// Nothing sensitive may stay in plaintext: convert rows written before field encryption existed.
const converted = await encryptLegacyTokens();
if (converted > 0) logger.info('legacy_tokens_encrypted', { rows: converted });

const stopOverdueJob = startOverdueJob();

const server = app.listen(config.port, () => {
  console.log(`Resource Hub listening on port ${config.port} (${config.nodeEnv})`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down`);
  stopOverdueJob();
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// Rejections that escape a handler are logged and stop the process rather than leaving it half-working.
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled_rejection', { message: reason instanceof Error ? reason.message : String(reason) });
  process.exit(1);
});
