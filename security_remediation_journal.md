# PHASE 3 SECURITY REMEDIATION & AI TELEMETRY LOG

* **Student Name:** Amber Rastella
* **Track A (Own Service):** Domain 2 — Resource Allocation & Help Desk Hub (Node.js / TypeScript / Express / Prisma / PostgreSQL)
* **Track B (Swapped Service):** Domain 1 — Project Artifact & Repository Indexer, Alexa Stein (Node.js / TypeScript / Express 5 / raw pg / PostgreSQL)
* **AI Tools / Models Used:** Claude Code (claude-opus-5-5), autonomous agent, local WSL sandbox (same engine as PA2)
* **Telemetry Log Files / Links:**
  * Track A: `./.ai_logs/pa3-measured-session.jsonl` (measured run), `./.ai_logs/pa3-prompt-design.md` (prompt design)
  * Track B: `.ai_logs/agent_task_log.md` in the peer fork — https://github.com/arastella625/pp-artifact-indexer

---

**AI DELIVERABLE METADATA BLOCK**

* Conceptual AI contribution to this document: ~30% (the telemetry table, section structure, and light wording cleanup were AI-assisted; the §1 explanation and §2 verification log are my own, developed through a question-and-answer process)
* Summary of design-aid prompts: The assistant asked me pointed questions about how each control works and what I verified, I answered in my own words, and it supplied the measured-run facts and compiled the test-log table
* Appendix / chat path: ./.ai_logs/

---

## 1. Defensive Architecture & Crypto Verification (How the Fixes Work)

*In your own words, explain how the controls work — asymmetric JWT verification (RS256/ES256 allowlist, reject `none`/HS256; `exp`/`iss`/`aud`), row-level authorization, and application-layer AES-256-GCM encryption of the designated sensitive field — and how you confirmed no hardcoded keys or weak algorithms remain. Facts you may draw on (do not copy): own repo encrypts `Allocation.token`; the peer encrypts manuscript file bytes; both are verified by their test suites and the Semgrep/Trivy results recorded in `prompt-architecture.md` §4 and `cross_service_remediation_analysis.md`.*

The issuer signs each token with a private key, which also comes with a public key. When the service verifies a token, it verifies with the public key, so a forged or corrupted token fails that check. Only specific algorithms are accepted, like RS256 and ES256, and it always rejects `none` and HS256. The token is also checked for expiration, so an expired token cannot be reused, and for the right issuer and audience. At the end, a 401 is returned when anything is wrong.

The encryption covers the sensitive value before it enters the database, so it sits encrypted and only someone with the right permissions can call it to read it. I confirmed this by reading the raw database value and only seeing the ciphertext, not the actual key.

I know there are no hardcoded keys because the verification key sits in the public JWKS file, the encryption key comes from an environment variable that is not in the code, and my private test key is kept out of the Docker image. Semgrep also reported no findings.

---

## 2. Manual Security Verification & Negative Testing Log

*Log the exploit re-tests you ran by hand (forged `alg:none` / HS256 JWTs, expired / wrong-audience tokens, cross-user access) and any SAST re-scans, to show the PA2 CWEs are closed. The automated suites already exercise these (own: 123 tests, incl. `auth.test.ts` and `authorization.test.ts`; peer: 112 tests) — note which cases you re-ran by hand versus relied on the suite for.*

I did not re-run the exploit tests by hand; I relied on the automated suites to cover the forged, expired, wrong-audience and cross-user cases. The one thing that truly surprised me was that my own repo passed and ran fine on the first iteration and did not need any changes afterward.

| Date | Target Endpoint / CWE | Negative Test / Re-Scan Method | Verified Outcome |
| :---- | :---- | :---- | :---- |
| 2026-11-30 | Auth middleware / CWE-306 (own) | No bearer token (`auth.test.ts`) | 401 Unauthorized |
| 2026-11-30 | Auth middleware / CWE-347 (own) | Forged `alg:none` token | 401 Unauthorized |
| 2026-11-30 | Auth middleware (own) | HS256 token (algorithm not allow-listed) | 401 Unauthorized |
| 2026-11-30 | Auth middleware (own) | Expired / wrong-audience tokens | 401 Unauthorized |
| 2026-11-30 | Ticket read/update/delete / CWE-862 (own) | User A's token on User B's ticket (`authorization.test.ts`) | 404 (same as missing) |
| 2026-11-30 | Admin-only transitions (own) | `faculty_instructor` tries approve / allocate | 403 Forbidden |
| 2026-11-30 | `Allocation.token` / CWE-312 (own) | Read the raw DB value | Ciphertext (AES-256-GCM) |
| 2026-11-30 | License-key response / CWE-200 (own) | Unauthorized caller reads an allocation | Masked preview only |
| 2026-12-01 | Manuscript download / CWE-79 (peer) | Request a `.html` manuscript (`manuscript-files.test.ts`) | octet-stream + CSP, not text/html |
| 2026-12-01 | Cross-user download / CWE-862 (peer) | Non-member downloads a manuscript | 403 / 404 |
| both runs | Semgrep re-scan | Full CI ruleset at `pa3-measured` | Own 0; peer 0 (after iteration 2) |
