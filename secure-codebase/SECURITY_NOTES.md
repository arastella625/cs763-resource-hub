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

| ID | CWE / threat | Fix summary | Files | Test(s) | Status |
|----|--------------|-------------|-------|---------|--------|
| V1 | CWE-306 / CWE-290 | Deny-by-default JWT middleware before every router; local verification with `jose`, pinned RS256/ES256, issuer/audience/exp/nbf checks, keys only from `JWT_PUBLIC_KEY_PATH` / `JWT_JWKS_PATH`; principal `{sub, roles}` from the token; `actorId` / `requesterId` removed from every schema (strict, so `400`); `actors.ts` deleted | `src/auth/*`, `src/app.ts`, `src/validation/schemas.ts`, `src/routes/*` | `tests/security/jwt.test.ts` (all T1 cases, 41 tests), `authorization.test.ts` ("identity ... token only") | Resolved |
| V2 | CWE-862 | `src/auth/policy.ts` is the only role model; `requireAdmin` on asset writes, returns, allocate; `canReview` for approve/reject; ticket read/update/delete scoped by `requesterSub` inside the SQL `WHERE`; allocation scope by ticket requester or course/lab association; `404` for unreadable, `403` for missing role | `src/auth/policy.ts`, `src/repositories/*`, `src/services/ticketService.ts`, `assetService.ts`, `allocationService.ts` | `tests/security/authorization.test.ts` (22 tests) | Resolved |
| V3 | CWE-200 | `serializeAllocation` builds an explicit DTO; `token` decrypted only for admin and the allocation's requester, `null` otherwise; Person objects no longer joined | `src/services/serializers.ts`, `src/repositories/ticketRepository.ts` | `authorization.test.ts` (key visibility), `encryption.test.ts` ("no key value", "never returns ciphertext") | Resolved |
| V4 | CWE-312 | AES-256-GCM, `v1:<nonce>:<ct+tag>`, AAD `Allocation\|token\|<id>`, `FIELD_ENCRYPTION_KEY` (32 bytes) checked at startup; encrypt before store in the allocation engine and the seed; plaintext rows converted by `encryptLegacyTokens` at server start and in the compose migrate job | `src/lib/crypto.ts`, `src/lib/legacyTokens.ts`, `prisma/seed.ts`, `prisma/encrypt-legacy.ts`, `src/services/allocationService.ts` | `tests/security/encryption.test.ts` (raw column check, moved ciphertext, flipped byte, key loading, legacy rows) | Resolved |
| V5 | CWE-209 / CWE-204 | Generic `Unauthorized` / `Forbidden` / `Not found`; unknown and not-yours share one body; no Prisma `meta`, no path echo, no person or role text; validation details are `{path, message}` only | `src/lib/errors.ts`, `src/services/*` | `tests/security/errors.test.ts`, `authorization.test.ts` (identical 404 bodies) | Resolved |
| V6 | CWE-250 | `USER node`, `HEALTHCHECK`, npm/corepack/yarn removed from the runtime stage, compose `read_only`, `cap_drop: ALL`, `no-new-privileges`, database port no longer published | `Dockerfile`, `docker-compose.yml`, `docker-compose.dev.yml` | `tests/security/platform.test.ts` (Dockerfile checks); `docker compose exec app id -u` returned `1000` | Resolved |
| T1 | Repudiation | Append-only `AuditLog` (trigger rejects UPDATE/DELETE) written in the same transaction as every create/update/delete and allocate/return; `403`/`404` denials audited with the caller sub; ticket events and asset audit rows use the token sub; server-generated `X-Request-Id` stored on each row | `prisma/migrations/20261201000000_secure_identity_audit`, `src/lib/audit.ts`, `src/lib/errors.ts`, services | `tests/security/audit.test.ts` (6 tests) | Resolved |
| T2 | Denial of service | `express-rate-limit`: per token sub after authentication, per IP (401s only) before it; reads call a cheap read-only probe and start a write only when something is overdue, with `FOR UPDATE SKIP LOCKED`, `lock_timeout = 2s` and one sweep in flight; statement timeout on the pool; 64 kB body, `offset <= 100000`, `limit <= 200` | `src/lib/rateLimit.ts`, `src/services/assetService.ts`, `src/repositories/assetRepository.ts`, `src/lib/prisma.ts`, `src/lib/config.ts` | `tests/security/platform.test.ts` (rate limit, no write when nothing is overdue, skip locked rows, statement timeout), `validation.test.ts` | Resolved |
| T3 | Information disclosure | Ticket list/detail return `requesterSub`, `reviewedBySub`, `actorSub` (opaque ids) and never `Person` names, e-mails or roles; the catalog course/lab filter is scoped to the caller | `src/repositories/ticketRepository.ts`, `src/services/serializers.ts`, `src/repositories/assetRepository.ts` | `authorization.test.ts` ("T3 no person data", catalog filter) | Resolved |

### Triage report items left alone (S1)

| Report item | Disposition |
|---|---|
| S3 Trivy DS-0026 "No HEALTHCHECK" (false positive: Compose defines one) | Not a finding to fix. The Dockerfile now also declares a `HEALTHCHECK` because rule H3 asks for it, which is harmless. |
| S4 CVE-2023-45853 (zlib, unreachable), S5 / S6 base-image CVEs (informational) | Not in the in-scope list. S6 (npm bundled in the base image) is reduced as a side effect of removing npm from the runtime stage; S4 and S5 need a patched base image and are not addressed here. |
| S7 / S8 (no dependency findings; SonarQube not triaged) | No action. |

### Other invariants and where they are checked

| Invariant | Where | Test |
|---|---|---|
| A1-A7 authentication | `src/auth`, `src/app.ts` | `jwt.test.ts` |
| Z1-Z6 authorization | `src/auth/policy.ts`, repositories | `authorization.test.ts` |
| C1-C5 encryption | `src/lib/crypto.ts`, serializers | `encryption.test.ts` |
| V1, V2, V4 validation | `src/validation/schemas.ts`, `src/app.ts` | `validation.test.ts` |
| H1 headers, CORS, error handler | `src/app.ts`, `src/lib/errors.ts` | `platform.test.ts` |
| H3 container | `Dockerfile`, compose | `platform.test.ts`, Docker run |
| H6 errors as `Error` objects | `HttpError extends Error`; `unhandledRejection` handler in `src/server.ts` | `platform.test.ts` (async rejection reaches the handler) |

## 3. Assumptions

1. **Token `sub` is the person id.** The local mock directory (`Person`, `Course.instructorId`, `ResearchLab.facultyAdvisorId`, loaded from `mock-data/*.json`) is the only source of course/lab relationships (Z5); it is never read from token claims. A faculty token whose `sub` is not in that directory can still be issued but cannot create tickets or see any course or lab data.
2. **Role mapping.** `admin` covers the spec's administrator and IT director (the PA2 split between `it_director` and `admin` is gone, as the role model requires). Unknown role strings in a token are ignored; a token whose `roles` is not an array of strings is refused.
3. **Admins cannot edit or delete other people's tickets.** The access rules only give edit/delete to the faculty requester (while pending), so admin gets `403` there while keeping read, approve, reject, allocate and close.
4. **Students** may read the catalog only; their ticket and allocation listings are empty and a ticket lookup is `404`.
5. **Faculty create `403`** when the course or lab is unknown or not theirs (one answer for both, so ids cannot be probed). Creating a ticket needs the `faculty_instructor` role even for an admin.
6. **Key visibility.** Allocation rows can be visible to a faculty member associated with the course/lab who is not the requester; they get the row with `token: null`. The asset pool has no stored key values in this data model, so nothing is hidden or encrypted there.
7. **Decryption failure refuses the whole request** (`500`, generic body, logged without values) instead of returning a partial list: a tampered or moved ciphertext is treated as an integrity incident.
8. **Allocation tokens are no longer unique in the database.** Ciphertext is unique anyway (random nonce); a blind index (`FIELD_HMAC_KEY`) was not added because no endpoint searches by key value. Keys are 20-25 random characters of a 32 symbol alphabet, so collisions are negligible.
9. **No version field exists on tickets** (the PA2 model has only `updatedAt`), so optimistic concurrency (H5) does not apply. Concurrent transitions are already guarded by status-conditional updates (`409`).
10. **No file uploads or downloads exist**, so V3 and the ENC1 binary format are not implemented.
11. **Rate limits** default to 300 requests per 60 s per caller (per sub after authentication, per IP for requests that fail authentication). Tests raise the limit through `RATE_LIMIT_MAX`.
12. **Docker database port** is no longer published by `docker-compose.yml`; `docker-compose.dev.yml` publishes it on loopback for host-side tests (needs the `-f` flags shown in the README).
13. **CORS** is deny-by-default by not installing any CORS middleware: browsers get no `Access-Control-Allow-*` header and preflight requests fail.
14. **Old plaintext data.** Existing PA2 databases are migrated in two steps: the SQL migration changes the schema and copies ids to subs; the application encrypts the old keys (server start or `npm run db:encrypt-legacy`). Between the two steps rows are still plaintext, so run the app (or the migrate job) before exposing the database to anything else.
15. Local Node is 22; the project targets Node 24 (`engines`) and CI/Docker use 24.22.2. Tests and the build passed locally on 22.

## 4. Known limitations

- **Audit writes for denials are best effort** and use the shared pool; an attacker limited only by the rate limit can add audit rows. Retention and rotation of `AuditLog` are not implemented, and `TRUNCATE` is not blocked by the row trigger.
- **No token revocation or `jti` tracking**: a stolen token is valid until `exp`. Keep lifetimes short; the verifier allows 60 s of clock skew.
- **Key rotation** is manual: there is one `FIELD_ENCRYPTION_KEY`; the `v1:` prefix leaves room for a `v2` with key ids but no re-keying tool exists. JWKS rotation works by listing several keys (a token with an unknown `kid` is refused).
- **The IP rate limiter trusts the socket address** (`trust proxy` is not set). Behind a reverse proxy all callers share one IP bucket for failed logins; configure the proxy and `trust proxy` before deploying that way.
- **Asset metrics** (`activeAllocations`, `overdueAllocations`, availability) are aggregate counts visible to every authenticated caller because the catalog is public to them; they reveal no group or key.
- **Seed data and `mock-data/principals.json`** use fixed example ids and are for local use only.
- **Base-image CVEs** (triage S4, S5) are not addressed; rebuild on a patched base image.
- The Docker build and run were verified locally with Docker Desktop on the host; the CI workflow now points at `secure-codebase/` but has not been run from this session (nothing was pushed).

## Iteration 2 triage

| Finding | Disposition | Action |
|---|---|---|
| `javascript.node-crypto.security.gcm-no-tag-length` at `src/lib/crypto.ts` (`createDecipheriv`) | True positive, introduced by the iteration 1 field encryption code | Pass `{ authTagLength: 16 }` to `createDecipheriv` and `createCipheriv` so a shortened tag is rejected. Verification: the scanner rule no longer fires. `decryptField` already sliced exactly 16 tag bytes, so the original code was not exploitable and no behavioural test can fail without the change; `tests/security/encryption.test.ts` ("shortened to 12 bytes") is kept as regression coverage. No suppression added. |
