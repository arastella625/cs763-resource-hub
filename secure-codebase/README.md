# Resource Allocation & Help Desk Hub: secure build (PA3)

This backend service (Domain 2) distributes lab hardware, software license keys and cloud credit vouchers to courses and research labs. It also runs a help desk ticket pipeline and an allocation engine that operates separately from ticket review.

**Stack:** Node 24, TypeScript, Express 5, Prisma 7 (with `@prisma/adapter-pg`), PostgreSQL 17, Zod, jose (JWT), helmet, express-rate-limit, Vitest and Supertest, Docker.

> **Secure rewrite of the PA2 baseline.** `secure-codebase/` is `functional-codebase/` plus: local JWT authentication on every route except the health check, row-level authorization, AES-256-GCM encryption of issued keys, an append-only audit log, rate limiting, strict validation and a non-root container. What changed and why is in [SECURITY_NOTES.md](SECURITY_NOTES.md). Every source and test file keeps its provenance header (Stack / Tool / Prompt Summary / AI Contribution / …); JSON files cannot hold comments.

---

## Running locally

### 1. Keys and tokens (mock issuer, no identity provider)

The service never calls an identity provider. It verifies tokens against a public key file it reads at startup. `mock_issuer.py` stands in for the issuer during development:

```bash
cd secure-codebase
python3 -m venv .venv && . .venv/bin/activate
pip install "PyJWT[crypto]"

python mock_issuer.py keygen                       # writes keys/jwt_private.pem and keys/jwt_public.pem (git-ignored)
python mock_issuer.py issue --sub 11111111-0000-4000-8000-000000000008 --roles admin          # prints a token
python mock_issuer.py issue --sub 11111111-0000-4000-8000-000000000001 --roles faculty_instructor
python mock_issuer.py issue --sub 99999999-0000-4000-8000-000000000001 --roles student
```

`keygen --alg ES256` creates an EC P-256 key instead of RSA. `--ttl` sets the lifetime in seconds (default 3600). `sub` must be a person id from `mock-data/people.json` (see `mock-data/principals.json` for ready-made callers): a faculty member's `sub` is matched against `Course.instructorId` / `ResearchLab.facultyAdvisorId`, which the seed loads from `mock-data/courses.json` and `mock-data/labs.json`. The private key stays on your machine; only the public key is mounted into the container.

### 2. Environment

`cp .env.example .env`, then set:

| Variable | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (compose overrides the host with `db`) |
| `JWT_PUBLIC_KEY_PATH` **or** `JWT_JWKS_PATH` | one of them | PEM public key, or a JWKS file with RS256 / ES256 public keys. If a token has a `kid` it must match a configured key |
| `JWT_ISSUER` | yes | Required `iss` value |
| `JWT_AUDIENCE` | yes | Required `aud` value (string or array containing it) |
| `FIELD_ENCRYPTION_KEY` | yes | Base64 of exactly 32 random bytes: `openssl rand -base64 32` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | for compose | Database credentials (no defaults in compose) |
| `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`, `STATEMENT_TIMEOUT_MS` | no | Defaults 300 requests / 60 s per caller, 10 s per statement |

The process refuses to start if the key file, issuer, audience or encryption key is missing or invalid. `.env` is git-ignored and `.env.example` holds placeholders only (its `FIELD_ENCRYPTION_KEY` placeholder is deliberately not a valid key).

### 3a. With Docker (app, database and mock data)

```bash
cd secure-codebase
python mock_issuer.py keygen                                    # once
cp .env.example .env
sed -i.bak "s|^FIELD_ENCRYPTION_KEY=.*|FIELD_ENCRYPTION_KEY=$(openssl rand -base64 32)|" .env
sed -i.bak "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" .env
docker compose up --build

curl localhost:3000/api/v1/health                               # {"status":"ok"}  (no token needed)
TOKEN=$(python mock_issuer.py issue --sub 11111111-0000-4000-8000-000000000008 --roles admin)
curl -H "Authorization: Bearer $TOKEN" "localhost:3000/api/v1/assets?limit=2"
```

| Service | What it does |
|---|---|
| `db` | PostgreSQL 17, **no published port** |
| `migrate` | One-shot job: `prisma migrate deploy && prisma db seed && tsx prisma/encrypt-legacy.ts`, then exits |
| `app` | The API on port `3000`: non-root (`USER node`), read-only filesystem, all capabilities dropped, no npm in the image, `HEALTHCHECK` |

The seed inserts only records whose id is not in the database yet (and stores issued keys encrypted). `encrypt-legacy.ts` converts any plaintext key left from the PA2 database, so nothing sensitive stays in plaintext. To start over: `docker compose down -v && docker compose up --build`.

### 3b. Without Docker for the app

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db   # publishes the DB on 127.0.0.1:5432 for development only
npm ci
npx prisma migrate deploy
npm run db:seed
npm run db:encrypt-legacy        # only needed for databases created by PA2
npm run dev                      # tsx watch on :3000
```

### Calling the API

```bash
B=http://localhost:3000/api/v1
H="Authorization: Bearer $TOKEN"
curl -H "$H" $B/assets
curl -H "$H" -X POST $B/assets/tickets -H 'content-type: application/json' -d '{ ... }'
```

Without a valid token every route except `GET /api/v1/health` answers `401` with `WWW-Authenticate: Bearer error="invalid_token"`.

### Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Run with reload (tsx) |
| `npm run build` | Generate the Prisma client and compile to `dist/` |
| `npm start` | Run the compiled app |
| `npm test` | Vitest + Supertest integration and security tests (real database) |
| `npm run test:coverage` | Tests with V8 coverage (`coverage/lcov.info`) |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` |
| `npm run db:migrate` / `db:deploy` | Create or apply migrations |
| `npm run db:seed` | Load `mock-data/*.json` (idempotent) |
| `npm run db:encrypt-legacy` | Encrypt plaintext `Allocation.token` rows (idempotent) |

## Test

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d db   # tests need a running PostgreSQL
npm test
```

* Tests run against the real database in `DATABASE_URL`. A Vitest global setup runs `prisma migrate deploy` first.
* `tests/helpers/setupEnv.ts` generates an RSA key pair, a random `FIELD_ENCRYPTION_KEY`, issuer and audience at runtime for every test file. No key or token is committed.
* Each test file creates its own people, course, lab and assets and deletes them afterwards; files run one after another (`fileParallelism: false`). The audit table is append-only, so test audit rows stay behind (they carry no secrets).
* Suites:
  * `tests/assets.test.ts`, `tests/tickets.test.ts`, `tests/allocation-flow.test.ts`, `tests/health.test.ts`: the PA2 functional tests, now sending bearer tokens
  * `tests/security/jwt.test.ts`: token verification, algorithm allowlist, claim checks, deny by default, startup configuration
  * `tests/security/authorization.test.ts`: row-level access, roles, identity from the token only, key visibility, no person data in responses
  * `tests/security/encryption.test.ts`: AES-256-GCM format, AAD binding, tamper refusal, key loading, legacy re-encryption
  * `tests/security/validation.test.ts`: allowlist validation of every write endpoint and query, ReDoS inputs, body limit
  * `tests/security/audit.test.ts`, `platform.test.ts`, `errors.test.ts`: audit log, headers / CORS / rate limit / sweep contention / Dockerfile, generic errors

---

## JWT / Authorization Reference

Line ranges refer to the committed code in this directory.

| # | What | File and lines |
|---|---|---|
| 1 | Token verification and algorithm allowlist (`RS256`, `ES256` pinned; `none`, `HS*`, `PS*` refused; `jku`/`x5u`/`x5c`/`jwk` headers refused; keys only from configuration) | `src/auth/config.ts:13-15` (allowlist), `src/auth/config.ts:33-79` (key loading from PEM or JWKS, `kid`, startup validation), `src/auth/jwt.ts:13-18` (limits and forbidden headers), `src/auth/jwt.ts:29-68` (verifier) |
| 2 | Claim validation (`exp` required, `nbf`, `iss`, `aud` string or array, 60 s skew, `sub`, `roles`) | `src/auth/jwt.ts:47-66` |
| 3 | Auth middleware and its mount point (before every router, health check stays open, JSON parsing after authentication) | `src/auth/middleware.ts:21-40` (middleware, uniform 401), `src/app.ts:38-45` (mount order), `src/app.ts:48-50` (routers), `src/auth/principal.ts:1-20` (typed principal) |
| 4 | Row-level authorization: central policy | `src/auth/policy.ts:22-72` (roles, `ticketReadScope`, `allocationReadScope`, associations, key visibility) |
| 4 | Row-level authorization: queries (the predicate is part of the SQL) | `src/repositories/ticketRepository.ts:46-47` and `:84-86`; `src/repositories/allocationRepository.ts:27-28`; `src/repositories/assetRepository.ts:29-50` (catalog course/lab filter); `src/services/ticketService.ts:88-131` (create: association query, `requesterSub` from the token), `:158-176` (update checks), `:206` and `:228` (guarded updates), `:274-288` (delete); `src/services/allocationService.ts:34-35` (allocate, admin) and `:159-188` (list, group filter scope); `src/services/assetService.ts:106-107`, `:137-138`, `:201-202`, `:226-227` (admin-only writes and returns) |
| 5 | Encryption and decryption, key loading | `src/lib/crypto.ts:17-32` (`FIELD_ENCRYPTION_KEY` loading), `src/lib/crypto.ts:35-58` (AES-256-GCM encrypt / decrypt, AAD), `src/services/allocationService.ts:78-89` (encrypt before store), `src/services/serializers.ts:89-127` (decrypt only for admin / requester), `src/lib/legacyTokens.ts:13-26` (re-encrypt legacy rows), `src/server.ts:18` (fail fast), `prisma/seed.ts:196` (seed) |
| 6 | Validation schemas | `src/validation/schemas.ts:22-62` (building blocks, pagination caps), `:67-195` (every body, path and query schema); `src/app.ts:44` (64 kB body limit) |

### Access rules

| Caller | May |
|---|---|
| any authenticated caller | read and search the asset catalog (`GET /assets`, `GET /assets/{id}`) |
| `faculty_instructor` | create tickets for the course they teach or the lab they advise (mock directory); read, edit and delete (while `pending`) only tickets they submitted; close their own reviewed ticket; see allocations of their courses and labs |
| `admin` (administrator and IT director) | everything faculty can read; approve or reject tickets; run `/allocate`; create, update and delete assets; process returns; see all keys |
| `student` | catalog only; sees no tickets or allocations |

A record the caller may not read is `404`, identical to an unknown id. An authenticated caller without the role for an admin-only operation (asset writes, return, allocate, approve/reject) gets `403`. A readable ticket the caller may not modify (for example an admin editing someone else's pending ticket, or a requester approving their own) is `403`.

Key values (`Allocation.token`: license keys, voucher codes, hardware tokens) are decrypted only for `admin` and the requester of the allocation's ticket; everyone else sees `"token": null`. The asset pool itself holds no key values in this data model.

---

## API

Base path: `/api/v1`. Requests and responses are JSON. Errors have the form `{"error": {"message", "details?"}}` and never contain names, roles, ids or stack traces:

| Status | Meaning |
|---|---|
| `400` | Validation error (field-level details), malformed JSON or unknown field |
| `401` | Missing or invalid token (`WWW-Authenticate: Bearer error="invalid_token"`) |
| `403` | Authenticated but not allowed (missing role or not the owner) |
| `404` | Not found, or not readable by the caller |
| `409` | Lifecycle or inventory conflict |
| `413` / `429` | Body over 64 kB / rate limit exceeded |

List endpoints return `{data, total, limit, offset, ...}` and accept `limit` (1–200, default 50) and `offset` (0–100000). Unknown query parameters are rejected. Comma-separated filters can also be repeated (`?status=a&status=b`).

The examples use the seeded mock-data ids. The id prefix tells you the record type: `1111…` people, `2222…` courses, `3333…` labs, `4444…` assets, `5555…` tickets.

### Assets

**`POST /assets`** (admin) adds an inventory asset. `category` is one of `hardware`, `laptop`, `iot_node` (physical), `software_license` or `cloud_voucher`. Physical assets may set `checkoutPeriodDays` (default 14). Vouchers require `creditTotal`.

```bash
curl -H "$H" -X POST $B/assets -H 'content-type: application/json' -d '{
  "name": "Arduino Uno R4 Kit", "category": "iot_node", "department": "Electrical & Computer Engineering",
  "totalStock": 25, "checkoutPeriodDays": 30 }'
```

**`GET /assets`** (any caller) searches the catalog. Retired assets are never listed. Filters: `category`, `kind`, `status`, `department` (substring), `available`, `q` (name and description; key values are never searched), `courseId` / `labId` (assets the group holds; limited to groups the caller may see).

**`GET /assets/{asset_id}`** (any caller), **`PUT /assets/{asset_id}`** and **`DELETE /assets/{asset_id}`** (admin) read, update and retire one asset. `PUT` can change `name`, `description`, `department`, `totalStock`, `checkoutPeriodDays` and `creditTotal`; shrinking below what is allocated is `409`; `category` cannot change. `DELETE` soft-deletes and returns `409` while units are checked out or an open ticket requests the asset.

**`POST /assets/{asset_id}/return`** (admin) processes the return of a checked-out physical device: `{allocationId, note?}`. The actor is the token `sub`.

### Allocations

**`GET /assets/allocations`** lists allocations the caller may read (admin: all; faculty: those of their own tickets, courses and labs). Filters: `courseId` / `labId` (a group the caller is not associated with is `404`), `status` (`active` default, `all`, or a list), `category`, `assetId`, `ticketId`. Each allocation carries `token` (decrypted for admin and the requester, otherwise `null`) and, for physical items, `tracking`. `metrics` covers the readable, filtered set.

### Tickets

**`POST /assets/tickets`** (faculty) submits a request for `courseId` or `labId` (exactly one; the caller must be its instructor / advisor). The owner is the token `sub`, stored as `requesterSub`. Body fields such as `requesterId` or `actorId` are rejected with `400`.

```bash
curl -H "$H" -X POST $B/assets/tickets -H 'content-type: application/json' -d '{
  "title": "Jetsons and AWS credit for the edge ML project", "priority": "high",
  "labId": "33333333-0000-4000-8000-000000000001",
  "items": [
    { "assetId": "44444444-0000-4000-8000-000000000005", "quantity": 2, "loanDays": 21 },
    { "assetId": "44444444-0000-4000-8000-000000000011", "quantity": 1, "creditAmount": 750 } ] }'
```

**`GET /assets/tickets`** lists the caller's readable tickets (default statuses `pending`, `approved`, `allocated`). Filters: `status`, `priority`, `courseId`, `labId`, `requesterSub` (a filter only; it cannot widen the caller's scope), `courseCode` + `section`, `project`, `category`, `assetId`.

**`GET /assets/tickets/{ticket_id}`** returns the ticket with items, `events` (each with `actorSub`), `allocations` and `metrics`. No names, e-mails or roles are included.

**`PUT /assets/tickets/{ticket_id}`** edits a pending ticket (its requester only) and/or performs a transition:

| From | To | Who |
|---|---|---|
| `pending` | `approved` | admin |
| `pending` / `approved` | `rejected` (needs `rejectionReason`) | admin |
| `allocated` / `rejected` | `closed` | admin or the requester (`allocated` only after all devices are returned) |
| any | `allocated` | refused (`409`); use `/allocate` |

**`DELETE /assets/tickets/{ticket_id}`** deletes a `pending` ticket (requester only; `204`).

**`POST /assets/tickets/{ticket_id}/allocate`** (admin) is the allocation engine: one transaction claims the approved ticket, deducts each pool, issues and **encrypts** a key per line. The body may only contain an optional `note`.

### Full flow

1. Faculty `POST /assets/tickets` → `pending`.
2. Admin `PUT /assets/tickets/{id}` `{status: "approved"}` → `approved`, stock unchanged.
3. Admin `POST /assets/tickets/{id}/allocate` → `allocated`, stock deducted, keys issued (stored encrypted).
4. Admin `POST /assets/{asset_id}/return` for each physical line.
5. Admin or the requester `PUT /assets/tickets/{id}` `{status: "closed"}`.

---

## Data model

```
Person (mock directory; id == token sub)  -- only used for course/lab associations
Course (code, section, term, department) ── instructorId → Person.id
ResearchLab (name, department) ── facultyAdvisorId → Person.id
Asset (category, department, totalStock, availableStock, status, checkoutPeriodDays?, creditTotal?, creditBalance?, retiredAt?)
Ticket (status, priority, projectName, requesterSub, course | lab, reviewedBySub?, allocatedBySub?, timestamps)
  ├─ TicketItem (asset, quantity, creditAmount?, loanDays?, justification)
  ├─ TicketEvent (fromStatus → toStatus, actorSub, note, createdAt)
  └─ Allocation (ticketItem, asset, course | lab, quantity, creditAmount?, token [v1 ciphertext], status, allocatedBySub, returnedBySub?, dueAt?, returnedAt?)
AuditLog (sub, action, objectType, objectId, outcome, requestId, createdAt)   -- append-only (DB trigger)
```

The init migration adds `CHECK` constraints (no negative stock or credit, a ticket belongs to exactly one of course or lab). `20261201000000_secure_identity_audit` replaces the Person foreign keys by subs, drops the unique index on the (now ciphertext) token and adds the audit log with its trigger.

## Mock data (`mock-data/`)

`people.json`, `courses.json`, `labs.json`, `assets.json`, `tickets.json` as in PA2, plus `principals.json` (ready-made callers for `mock_issuer.py issue`). Course and lab ownership comes from `courses.json` / `labs.json`, never from token claims.

## Project layout

```
src/
  app.ts, server.ts         Express app (security headers, auth, rate limits), process entry point
  auth/                     config (key loading), jwt (verification), middleware, policy (roles and read scopes), principal
  routes/                   HTTP layer: validate, call a service, send JSON
  services/                 Business rules, allocation engine, serializers (explicit DTOs, key decryption)
  repositories/             Prisma data access with the caller's read scope inside the query
  validation/schemas.ts     Zod allowlist schemas
  lib/                      config, crypto, audit, errors, logger, rate limit, legacy key migration
  jobs/overdueJob.ts        Periodic overdue sweep
prisma/                     schema, migrations, seed, encrypt-legacy
mock-data/                  JSON seed data and sample principals
mock_issuer.py              Local token issuer (keygen / issue)
tests/                      Vitest + Supertest tests; tests/security holds the PA3 security suite
```

## Assumptions

See [SECURITY_NOTES.md](SECURITY_NOTES.md) for the security assumptions and known limitations. The functional assumptions of PA2 (asset pools, polymorphic kinds, overdue detection, all-or-nothing allocation, soft-delete of assets) still apply, with these changes: roles are `admin`, `faculty_instructor` and `student` (the PA2 IT director and administrator are both `admin`), identity comes only from the token, and overdue detection on reads starts a write only when something is actually overdue.
