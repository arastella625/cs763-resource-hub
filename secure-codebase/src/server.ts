// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — process entry point: refuses to start without valid auth config, JWKS and a
//                 32-byte encryption key; encrypts legacy tokens; starts the HTTP server and the overdue job
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { createApp } from './app.js';
import { startOverdueJob } from './jobs/overdueJob.js';
import { config, loadAuthConfig } from './lib/config.js';
import { initFieldEncryption } from './lib/fieldCrypto.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { encryptLegacyTokens } from './services/legacyTokens.js';

// Fail fast: any of these throws and the process exits before listening.
let auth: ReturnType<typeof loadAuthConfig>;
try {
  auth = loadAuthConfig();
  initFieldEncryption();
} catch (err) {
  console.error(`Startup aborted: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

await prisma.$connect();
await prisma.$queryRaw`SELECT 1`;
console.log('Connected to PostgreSQL');

const encrypted = await encryptLegacyTokens();
if (encrypted > 0) logger.info('legacy_tokens_encrypted', { count: encrypted });

const stopOverdueJob = startOverdueJob();

const server = createApp({ auth }).listen(config.port, () => {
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
