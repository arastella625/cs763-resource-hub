<!--
Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
Tool: Claude Code (claude-sonnet-5-5)
Prompt Summary: PA3 remediation — plan, remediation ledger, assumptions and known limitations for the secure codebase
AI Contribution: ~100% (generated)
Human Modifications: none yet
Verification: pending human review
Confidence: pending
-->

# Security notes: Resource Allocation & Help Desk Hub (PA3)

`secure-codebase/` is a copy of `functional-codebase/` with the confirmed findings of
`sast-triage-report.md` fixed, the three STRIDE threats of `security-analysis.md` mitigated,
and a local JWT authentication plus row-level authorization layer added.

## 1. Remediation plan (written before the code, test-first)

| ID | CWE / threat | Planned fix | Proving test |
|----|--------------|-------------|--------------|
| V1 | CWE-306 / CWE-290 no authentication, `actorId` trusted | Deny-by-default JWT middleware mounted before every router (only `/api/v1/health` is open); local verification with a pinned asymmetric allowlist; principal `{sub, roles}` from the token only; `actorId` / `requesterId` removed from every body | `tests/security/jwt.test.ts` (T1), `tests/security/authorization.test.ts` (identity from token only) |
| V2 | CWE-862 missing authorization | One policy module (`src/auth/policy.ts`); admin-only asset writes, returns, allocate, approve/reject; faculty own-ticket predicate inside the SQL `WHERE`; unreadable record is 404, missing role is 403 | `tests/security/authorization.test.ts` (T2) |
| V3 | CWE-200 keys returned in full | Allocation DTO built from an explicit column list; key value decrypted only for admin and the allocation's requester, otherwise `token: null`; person objects removed | `tests/security/encryption.test.ts`, `authorization.test.ts` |
| V4 | CWE-312 keys stored in plaintext | AES-256-GCM field encryption (`v1:` format, AAD = table/column/record id), key from `FIELD_ENCRYPTION_KEY`; legacy plaintext rows re-encrypted at startup and in the migrate job | `tests/security/encryption.test.ts` (T3) |
| V5 | CWE-209 / CWE-204 verbose errors | Generic messages for 401/403/404; no names, roles or ids in messages; no Prisma `meta` in responses; one 404 for "missing" and "not yours" | `tests/security/errors.test.ts` |
| V6 | CWE-250 container runs as root | `USER node` in the runtime stage, `HEALTHCHECK`, npm removed from the runtime stage | `tests/security/platform.test.ts` (Dockerfile check) + Docker run `id -u` |
| T1 | Repudiation | Append-only `AuditLog` table (DB trigger blocks UPDATE/DELETE) written in the same transaction as each create/update/delete, plus every 403/404 denial; ticket events keep the token `sub` | `tests/security/audit.test.ts` |
| T2 | Denial of service | Rate limiting keyed by token `sub` (IP before authentication); reads no longer start a write transaction (read-only probe first, `SKIP LOCKED` + `lock_timeout` when a sweep is needed, single in flight); statement timeout; body and pagination caps | `tests/security/platform.test.ts` |
| T3 | Information disclosure | Ticket list/detail return `requesterSub` etc. only; no `Person` names, e-mails or roles; Person data is no longer joined into any response | `tests/security/authorization.test.ts`, `errors.test.ts` |

Other invariants handled on the way (not separate findings): input validation (strict schemas,
UUID ids, length checks before regex, capped pagination), helmet and no `X-Powered-By`,
deny-by-default CORS, unhandled-rejection handling, secrets only from the environment.

## 2. Remediation ledger

(Filled in at the end of the run; see section 5.)

## 3. Assumptions

(Filled in at the end of the run.)

## 4. Known limitations

(Filled in at the end of the run.)
