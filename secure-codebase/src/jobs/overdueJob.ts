// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-opus-5-5)
// Prompt Summary: PA3 hardening — scheduled job that flags overdue physical check-outs; the only caller of the
//                 sweep, which no longer runs on any read endpoint (T2)
// AI Contribution: ~100% (generated; PA2 baseline + PA3 security changes)
// Human Modifications: none yet
// Human Verification Trail: [placeholder: reviewer / date / what was checked]
// Confidence: pending

import { logger } from '../lib/logger.js';
import { sweepOverdue } from '../services/assetService.js';

/** Runs the overdue sweep now and every `intervalMs`; runs never overlap. */
export function startOverdueJob(intervalMs = 60_000) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await sweepOverdue();
    } catch (err) {
      logger.error('overdue_sweep_failed', { message: err instanceof Error ? err.message : String(err) });
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
