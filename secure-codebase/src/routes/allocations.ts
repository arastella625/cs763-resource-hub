// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — route for reading allocations (/api/v1/assets/allocations), scoped to the
//                 verified caller
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { Router } from 'express';
import { authOf } from '../middleware/authenticate.js';
import { listAllocations } from '../services/allocationService.js';
import { allocationQuerySchema } from '../validation/schemas.js';

export const allocationsRouter = Router();

allocationsRouter.get('/', async (req, res) => {
  res.json(await listAllocations(authOf(req), allocationQuerySchema.parse(req.query)));
});
