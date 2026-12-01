// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — one-off, idempotent re-encryption of plaintext Allocation.token rows left over from the functional baseline
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { allocationTokenAad, encryptField } from './crypto.js';
import { prisma } from './prisma.js';

/** Encrypts every token that is not yet a v1 ciphertext. Returns how many rows were converted. */
export async function encryptLegacyTokens(db: Pick<typeof prisma, 'allocation'> = prisma): Promise<number> {
  const legacy = await db.allocation.findMany({
    where: { NOT: { token: { startsWith: 'v1:' } } },
    select: { id: true, token: true },
  });
  for (const row of legacy) {
    // Guarded by the old value so a concurrent run cannot double-encrypt.
    await db.allocation.updateMany({
      where: { id: row.id, token: row.token },
      data: { token: encryptField(row.token, allocationTokenAad(row.id)) },
    });
  }
  return legacy.length;
}
