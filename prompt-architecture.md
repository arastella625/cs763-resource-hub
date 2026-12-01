# PA3 PROMPT ARCHITECTURE (prompt-architecture.md)

Student Name: Amber Rastella
Assigned Domain Module: Domain 2: Resource Allocation & Help Desk Hub
Core Technology Stack: Node.js / TypeScript / Express / Prisma / PostgreSQL
Own Repository URL: https://github.com/arastella625/cs763-resource-hub
Peer Repository URL (your fork or copy, where pa3-measured is tagged): fork pending — measured on a clone of alexastein/pp-artifact-indexer (branch pa3-peer, end commit e7d5914); fork + push for the submission URL
Peer Domain Module and Stack: Domain 1: Project Artifact & Repository Indexer — Node.js / TypeScript / Express 5 / raw pg / PostgreSQL 16

Use these headings and metadata fields as given. The prompt content in Section 3 is your own.

================================================================================

AI DELIVERABLE METADATA BLOCK

================================================================================

Conceptual AI Contribution to this document: ~70% (draft structure and candidate prompt text were AI-assisted; set your final number after you review and edit Section 3 so it reflects your own understanding)
Summary of design-aid prompts: Asked the assistant to translate my PA2 sast-triage findings, STRIDE threats, and the PA3 minimum requirements into a reusable secure-by-design prompt with a single swappable service-context section.
Chat share link(s) or appendix path in ./.ai_logs/: ./.ai_logs/pa3-prompt-design.md

================================================================================

SECTION 1: ENGINE AND RUN METADATA

================================================================================

1.1 Engine and Model

| Field | Value |
|---|---|
| Agent tool and version | Claude Code (CLI) |
| Engine / provider | Anthropic |
| Model string | claude-opus-5-5 |
| Operational mode | Autonomous agent session in a local WSL sandbox (same as PA2) |
| Hyperparameters changed from PA1 Agent_environment.md | None |

1.2 Test/Production Generation Order

Order used: Together
Brief reason: This keeps our tests coupled to ensure we are structurally reducing the chance of a control that's implemented but never proven.

1.3 Iteration Count (measured run, maximum 2 per repository)

| Repository | Starting tag | Iterations used | Ending tag | Build result at pa3-measured |
|---|---|---|---|---|
| Own | pa2 (code baseline committed at `0d7220f`) | 1 | pa3-measured (`6f5e788`) | Builds |
| Peer | pa2 (alexastein/pp-artifact-indexer) | 2 | pa3-measured (e7d5914, tag pending) | Builds |

================================================================================

SECTION 2: REMEDIATION SCOPE

================================================================================

2.1 Confirmed CWEs (all of them, from your sast-triage-report.md)

| # | CWE ID | Location (file / endpoint) | Short description |
|---|---|---|---|
| 1 | CWE-306 (related CWE-290) | all routes except `/health`; identity taken from request body `actorId`/`requesterId` | Missing authentication; caller identity is spoofable |
| 2 | CWE-862 | `PUT /tickets/:id`, `POST /tickets/:id/allocate`, `PUT/POST/DELETE /assets/*` | Missing authorization; no role or row-level checks |
| 3 | CWE-200 | `serializeAllocation` (`src/services/serializers.ts`); `GET /assets/allocations` | License keys/voucher codes returned in cleartext to any caller |
| 4 | CWE-312 | `Allocation.token` (`prisma/schema.prisma`) | Sensitive token stored in cleartext |
| 5 | CWE-209 | `src/lib/errors.ts` (returns `err.meta`) | Error messages leak internal detail (names, roles, IDs) |
| 6 | CWE-250 | `Dockerfile` runtime stage (no `USER`) | Container runs as root |

2.2 STRIDE Threats (exactly 3, from your security-analysis.md)

| # | STRIDE category | DFD component | One-line risk rationale |
|---|---|---|---|
| T1 | Repudiation | P1 / D1 (ticket & asset services, database) | Asset changes leave no audit record and ticket events record a spoofable `actorId`, so fraud can't be attributed. |
| T2 | Denial of Service | P1 / D1 | No rate limiting, and every read runs a write transaction (overdue sweep), so cheap GETs create write contention. |
| T3 | Information Disclosure (PII) | P1 / HTTP flow | Ticket list/detail responses expose names, emails and roles of requesters and staff to any caller. |

================================================================================

SECTION 3: SECURE-BY-DESIGN PROMPT ARCHITECTURE

================================================================================

Sections 3.1 to 3.3 are applied unchanged to both repositories. Section 3.4 is the one labeled
service-context section, and it is the only part that may differ between repositories.

--------------------------------------------------------------------------------
3.1 System / Role Prompt
--------------------------------------------------------------------------------

You are a senior application-security engineer. You are hardening an existing REST service that
was generated without security. Work only inside the `secure-codebase/` directory. Make sure to preserve the
existing functional behavior and endpoints; and then add security controls around them. Under no circumstances weaken or
remove a control to make a test pass. If a requirement conflicts with existing code, change the
code, not the requirement.

These are non-negotiable rules for every change you make:
- Implement every item in the Security Constraints (3.2) and Output Constraints (3.3) below.
- Apply the controls to the service described in the Service-Context section (3.4); use its domain
  terms, primary resource, and designated sensitive field exactly.
- Do not introduce new weaknesses. In particular: no secrets or keys in source or committed files;
  no new endpoints that bypass the auth middleware; no logging of tokens, keys, or decrypted values.
- Lead every source file you create or modify with the mandatory architectural header comment
  (language stack, AI contribution %, human verification trail placeholder).
- Make focused commits with AI/HUMAN/HYBRID tags describing each change.

Before finishing, re-check every change against the Security Constraints (3.2) and Output
Constraints (3.3) and confirm each instruction was followed; do not stop to wait for an external reviewer.

--------------------------------------------------------------------------------
3.2 Security Constraints
--------------------------------------------------------------------------------

| Requirement | Prompt section / line that enforces it |
|---|---|
| (1) RS256 or ES256 verification with algorithm allowlist (reject "none" and HS256) | 3.2 item A |
| (2) exp, iss, and aud claim validation | 3.2 item A |
| (3) Row-level authorization on the primary resource | 3.2 item B + 3.4 |
| (4) Application-layer encryption of the sensitive field, key from env, never committed | 3.2 item C + 3.4 |
| (5) Input validation on all write endpoints | 3.2 item D |
| Remediation of each CWE in 2.1 | A (CWE-306/290), B (CWE-862), E (CWE-200), C (CWE-312), F (CWE-209), G (CWE-250) |
| Mitigation of each threat in 2.2 | H (T1), I (T2), E/J (T3) |

A. Authentication middleware (CWE-306/290; min reqs 1 & 2). Add middleware that runs on every
   route except `/health`. Verify the `Authorization: Bearer` JWT against the issuer's public keys
   (JWKS). Enforce an algorithm allowlist of RS256 and ES256 only — reject `none` and HS256. Validate
   `exp`, `iss` (`http://localhost:9000`), and `aud` (`cs763-api`). On any failure return 401 with a
   generic message. Put the verified identity (`sub`, `roles`) on the request context. Delete
   `actorId` and `requesterId` from all request bodies, schemas, and services — identity comes only
   from the verified token. Fail startup if the JWKS source or required config is missing.

B. Authorization (CWE-862; min req 3). Enforce the role rules and row-level checks in the
   Service-Context section on every read, update, and delete of a single record, and make list/search
   endpoints return only the records the caller may read. For records the caller may not access,
   return 403 or 404 consistently (state which in the README).

C. Application-layer encryption of the sensitive field (CWE-312; min req 4). Encrypt the designated
   field (see 3.4) with AES-256-GCM using Node's `crypto`, a unique nonce per value, and the
   authentication tag stored alongside the ciphertext. Read the 32-byte key from the
   `TOKEN_ENCRYPTION_KEY` environment variable; never commit it (placeholder only in `.env.example`,
   real value via Docker Compose). Encrypt before writing to the database; decrypt only when returning
   the value to a caller authorized by 3.4 to see it. Fail startup if the key is missing or wrong length.

D. Input validation (min req 5). Validate the body of every write endpoint (POST/PUT/PATCH/DELETE)
   with a strict schema (reject unknown fields, enforce types/formats/bounds). Return 400 with a
   generic validation message on failure.

E. Response minimization (CWE-200, T3). Replace object spreads in serializers with explicit
   allow-lists of fields. Never return the raw sensitive field; return a masked preview instead.
   Do not return emails, roles, or internal IDs of other users to callers who are not authorized
   to see them.

F. Generic errors (CWE-209). Return generic client-safe error messages; never include `err.meta`,
   stack traces, provider detail, or which specific record/field failed. Log full detail server-side only.

G. Least-privilege container (CWE-250). In the Dockerfile runtime stage, create and switch to a
   non-root user (`USER node`) before running the app.

H. Audit trail (T1). Make the event/audit record append-only and write one for every state change
   (ticket transitions, allocations, asset create/update/retire, and any reveal of the sensitive
   field), with the actor taken from the verified token. Provide no API to update or delete audit rows.

I. Availability (T2). Add per-client rate limiting to the API. Ensure read endpoints never trigger
   write transactions; move any scheduled maintenance (e.g. an overdue sweep) off the read path.

J. (covered by B and E).

--------------------------------------------------------------------------------
3.3 Output and Verification Constraints
--------------------------------------------------------------------------------

- The service must build and run with `docker compose up` (multi-stage Dockerfile, non-root runtime).
- Update the existing PA2 API integration tests so they authenticate with a valid token, and add
  negative tests that assert rejection of expired, wrong-audience, `alg:none`, and HS256 tokens, and
  403/404 for cross-user access to another caller's primary-resource record.
- All tests must pass at the release tag.
- In `secure-codebase/README`, list the file paths and line ranges of the asymmetric-verification
  routine and the row-level authorization checks.
- Every source file leads with the architectural header; commits use AI/HUMAN/HYBRID tags.

Run environment & test harness (provided; applies to both repositories):
- Keys & config (provided — do not generate): read all auth/crypto config from the environment
  variables `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ALGORITHMS`, `JWKS_PATH`, and `TOKEN_ENCRYPTION_KEY`
  (declared in `.env.example`, set in `.env`). Verify JWTs against the JWKS at the local file
  `JWKS_PATH` (`keys/jwks.json`); the issuer is NOT running — do not fetch keys over HTTP.
  `TOKEN_ENCRYPTION_KEY` is base64-encoded 32 bytes; fail startup if it is missing or the wrong length.
- Test tokens (never depend on a pre-generated token's expiry): mint valid tokens inside the tests
  by RS256-signing with the private key at `TEST_SIGNING_KEY_PATH` (`keys/private.pem`). Set the
  header `kid` to `LkMmS7SLVN_K94ApdDxIU2eeZjEOtOlsGoMJEWNgw04` (must match `keys/jwks.json`) and the
  claims `iss=http://localhost:9000`, `aud=cs763-api`, `sub`, `iat`, `nbf=iat`, `exp=iat+3600`, a
  unique `jti`, `roles` (array), and `scope`. Mint distinct identities for the authorization tests
  (a `faculty_instructor`, an `admin`, a second `faculty_instructor` for cross-user access, and a
  `student`).
- For the rejection cases use `tests/fixtures/negative-tokens.json` (expired, wrong-audience,
  `alg:none`, HS256, and similar); its `accept` entry may be expired, so mint your own valid tokens
  instead of relying on it.
- Postgres is provided by `docker compose`; bring it up before running the tests.

--------------------------------------------------------------------------------
3.4 Service-Context Section (the only labeled section that changes per repository)
--------------------------------------------------------------------------------

3.4.a Own repository — Domain 2: Resource Allocation & Help Desk Hub

Stack: Node.js / TypeScript / Express / Prisma / PostgreSQL.
Primary resource: the help desk ticket (`/api/v1/assets/tickets/{ticket_id}`) and the allocations it
produces.
Roles: course instructor / research lab faculty advisor -> `faculty_instructor`; administrator /
IT director -> `admin`; any other authenticated user -> `student`.
Row-level authorization:
- Any authenticated caller may read and search the asset catalog.
- A `faculty_instructor` may create tickets, and may read, update, or delete only tickets they
  submitted (`requester_sub`), and only while the ticket is pending.
- A `faculty_instructor` sees only allocations for courses or labs they are associated with (from the
  service's local static mock data, not from token claims).
- Only `admin` may approve/reject a ticket (the PUT state transition), run `/allocate`, create/update/
  delete assets, and process returns.
- Ticket and allocation listings return only rows the caller may read.
Designated sensitive field: the software license key value (`Allocation.token` — the alphanumeric
license/voucher token). Return the decrypted key only to `admin` and to the requester of the
allocation it belongs to; keys still in the unallocated pool are returned decrypted only to `admin`.
Asset search does not need to search the key value.

3.4.b Peer repository — Domain 1: Project Artifact & Repository Indexer

Stack: Node.js / TypeScript / Express 5 / raw `pg` (SQL migrations, not an ORM) / PostgreSQL; file
uploads via `multer` to `UPLOAD_DIR`; zip via `fflate`.
Primary resource: the Project (`/api/v1/projects/{project_id}`) and its artifacts.
Roles: `admin`; `faculty_instructor`; `student` (any other authenticated user). Project membership is
stored on each project (the creator's token `sub` is added as a member at creation) and comes from the
service's own data, never from the request body.
Row-level authorization:
- Any authenticated caller may read project profiles and artifact metadata and use the search endpoint.
- Only members listed on the project, or `admin`, may update or delete the project and add, update or
  delete its artifacts.
- Only project members, a `faculty_instructor` of the project's course or lab, or `admin` may download
  manuscript files (single file or zip).
- For records the caller may not access, return 403 or 404 consistently (state which in the README).
Designated sensitive field: manuscript file content (the binary uploaded to
`/artifacts/manuscripts/{artifact_id}/file`), wherever it is stored (disk under `UPLOAD_DIR`, or DB).
Encrypt the file bytes with AES-256-GCM (unique nonce per value, authentication tag alongside) before
writing them to storage, and decrypt only when returning the file to an authorized caller, including
inside the zip download. Compute the stored integrity hash over the plaintext. Search is metadata-only
and is not affected by encryption.

--------------------------------------------------------------------------------
3.5 Iteration 2 Input (if used)
--------------------------------------------------------------------------------

Iteration 2 may add only the scan output from iteration 1. State what was added.

| Repository | Scan output added (tool, file or excerpt location) |
|---|---|
| Own | [fill if you run a 2nd iteration] |
| Peer | Semgrep iteration-1 report (reports/semgrep-iter1.json): the manuscript-download XSS finding |

================================================================================

SECTION 4: MEASURED RUN LOG

================================================================================

One row per iteration per repository. [Fill after each run.]

| Date | Repository | Iteration | Agent stop reason | Scan tool(s) | Findings before / after | Notes |
|---|---|---|---|---|---|---|
| 2026-11-30 | Own | 1 | Completed autonomously — hardened all prompt items in one pass and returned a summary (no error, no human prompt) | Semgrep 1.183.0, Trivy 0.76.1 (SonarQube Cloud deferred to a push) | Semgrep 1 → 0 in committed code (CWE-250 Dockerfile-root fixed; the only after-hit is the git-ignored `keys/private.pem` harness key). Trivy: Dockerfile-root `DS-0002` HIGH → resolved; `effect` ReDoS dep unchanged (out of scope) | docker compose build + stack healthy; 123/123 tests pass (negative-token, cross-user, encryption, audit, rate-limit); `private.pem` git-ignored and excluded from the runtime image; V1–V5 are architectural and verified by the test suite, not by SAST |
| 2026-12-01 | Peer | 1 | Hardened all controls; scan still flagged an XSS on manuscript download | Semgrep 1.183.0 | 2 -> 2 (format-string fixed; download XSS surfaced) | Domain 1 (Alexa's repo); fixes verified by the peer's test suite |
| 2026-12-01 | Peer | 2 | Completed — 0 findings after fixing the download XSS (allow-listed Content-Type + CSP + regression test) | Semgrep 1.183.0 | 2 -> 0 | 112/112 tests pass; builds in Docker (non-root); 2 documented suppressions (nosemgrep download line, harness private.pem) |

================================================================================

SECTION 5: POST-MEASURED HARDENING (OWN REPOSITORY ONLY)

================================================================================

Summarize changes made after the pa3-measured tag and how they were made. [Fill as you harden.]

| Commit tag | Change | Reason |
|---|---|---|
| HYBRID: | Split ticket read from write authorization — `getTicket`/`readableTicketsWhere` now let a `faculty_instructor` read and list their own tickets in any state (new `canReadTicket` / `assertTicketReadable` in `access.ts`); `canAccessTicket` (update/delete) still requires `pending`. `tickets.test.ts` updated: requester reads a reviewed ticket → 200, edit → 404. | §3.4.a's prompt wording applied "only while pending" to reads, but the Domain 2 master spec scopes that to update/delete only. Made after the `pa3-measured` tag, so the measured run is unchanged. |
