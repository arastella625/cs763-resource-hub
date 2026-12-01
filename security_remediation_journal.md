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

* Conceptual AI contribution to this document: [set this after you write §1 and §2 — the explanation and the manual-verification log are your own writing]
* Summary of design-aid prompts: [one or two sentences, in your words]
* Appendix / chat path: ./.ai_logs/

---

## 1. Defensive Architecture & Crypto Verification (How the Fixes Work)

*In your own words, explain how the controls work — asymmetric JWT verification (RS256/ES256 allowlist, reject `none`/HS256; `exp`/`iss`/`aud`), row-level authorization, and application-layer AES-256-GCM encryption of the designated sensitive field — and how you confirmed no hardcoded keys or weak algorithms remain. Facts you may draw on (do not copy): own repo encrypts `Allocation.token`; the peer encrypts manuscript file bytes; both are verified by their test suites and the Semgrep/Trivy results recorded in `prompt-architecture.md` §4 and `cross_service_remediation_analysis.md`.*

> **[STUDENT EXPLANATION HERE — your voice]**

---

## 2. Manual Security Verification & Negative Testing Log

*Log the exploit re-tests you ran by hand (forged `alg:none` / HS256 JWTs, expired / wrong-audience tokens, cross-user access) and any SAST re-scans, to show the PA2 CWEs are closed. The automated suites already exercise these (own: 123 tests, incl. `auth.test.ts` and `authorization.test.ts`; peer: 112 tests) — note which cases you re-ran by hand versus relied on the suite for.*

> **[STUDENT REFLECTION HERE — your voice]**

| Date | Target Endpoint / CWE | Negative Test / Re-Scan Method | Verified Outcome |
| :---- | :---- | :---- | :---- |
| [fill] | [e.g., auth middleware / CWE-306] | [e.g., sent a forged `alg:none` token] | [e.g., 401 Unauthorized] |
| [fill] | [e.g., single-ticket read / CWE-862] | [e.g., User A's token reading User B's ticket] | [e.g., 404] |
| [fill] | [e.g., Semgrep / Trivy] | [e.g., re-scan at pa3-measured] | [e.g., 0 High/Critical] |
