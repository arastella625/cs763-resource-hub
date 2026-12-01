# PA3 Prompt-Architecture Design Log (appendix)

Transparency appendix referenced by `prompt-architecture.md` (AI Deliverable Metadata Block). It
records how Section 3 (the secure-by-design prompt architecture) was designed with AI assistance. The
measured run itself is logged separately in `./pa3-measured-session.jsonl`; this file is about the
*design* of the prompt, not its execution.

## Scope

Covers the design of `prompt-architecture.md` Section 3: the system/role prompt (3.1), the security
constraints (3.2), the output/verification constraints (3.3), and the per-repository service-context
(3.4). It does not cover the measured-run agent session.

## Design-aid interaction (summary)

- **Human (student) direction.** Translate the confirmed PA2 findings — the CWEs in
  `sast-triage-report.md` (CWE-306/290, CWE-862, CWE-200, CWE-312, CWE-209, CWE-250) and the three
  STRIDE threats in `security-analysis.md` (Repudiation, Denial of Service, Information Disclosure /
  PII) — plus the PA3 minimum requirements (RS256/ES256 with an algorithm allowlist; `exp`/`iss`/`aud`
  validation; row-level authorization on the primary resource; application-layer encryption of the
  designated sensitive field; input validation on write endpoints) into one reusable prompt whose only
  per-repository part is the service-context section.
- **Assistant contribution.** Drafted candidate text for 3.1–3.3 and the own-repository service-context
  (3.4.a); mapped each CWE and STRIDE threat to a named control (A–J) in the 3.2 requirements table;
  drafted the run-environment / test-harness note in 3.3.
- **Review.** The student reviewed every section and edited it before use (see corrections below).

## Key design decisions

| Decision | Choice | Decided by |
|---|---|---|
| Test / production generation order | Together (each control coupled to its test) | student |
| Keys & token harness | Local JWKS file + mint fresh tokens in tests (no live issuer) | student |
| Controls A–I covering the CWEs + STRIDE threats, with the 3.2 mapping table | adopted | assistant draft, student review |
| Service-context split — 3.4.a own (Domain 2; sensitive field = license key `Allocation.token`), 3.4.b peer (Domain 1; sensitive field = manuscript file content) | adopted | assistant draft from the domain definitions, student review |

## Human corrections to the assistant's draft

- **3.1 double negative** — changed "under no circumstances do not weaken … a control" to "under no
  circumstances weaken …", so the instruction forbids (not commands) weakening a control to pass a test.
- **3.1 closing line** — reworded "work must be reviewed before final changes are made" to a self-check,
  so the autonomous measured-run agent would not stop to wait for a human reviewer.
- **Post-measured (Section 5)** — relaxed the faculty ticket-read rule after noticing 3.4.a was stricter
  than the Domain 2 spec: reads are allowed in any state; update/delete stay pending-only.

## AI contribution

Conceptual AI contribution to the prompt-architecture document: roughly 70% of the draft text was
AI-assisted. The student set the design direction, made the decisions listed above, reviewed every
section, and made the corrections noted. The final percentage is set by the student in the document's
metadata block.
