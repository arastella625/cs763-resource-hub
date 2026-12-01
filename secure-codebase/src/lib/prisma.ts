// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — Prisma client with a per-statement timeout on every pooled connection
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { config } from './config.js';

// statement_timeout bounds any single query (rule V4) so one expensive request cannot hold the pool.
const adapter = new PrismaPg({ connectionString: config.databaseUrl, statement_timeout: config.statementTimeoutMs });

export const prisma = new PrismaClient({ adapter });
