// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — one-off script (compose migrate job, npm run db:encrypt-legacy) that encrypts plaintext Allocation.token rows
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending
//
// Needs FIELD_ENCRYPTION_KEY. Idempotent: rows that are already v1 ciphertext are left alone.

import { fieldKey } from '../src/lib/crypto.js';
import { encryptLegacyTokens } from '../src/lib/legacyTokens.js';
import { prisma } from '../src/lib/prisma.js';

try {
  fieldKey();
  const rows = await encryptLegacyTokens();
  console.log(`Legacy key encryption complete: ${rows} row(s) converted`);
} finally {
  await prisma.$disconnect();
}
