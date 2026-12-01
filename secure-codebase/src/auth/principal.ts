// Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
// Tool: Claude Code (claude-sonnet-5-5)
// Prompt Summary: PA3 — typed principal {sub, roles} and the Express request augmentation
// AI Contribution: ~100% (generated)
// Human Modifications: none yet
// Verification: pending human review
// Confidence: pending

export const ROLES = ['admin', 'faculty_instructor', 'student'] as const;
export type Role = (typeof ROLES)[number];

/** The verified caller. It is built only from a verified token, never from body, query or headers. */
export type Principal = { readonly sub: string; readonly roles: readonly Role[] };

declare global {
  // Global augmentation is the documented way to add a typed field to Express's Request.
  namespace Express {
    interface Request {
      principal?: Principal;
    }
  }
}
