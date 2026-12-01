// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — one-way migration that encrypts allocation tokens still stored in cleartext
//                 (rows created before PA3); run by the seed and at server startup, never on a request path
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { encryptToken, maskToken } from '../lib/fieldCrypto.js';
import { prisma } from '../lib/prisma.js';

/** Returns the number of rows encrypted. Idempotent: already-encrypted rows are skipped. */
export async function encryptLegacyTokens(): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const legacy = await tx.allocation.findMany({
      where: { NOT: { token: { startsWith: 'enc:v1:' } } },
      select: { id: true, token: true },
    });
    for (const row of legacy) {
      await tx.allocation.update({
        where: { id: row.id },
        data: { token: encryptToken(row.token, row.id), tokenPreview: maskToken(row.token) },
      });
    }
    return legacy.length;
  }, { timeout: 60_000 });
}
