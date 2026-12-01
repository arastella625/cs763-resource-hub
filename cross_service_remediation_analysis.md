# PA3 CROSS-SERVICE REMEDIATION ANALYSIS (cross_service_remediation_analysis.md)

Student Name: Amber Rastella
Assigned Domain Module: Domain 2: Resource Allocation & Help Desk Hub
Core Technology Stack: Node.js / TypeScript / Express / Prisma / PostgreSQL

Keep it concise. One results table per repository, then the analysis and limitations note.

================================================================================

AI DELIVERABLE METADATA BLOCK

================================================================================

Conceptual AI Contribution to this document: ~40% (Sections 1-2 factual tables were AI-assembled from
the verified measured run; the peer table, the comparative analysis, and the limitations note are the
student's own writing. Set your final number after you write Sections 4-5.)
Summary of design-aid prompts: Asked the assistant to assemble the own-repository remediation results
from the measured run (Semgrep/Trivy scans + the 123-test suite) into the Section 1-2 tables.
Chat share link(s) or appendix path in ./.ai_logs/: ./.ai_logs/pa3-measured-session.jsonl

================================================================================

SECTION 1: REPOSITORIES

================================================================================

| Field | Own repository | Peer repository |
| :---- | :---- | :---- |
| Repository URL (peer: your fork or copy) | https://github.com/arastella625/cs763-resource-hub | https://github.com/arastella625/pp-artifact-indexer (fork of alexastein/pp-artifact-indexer; branch pa3-peer, tag pa3-measured) |
| Peer name (owner of original repo) | n/a | Alexa Stein (alexastein/pp-artifact-indexer) |
| Domain module | Domain 2: Resource Allocation & Help Desk Hub | Domain 1: Project Artifact & Repository Indexer |
| Stack | Node.js / TypeScript / Express / Prisma / PostgreSQL | Node.js / TypeScript / Express 5 / raw `pg` (SQL migrations) / PostgreSQL 16 |
| Starting tag | pa2 (code baseline committed at 0d7220f) | pa2 (https://github.com/alexastein/pp-artifact-indexer/releases/tag/pa2) |
| pa3-measured tag | 6f5e788 | pa3-measured @ e7d5914 |
| Iterations used (max 2) | 1 | 2 |
| Builds in Docker at pa3-measured | Yes | Yes |
| Scan tool(s) used | Semgrep 1.183.0, Trivy 0.76.1 (SonarQube deferred to a push) | Semgrep |

================================================================================

SECTION 2: RESULTS TABLE, OWN REPOSITORY

================================================================================

Every confirmed CWE from sast-triage-report.md and the 3 STRIDE threats. "Verified by" names the
evidence; SAST (Semgrep/Trivy) only detects CWE-250 mechanically, so the auth/authz/crypto items are
verified by the negative-token / cross-user / security-control test suite and the encrypted-at-rest check.

| CWE or threat | Resolved in | New issues introduced | Fix tag | Verified by |
| :---- | :---- | :---- | :---- | :---- |
| CWE-306 / CWE-290: missing authentication, spoofable identity | Iteration 1 | None | pa3-measured | auth.test.ts (43): expired / wrong-aud / alg:none / HS256 -> 401 |
| CWE-862: missing authorization (no role / row-level checks) | Iteration 1 | None | pa3-measured | authorization.test.ts (12): cross-user -> 403/404 |
| CWE-200: license keys returned in cleartext to any caller | Iteration 1 | None | pa3-measured | security-controls.test.ts: masked preview, reveal only to admin/requester |
| CWE-312: Allocation.token stored in cleartext | Iteration 1 | None | pa3-measured | AES-256-GCM at rest; seed + startup re-encrypt; DB rejects cleartext |
| CWE-209: error messages leak internal detail | Iteration 1 | None | pa3-measured | generic fixed error bodies asserted across suites |
| CWE-250: container runs as root | Iteration 1 | None | pa3-measured | Semgrep (missing-user) + Trivy (DS-0002) HIGH -> 0; runtime image USER node |
| T1 Repudiation: asset/ticket changes leave no audit record | Iteration 1 | None | pa3-measured | append-only AuditEvent table + token-reveal audit rows |
| T2 Denial of Service: no rate limit; reads trigger writes | Iteration 1 | None | pa3-measured | per-IP/per-user rate limits; overdue sweep moved off the read path |
| T3 Information Disclosure (PII): names/emails/roles exposed | Iteration 1 | None | pa3-measured | serializer allow-lists; "responses never expose emails/ids/role" test |

Build at pa3-measured: builds and runs under docker compose (image builds, migrations + seed apply,
app healthy on :3000); 123/123 tests pass. See prompt-architecture.md Section 4 for the measured-run log.

================================================================================

SECTION 3: RESULTS TABLE, PEER REPOSITORY

================================================================================

List the CWEs triaged from your own Semgrep run on the peer's PA2 tag (Semgrep is sufficient) and the
threats targeted through the service-context section. Do not use the peer's security-analysis.md.

| CWE or threat | Resolved in | New issues introduced | Fix tag |
| :---- | :---- | :---- | :---- |
| CWE-117 / CWE-134: log format-string, `src/storage.ts:55` (Semgrep baseline) | Iteration 1 | None | pa3-measured |
| CWE-79: stored XSS on manuscript download (`direct-response-write`; Semgrep iteration 1) | Iteration 2 | None (surfaced by iteration-1 code, fixed in iteration 2) | pa3-measured |
| Missing authentication (no JWT on routes) — targeted via the unchanged §3.1-§3.2 | Iteration 1 | None | pa3-measured |
| Missing row-level authorization on Project / artifacts — targeted via §3.4.b | Iteration 1 | None | pa3-measured |
| Cleartext manuscript files at rest (CWE-312) — targeted via §3.2.C + §3.4.b | Iteration 1 | None | pa3-measured |

Semgrep (same CI rulesets, in Docker): baseline 2 -> iteration 2 = 0. The first two rows are the
Semgrep-detected findings; the authentication / authorization / encryption rows are architectural
(targeted through the unchanged §3.1-§3.3 and the Domain 1 §3.4.b, not SAST-detected) and verified by
the peer's 112-test suite. Builds under docker compose and runs as non-root. Two documented Semgrep
suppressions: a reviewed `nosemgrep` on the fixed download line, and the harness `keys/private.pem` in
`.semgrepignore` (a git- and docker-ignored test key). pa3-measured end commit: e7d5914 (tagged pa3-measured; pushed to https://github.com/arastella625/pp-artifact-indexer).

================================================================================

SECTION 4: COMPARATIVE ANALYSIS

================================================================================

4.1 Effectiveness: Own vs. Peer

My repo only needed one iteration and Alexa's needed two because she had an attack surface that did not exist in mine. My repo's sensitive data is a database field, so encrypt-on-write was an easy win. Alexa's service serves user-uploaded files, and that risk only showed up once the first iteration had run, so it took a second pass to fix.

4.2 Agent Behavior

I am always happy to see the AI pick up a branch it can keep going on. It caught the XSS that does not exist in my service and went out of its way to fix it without stopping to prompt me. That is what we want, but I also know how complex it is to follow through on that kind of in-depth train of thought.

4.3 Prompt Architecture Lessons

The main thing I would change is in Section 3.2 of the prompt architecture. It said to encrypt before writing to the database, which forced the agent to infer what I meant, because Alexa's service does not store the sensitive data that way. A better, more general way to phrase that would help it transfer across services.

================================================================================

SECTION 5: LIMITATIONS NOTE ON PEER TRIAGE QUALITY

================================================================================

I only have medium confidence in the peer result. It was Semgrep only (my own repo got SonarQube and Trivy too), on Alexa's code that I did not read line by line. Semgrep catches code-pattern bugs, but it cannot see whether the auth and authorization are actually in place, which is the part that matters most, so a clean scan does not prove those are right. Nothing suspicious came up, but that is why I keep it at medium and not higher.
