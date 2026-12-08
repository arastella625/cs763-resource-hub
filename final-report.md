# PA4 — Final Report: DAST Penetration Testing, Validation & Synthesis

**AI Usage Log.** Conceptual AI contribution to this document: ~50% — the assistant deployed both
application variations, ran the DAST and manual-exploit tooling, and drafted the factual sections
(§1–§4). The findings analysis (§5) and the conclusion (§6) are the student's own ideas and words: §5
from the student's written answers, §6 from the student's unscripted spoken verdict in the demo video
(transcribed by the assistant). At the student's request, the assistant edited §5–§6 for grammar and
paragraph structure only, without adding ideas. Design-aid
prompt summary: "deploy the naive and secure builds, run OWASP ZAP plus manual JWT and injection
attacks against both, and summarize the empirical contrast." Raw telemetry and appendices:
`dast-scan-results/`, `exploit-validation-log.md`, and `./.ai_logs/`.

## 1. Objective

Validate at runtime whether the vulnerabilities in the AI-generated **naive** service (Phase 2,
`functional-codebase/`) are actually exploitable, and whether the **Secure-by-Design** hardening
(Phase 3, `secure-codebase/`, tag `pa3`) blocks them. Both implement the same Domain 2 service
(Resource Allocation & Help Desk Hub) built on the uniform master specification, so the only variable
is the security hardening.

## 2. Methodology

Both variations were deployed to isolated local runtimes with Docker Compose — the naive build on
`http://localhost:3000` and the secure build on `http://localhost:3100`, each with its own seeded
PostgreSQL. Dynamic testing used the following methods against each live target:

- **DAST:** OWASP ZAP baseline scan.
- **Manual penetration testing:** the course mock token issuer was used to craft valid and
  manipulated JWTs (`alg:none`, HS256 key-confusion, expired, not-yet-valid, missing `exp`, tampered
  payload, bad signature, unknown `kid`, `jku` injection, PS256, wrong issuer/audience, malformed),
  plus probes for unauthenticated access, license-key exposure in transit, and the key's storage at
  rest (raw database read).
- **Authorization and payload-injection testing:** row-level access was tested by reading and listing
  tickets as different verified callers (faculty owner, other faculty, admin, student); injection was
  tested with SQL payloads in free-text, UUID-typed, and path parameters, and with a forged
  unauthenticated ticket carrying a spoofed `requesterId` and a stored `<script>` payload.

## 3. DAST Results (OWASP ZAP)

| | Naive (:3000) | Secure (:3100) |
| :-- | :-- | :-- |
| Spider / crawl | 2 endpoints found; all responses 4xx (a JSON API with no linked pages to crawl) | 2 endpoints found; **401 on every path** (auth enforced) |
| `X-Powered-By` disclosure | Yes (`Express`) | Removed |
| Passive checks passed¹ | 66 | 67 (incl. "Authentication Request Identified") |
| Alerts | 2 types: `X-Powered-By` leak (Low), Storable and Cacheable Content (Informational) | 1 type: Non-Storable Content (Informational) |

¹ From the ZAP console summary of each run (`FAIL-NEW: 0` on both); the saved reports list alerts only.

Raw reports: `dast-scan-results/naive-zap.{html,json}`, `dast-scan-results/secure-zap.{html,json}`.
Because the scan was unauthenticated and passive, ZAP did not flag the missing authentication, the
exposed license keys, or the forgeable tickets on the naive build; those were found by the manual tests
in §4.

## 4. Manual Penetration Testing Results

Full step-by-step PoCs with evidence are in `exploit-validation-log.md`. Summary:

| Attack | Naive | Secure |
| :-- | :-- | :-- |
| Unauthenticated `GET /tickets` | **200** (returns tickets + requester PII) | **401** |
| Unauthenticated `GET /allocations` | **200**, license key in cleartext (`HW-DL74-QW8N-5ZRT`) | **401** |
| 14 forged / invalid JWTs | n/a — no auth to defeat | **all 401** |
| 3 legitimate JWTs | n/a | **all 200** |
| License key at rest (raw DB) | **plaintext** | **AES-256-GCM ciphertext** + masked `tokenPreview` |
| Server header | `X-Powered-By: Express` | removed |
| Row-level authorization (read another owner's ticket) | **200** (any ticket to anyone) | **404** hidden / **403** by role; list scoped to owner |
| Identity spoofing (forged ticket, spoofed `requesterId`) | **201** — forged in instructor's name, no auth | **401** no token / **400** (`requesterId` not accepted) |
| SQL injection (query, UUID, path params) | not exploitable (Prisma parameterizes; 0 rows, no error) | not exploitable (parameterized + 400 edge validation) |
| Stored XSS (`<script>` in ticket title) | stored verbatim (no sanitization) | stored verbatim (no sanitization; JSON API) |

Raw manual-test captures: `dast-scan-results/manual-exploit-matrix-capture.txt` and
`dast-scan-results/manual-authz-injection-capture.txt`.

## 5. Findings and Analysis

**The most serious exploit.** I think the most serious thing I could exploit on the naive build is the
license keys being returned in cleartext to anyone. Especially now that my job involves taking care of
these types of items, I know exactly the path to take to simply take advantage of this. For example, with a
leaked access key you can connect to a cloud account like Azure, or at least get SDK access. On
top of that, none of the ticket requests needed a token either, so I would also have everyone's names and
emails, which would just make things easier. It matters so much to this service because this domain would
be the gateway for further exploits if it were actually deployed to production.

**What the naive build's failures have in common.** To me, the naive build's failures all have one thing
in common: "get the job done as close as possible the first time, given the prompt." It usually answers
the problem, but not in the way you would want a subject-matter expert to cover it. It's like having the
answers to a puzzle without knowing where the edges are. I think AI-generated code starts out like that
because it is mostly an iterative process in the first place. It will never have 100% of the context,
because we never have 100% of the context when we do things either; we infer new information that AI
cannot. Why else would it store keys in plaintext? The prompt simply was not clear enough in the first
place.

**What the secure build blocked.** I liked seeing 404s instead of 403s when one instructor tried to read
another instructor's ticket, and the student's 403 shows that the role checks are working too, which are
important as well.

**Automated scanning versus manual testing.** It's always surprising to see gaps like a missing login,
exposed keys, and forgeable tickets. They seem so obvious to us, but when you go back, there's always
evidence that not enough spoke to having them. As I said in the demo, the real depth has to come from
the manual tests. You need the manual testing, and a reviewer who can take that information and pull more
out of it.

## 6. Conclusion and Reflection

Overall, I believe the Secure-by-Design approach definitely held up. As I've come to see in my experience
with AI, work like this needs passes. That's what I often call them in my workflows: there is a
foundational approach where we create initial standards, and then we do further testing to make sure
everything is actually secure. So, at the end of the day, yes, it held up.

One limit is that we only get to do so many phases in this project. With more time, there would be plenty
to sit and actually secure an entire application: front end, back end, all of it.
