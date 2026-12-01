# Resource Allocation & Help Desk Hub: secure codebase (PA3)

This backend service (Domain 2) distributes lab hardware, software license keys and cloud credit vouchers to courses and research labs. It also runs a help desk ticket pipeline and an allocation engine that operates separately from ticket review.

This is the PA2 functional baseline hardened for PA3: every endpoint except `/health` requires an RS256/ES256 bearer token, ticket and allocation access is checked per row, license keys are encrypted at rest, responses are minimized, errors are generic, state changes are audited in an append-only table, the API is rate limited and the container runs as a non-root user. See [Security](#security).

**Stack:** Node 24, TypeScript, Express 5, Prisma 7 (with `@prisma/adapter-pg`), PostgreSQL 17, Zod, Vitest and Supertest, Docker.

> **Generated code.** Claude Code generated this code from the PA2 prompt and hardened it from the PA3 prompt. Every source, test, SQL and container file starts with an architectural header (Stack / Tool / Prompt Summary / AI Contribution / Human Modifications / Human Verification Trail placeholder / Confidence). JSON files (mock data, `keys/jwks.json`, `package.json`, `tsconfig.json`) cannot hold comments. The same is true of `prisma/migrations/migration_lock.toml`, which Prisma generates and marks "do not edit". Caller identity comes **only** from the verified token: `actorId` and `requesterId` no longer exist in any request body or query.

---

## Run

### With Docker (app, database and mock data)

```bash
cd secure-codebase
cp .env.example .env                                     # then edit .env:
#   TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)      # required, 32 bytes base64, never commit it
#   POSTGRES_PASSWORD=...                                # any local value
docker compose up --build
curl localhost:3000/api/v1/health                        # {"status":"ok"}  (no token needed)
curl -H "Authorization: Bearer $TOKEN" localhost:3000/api/v1/assets
```

The app refuses to start (non-zero exit, `Startup aborted: …`) if `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ALGORITHMS` or `JWKS_PATH` is missing, if the JWKS file is missing, empty or contains private key material, if `JWT_ALGORITHMS` lists anything other than `RS256`/`ES256`, or if `TOKEN_ENCRYPTION_KEY` is missing, not base64 or not exactly 32 bytes. Compose itself refuses to start when `TOKEN_ENCRYPTION_KEY` or a `JWT_*` value is unset in `.env`.

Tokens are issued by the course's mock issuer (`iss=http://localhost:9000`, `aud=cs763-api`). The service verifies them against the public keys in `keys/jwks.json` (baked into the image); it never contacts the issuer.

Compose starts three services:

| Service | What it does |
|---|---|
| `db` | PostgreSQL 17, bound to `127.0.0.1:5432` |
| `migrate` | One-shot job: `prisma migrate deploy && prisma db seed`, then exits |
| `app` | The API on port `3000` (production-only runtime image, runs as the unprivileged `node` user, all capabilities dropped, `no-new-privileges`) |

The seed inserts only records whose id is not in the database yet. Restarting therefore never duplicates data or resets inventory. To start over from the original mock data, run `docker compose down -v && docker compose up --build`.

Upgrading a database seeded by the PA2 baseline: the PA3 migration adds the new columns and the masked previews; the seed (and the app at startup) then encrypts every allocation token that is still in cleartext, links people to their token subjects and backfills `Ticket.requesterSub`. Both steps are idempotent.

### Without Docker for the app

```bash
docker compose up -d db          # just the database
npm ci
npx prisma migrate deploy        # create the schema
npm run db:seed                  # load mock-data/ (needs TOKEN_ENCRYPTION_KEY in .env)
npm run dev                      # tsx watch on :3000
```

### Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Run with reload (tsx) |
| `npm run build` | Generate the Prisma client and compile to `dist/` |
| `npm start` | Run the compiled app |
| `npm test` | Vitest + Supertest integration tests (real database) |
| `npm run test:coverage` | Tests with V8 coverage (`coverage/lcov.info`) |
| `npm run lint` / `npm run typecheck` | ESLint / `tsc --noEmit` |
| `npm run db:migrate` | Create or apply a migration in development |
| `npm run db:deploy` | Apply migrations |
| `npm run db:seed` | Load `mock-data/*.json` (idempotent) |

## Test

```bash
docker compose up -d db   # tests need a running PostgreSQL
npm test
```

* Tests need `.env` with the `JWT_*`, `JWKS_PATH`, `TOKEN_ENCRYPTION_KEY` and `TEST_SIGNING_KEY_PATH` values, and the mock issuer's private key at `keys/private.pem` (git-ignored, provided by the course harness, never copied into an image). Tests **mint their own** valid RS256 tokens with that key (`tests/helpers/auth.ts`: `kid` from `keys/jwks.json`, `iss`, `aud`, `sub`, `iat`, `nbf`, `exp=iat+3600`, unique `jti`, `roles`, `scope`), so they never depend on a pre-generated token's expiry. Each test file mints distinct identities: two `faculty_instructor`s (course instructor and a second instructor for cross-user access), a lab advisor (`faculty_instructor`), two `admin`s (administrator and IT director) and a `student`.
* The tests run against the real database in `DATABASE_URL`, which is taken from `.env` locally or from the environment in CI. A Vitest global setup runs `prisma migrate deploy` first.
* Each test file creates its own people, course, lab and assets, tagged with a unique department name, and deletes them afterwards. The tests never rely on or change the seeded mock data, so `npm test` is safe to run against the compose database.
* Test files run one after another (`fileParallelism: false`) because they share a database.
* Suites:
  * `tests/auth.test.ts`: **rejection** of missing/malformed headers, expired (1 h and 2 min), missing `exp`, not-yet-valid, **wrong-audience**, wrong-issuer, **`alg:none`**, **HS256 key confusion**, foreign-key signature, unknown/missing `kid`, `jku` injection, tampered payload and every `reject` entry of `tests/fixtures/negative-tokens.json`; acceptance of freshly minted tokens; fail-fast configuration
  * `tests/authorization.test.ts`: **cross-user access** (a second `faculty_instructor` gets `404` reading, updating or deleting another's ticket; `403` for students and for non-admin transitions), caller-scoped listings, license-key reveal rules and response minimization
  * `tests/security-controls.test.ts`: AES-256-GCM round trip / tamper / wrong key / AAD binding, ciphertext-only storage, DB refusal of cleartext tokens, audit rows for state changes and reveals, DB refusal of audit UPDATE/DELETE/TRUNCATE, per-client and per-IP rate limits (`429`), generic errors
  * `tests/assets.test.ts`: asset CRUD (admin only) and search (any authenticated caller)
  * `tests/tickets.test.ts`: ticket submission, listing, edits, review and deletion as authenticated callers
  * `tests/allocation-flow.test.ts`: the full `pending → approved → allocated → closed` flow, device returns, all-or-nothing allocation, the voucher credit floor, concurrent allocate commands and overdue tracking (flagged by the scheduled sweep, not by reads)
  * `tests/health.test.ts`: health check without a token

## Security

### Where the controls live (file paths and line ranges)

**Asymmetric verification routine (requirements 1 and 2)**

| What | Location |
|---|---|
| Verification routine: Bearer parsing, `alg` allowlist (RS256/ES256; rejects `none`, HS256, PS256, …), required `kid`, refusal of `jku`/`jwk`/`x5u`/`x5c`, signature check against the local JWKS, `exp` (required) / `nbf` / `iss` / `aud`, `sub`/`roles` shape | `src/middleware/authenticate.ts` lines 51–93 (`verifyAccessToken`) |
| Middleware that runs it, puts `{sub, role, roles}` on `req.auth`, returns a generic `401` | `src/middleware/authenticate.ts` lines 95–110 (`createAuthenticator`) |
| Role mapping from the `roles` claim | `src/middleware/authenticate.ts` lines 39–43 (`roleFromClaims`) |
| Startup config: algorithm allowlist, JWKS loading and checks (no private members, RSA/EC only, `kid` required), fail fast | `src/lib/config.ts` lines 28–89 (`parseAlgorithms`, `loadJwks`, `loadAuthConfig`) |
| Mounting: `/health` before auth, everything else (including unknown paths) after | `src/app.ts` lines 36–48 |

**Row-level authorization checks (requirement 3)**

| What | Location |
|---|---|
| Ticket read scope (admin: all; faculty: own `requesterSub` and `pending`; student: none) | `src/services/access.ts` lines 41–45 (`readableTicketsWhere`) |
| Single-ticket check for read/update/delete | `src/services/access.ts` lines 48–66 (`canAccessTicket`, `assertTicketAccess`) |
| Allocation read scope (admin: all; faculty: courses they teach / labs they advise, from the local directory; student: none) | `src/services/access.ts` lines 79–87 (`readableAllocationsWhere`) |
| Who may see a decrypted license key | `src/services/access.ts` lines 94–102 (`canRevealToken`) |
| Role gates (`403`) | `src/services/access.ts` lines 27–29 (`requireRole`) |
| Applied on single-ticket read / update / delete | `src/services/ticketService.ts` lines 43–45 (`loadAccessibleTicket`), 150–154 (`getTicket`), 180–184 (`updateTicket`), 302–303 (`deleteTicket`) |
| Applied on ticket creation (faculty only, must teach the course / advise the lab) | `src/services/ticketService.ts` lines 93–105 |
| Applied on listings | `src/services/ticketService.ts` line 158 (`listTickets`) with `src/repositories/ticketRepository.ts` lines 50–51; `src/services/allocationService.ts` lines 187–209 (`listAllocations`) with `src/repositories/allocationRepository.ts` lines 30–31 |
| Admin-only allocate / asset create, update, retire / returns | `src/services/allocationService.ts` line 41; `src/services/assetService.ts` lines 93, 129, 193, 218 |
| Key reveal applied in serialization | `src/services/serializers.ts` lines 106–114 (`tokenFor`) |

### Authentication

* `Authorization: Bearer <JWT>` on every route except `GET /api/v1/health`.
* Accepted only if signed with `RS256` or `ES256` by a key in `JWKS_PATH` (matched by `kid`), with `exp` present and not passed, `nbf` not in the future (30 s clock tolerance), `iss = JWT_ISSUER` and `aud` containing `JWT_AUDIENCE`.
* Any failure returns `401 {"error":{"message":"Unauthorized"}}` with `WWW-Authenticate: Bearer realm="cs763-api"`. The reason (e.g. `alg_not_allowed`, `ERR_JWT_EXPIRED`) is logged server-side; the token itself is never logged.

### Roles and authorization

| Token `roles` claim | Role | Who |
|---|---|---|
| contains `admin` | `admin` | administrator, IT director |
| contains `faculty_instructor` | `faculty_instructor` | course instructor, research lab faculty advisor |
| anything else | `student` | any other authenticated user |

People in the local directory (`Person`, seeded from `mock-data/people.json`) are linked to token subjects by `Person.sub`. A state change that records a person (submit, review, allocate, return) requires the caller's `sub` to be in the directory (`403` otherwise). Course/lab membership always comes from the directory, never from token claims.

| Operation | admin | faculty_instructor | student |
|---|---|---|---|
| `GET /assets`, `GET /assets/{id}` | ✓ | ✓ | ✓ |
| `POST/PUT/DELETE /assets…`, `POST /assets/{id}/return` | ✓ | 403 | 403 |
| `POST /assets/tickets` | 403 | ✓ for a course they teach / lab they advise (else 403) | 403 |
| `GET /assets/tickets` | all rows | own `pending` tickets only | empty list |
| `GET/PUT/DELETE /assets/tickets/{id}` (contents) | ✓ | own ticket while `pending`; otherwise **404** | 403 |
| `PUT /assets/tickets/{id}` with `status` / `rejectionReason` (approve, reject, close) | ✓ | 403 | 403 |
| `POST /assets/tickets/{id}/allocate` | ✓ | 403 | 403 |
| `GET /assets/allocations` | all rows | allocations of courses they teach / labs they advise | empty list |

**403 vs 404 (stated as required):** a request the caller's **role** can never make returns **`403 Forbidden`**, checked before any lookup. A **record** the caller's role could access in principle but this caller may not (another faculty member's ticket, a ticket that is no longer pending, a course or lab they are not associated with) returns **`404 Not found`**, byte-for-byte the same response as a record that does not exist. Cross-user access to another caller's ticket is therefore always `404`.

### Sensitive field: `Allocation.token` (license key / voucher code / hardware token)

* Encrypted in the application before it is written (`src/lib/fieldCrypto.ts`): AES-256-GCM, a fresh 96-bit nonce per value, the 128-bit tag stored with the ciphertext (`enc:v1:<nonce>:<tag>:<ciphertext>`), the allocation id bound as additional authenticated data. The key is `TOKEN_ENCRYPTION_KEY` (base64, 32 bytes) from the environment only; `.env.example` holds a placeholder.
* A database `CHECK` refuses any new cleartext token. A non-secret masked preview (`LIC-****-7QX2`: kind prefix and last four characters) is stored next to it.
* Decrypted only to return it to a caller allowed to see it: an `admin`, or the requester of the ticket the allocation belongs to while the allocation is out. Returned allocations (back in the pool) are decrypted for `admin` only. Everyone else gets the masked preview and `tokenRevealed: false`. Every reveal is audited. There is no pre-loaded pool of unallocated keys in this service: keys are generated at allocation time, so "keys in the pool" means returned allocations.
* Asset search does not search key values.

### Response minimization, errors, audit, availability, container

* **Responses** are built from explicit field allow-lists (`src/services/serializers.ts`; no object spreads). People appear as `{id, name, email}` only to admins and to the person themself, otherwise `{name}`; roles and token subjects are never returned. Internal reviewer/allocator ids now appear only inside those person objects (`reviewedBy`, `allocatedBy`, `returnedBy`, `requester`).
* **Errors** carry only a fixed message per status: `400 Invalid request` / `Validation failed`, `401 Unauthorized`, `403 Forbidden`, `404 Not found`, `409 The request conflicts with the current state of the resource`, `413`, `429 Too many requests`, `500 Internal server error`. No `details`, no Prisma `meta`, no stack, no ids, names or field names. The full detail is logged server-side (`src/lib/errors.ts`).
* **Input validation:** every write body (POST/PUT/PATCH/DELETE) is parsed by a strict Zod schema (unknown fields rejected, types/formats/bounds enforced; DELETE accepts no body). Query strings and path params are strict too.
* **Audit trail:** `AuditEvent` gets one row per state change (ticket created/edited/transition/deleted/allocated, allocation created/returned/marked overdue, asset created/updated/retired) and per reveal of a decrypted key, with the actor's verified `sub` and role (`system:overdue-sweep` for the scheduled job). Rows have no foreign keys, so they outlive the records they describe. Database triggers refuse `UPDATE`, `DELETE` and `TRUNCATE` on `AuditEvent`, and `UPDATE`/direct `DELETE` on `TicketEvent`. There is no API to change or delete audit rows.
* **Availability:** rate limits per source IP before authentication (default 1000 requests/min) and per verified `sub` after it (default 300/min), configurable with `RATE_LIMIT_*`; excess requests get `429`. Read endpoints no longer run the overdue sweep or any write transaction: the sweep runs on a 1-minute timer (`src/jobs/overdueJob.ts`). The only write a read can cause is the single-statement, non-transactional insert that audits a key reveal.
* **Container:** the runtime stage runs as `USER node`; application files stay root-owned. Only `keys/jwks.json` (public) is copied; `keys/*.pem` and `.env` are excluded by `.dockerignore`.

---

## API

Base path: `/api/v1`. Requests and responses are JSON. Every request except `GET /health` needs `Authorization: Bearer <token>`. Errors have the form `{"error": {"message"}}` with a fixed message per status:

| Status | Meaning |
|---|---|
| `400` | Validation error, malformed JSON or unknown field |
| `401` | Missing or invalid token |
| `403` | The caller's role may not do this |
| `404` | Not found, or not accessible to this caller |
| `409` | Lifecycle or inventory conflict |
| `429` | Rate limit exceeded |

List endpoints return `{data, total, limit, offset, ...}` and accept `limit` (1–200, default 50) and `offset`. Comma-separated filters can also be repeated (`?status=a&status=b`).

The examples use the seeded mock-data ids. The id prefix tells you the record type: `1111…` people, `2222…` courses, `3333…` labs, `4444…` assets, `5555…` tickets.

```bash
B=http://localhost:3000/api/v1
# Tokens from the mock issuer. Seeded people and their subjects (mock-data/people.json):
#   skhan / cnoel (admin), jblake (IT director -> admin role),
#   epark, mhale, hweiss (instructors), praman, tortega, gliu (lab advisors) -> faculty_instructor
ADMIN="Authorization: Bearer $ADMIN_TOKEN"        # sub=skhan, roles=["admin"]
FACULTY="Authorization: Bearer $FACULTY_TOKEN"    # sub=praman, roles=["faculty_instructor"]
```

### Assets

**`POST /assets`** (admin) adds an inventory asset. `category` is one of `hardware`, `laptop`, `iot_node` (physical), `software_license` or `cloud_voucher`. Physical assets may set `checkoutPeriodDays` (default 14). Vouchers require `creditTotal`.

```bash
curl -X POST $B/assets -H "$ADMIN" -H 'content-type: application/json' -d '{
  "name": "Arduino Uno R4 Kit", "category": "iot_node", "department": "Electrical & Computer Engineering",
  "totalStock": 25, "checkoutPeriodDays": 30 }'

curl -X POST $B/assets -H "$ADMIN" -H 'content-type: application/json' -d '{
  "name": "Oracle Cloud Credits", "category": "cloud_voucher", "department": "Computer Science",
  "totalStock": 10, "creditTotal": 5000 }'
```

The response includes `kind` (`physical` / `license` / `voucher`), `status`, `totalStock`, `availableStock`, `creditTotal` and `creditBalance` (vouchers only), and `metrics`, which holds `allocatedUnits`, `utilizationPct`, `activeAllocations`, `overdueAllocations` and `creditUsed`.

**`GET /assets`** (any authenticated caller) searches the catalog. Retired assets are never listed. Filters can be combined:

| Param | Meaning |
|---|---|
| `category` | comma list of categories |
| `kind` | `physical`, `license` or `voucher` |
| `status` | comma list of `available`, `reserved`, `checkedout`, `overdue` |
| `department` | case-insensitive substring of the owning department or program |
| `available` | `true` (units in the pool) or `false` (pool empty) |
| `q` | text search in name and description |
| `courseId` / `labId` | assets the course or lab currently holds (active allocations) |

```bash
curl -H "$FACULTY" "$B/assets?department=electrical&available=true"
curl -H "$FACULTY" "$B/assets?category=laptop,hardware&status=available,reserved"
curl -H "$FACULTY" "$B/assets?labId=33333333-0000-4000-8000-000000000002"
```

**`GET /assets/{asset_id}`** (any caller), **`PUT /assets/{asset_id}`** and **`DELETE /assets/{asset_id}`** (admin) read, update and retire one asset.

```bash
curl -H "$FACULTY" $B/assets/44444444-0000-4000-8000-000000000001
curl -X PUT $B/assets/44444444-0000-4000-8000-000000000001 -H "$ADMIN" -H 'content-type: application/json' \
  -d '{"totalStock": 24, "description": "Refreshed fleet"}'
curl -X DELETE -H "$ADMIN" $B/assets/44444444-0000-4000-8000-000000000002     # 204
```

Rules for `PUT`:

* You can change `name`, `description`, `department`, `totalStock`, `checkoutPeriodDays` (physical assets) and `creditTotal` (vouchers).
* Changing `totalStock` shifts `availableStock` by the same delta. Changing `creditTotal` shifts `creditBalance` the same way. Either change is refused (`409`) if it would drop below what is already allocated.
* `category` cannot change.

`DELETE` soft-deletes the asset by setting `retiredAt`. It returns `409` while units are checked out or a pending or approved ticket requests the asset.

**`POST /assets/{asset_id}/return`** processes the return of a checked-out physical device. It closes the allocation (`status: returned`, `returnedAt`), puts its units back into the pool and returns the allocation (with check-out duration tracking) plus the updated asset. Admin only; the caller recorded as `returnedBy` is the token's subject.

```bash
# allocation 77777777-...-003: two Saleae analyzers, seeded as overdue
curl -X POST $B/assets/44444444-0000-4000-8000-000000000007/return -H "$ADMIN" -H 'content-type: application/json' \
  -d '{"allocationId": "77777777-0000-4000-8000-000000000003", "note": "Returned to ECE stockroom"}'
```

### Allocations

**`GET /assets/allocations`** lists resource allocations the caller may read (admin: all; faculty: their courses and labs; student: none): checked-out devices, license keys and voucher codes, with summary metrics over those rows. A `courseId`/`labId` the faculty caller is not associated with returns `404`. Filters:

| Param | Meaning |
|---|---|
| `courseId` / `labId` | the requesting group; the response also echoes it as `group` |
| `status` | `active` (default: `checkedout`, `overdue`, `issued`), `all`, or a comma list of those statuses plus `returned` |
| `category` | comma list of categories |
| `assetId`, `ticketId` | a single asset or ticket |

Each allocation includes `token` (license key `LIC-…`, voucher code `VCH-…` or hardware assignment token `HW-…`) and `tokenRevealed`. The decrypted value is returned only to an admin or to the ticket's requester (see [Security](#security)); everyone else gets the masked preview, e.g. `LIC-****-7QX2`. Physical allocations also carry `tracking`: `checkoutDurationHours`, `dueAt`, `isOverdue`, `overdueByHours`, `hoursRemaining` and `returnedLate`.

`metrics` covers the whole filtered set: `activeAllocations`, `checkedOutUnits`, `overdueUnits`, `returnedUnits`, `licenseKeysIssued`, `licenseSeatsIssued`, `voucherCodesIssued` and `voucherCreditIssued`.

```bash
curl -H "$ADMIN" "$B/assets/allocations?courseId=22222222-0000-4000-8000-000000000002"
curl -H "$ADMIN" "$B/assets/allocations?labId=33333333-0000-4000-8000-000000000002&category=hardware,iot_node"
curl -H "$FACULTY" "$B/assets/allocations?status=all"
```

### Tickets

**`POST /assets/tickets`** (faculty_instructor) submits a request. The requester is the caller: they must be the instructor of `courseId` or the faculty advisor of `labId` (give exactly one of the two). `items` holds 1–25 lines, each for a different asset:

| Item field | Applies to |
|---|---|
| `quantity` | all items (default 1) |
| `creditAmount` | required for vouchers, not allowed otherwise |
| `loanDays` | physical items only (defaults to the asset's `checkoutPeriodDays`) |
| `justification` | all items, optional |

`priority` is `low`, `normal` (default), `high` or `urgent`.

```bash
curl -X POST $B/assets/tickets -H "$FACULTY" -H 'content-type: application/json' -d '{
  "title": "Jetsons and AWS credit for the edge ML project",
  "projectName": "Edge Inference",
  "priority": "high",
  "labId": "33333333-0000-4000-8000-000000000001",
  "items": [
    { "assetId": "44444444-0000-4000-8000-000000000005", "quantity": 2, "loanDays": 21 },
    { "assetId": "44444444-0000-4000-8000-000000000011", "quantity": 1, "creditAmount": 750 },
    { "assetId": "44444444-0000-4000-8000-000000000009", "quantity": 3 }
  ] }'
```

**`GET /assets/tickets`** lists the requests the caller may read (admin: all; faculty: their own pending tickets; student: none). Without `status` it lists only active requests (`pending`, `approved`, `allocated`). Filters:

| Param | Meaning |
|---|---|
| `status` | comma list of statuses |
| `priority` | comma list of priorities |
| `courseId`, `labId` | the requesting group |
| `courseCode` and `section` | for example `CS763` and `A1` |
| `project` | substring of the project name or lab name |
| `category` | tickets with a line of that asset category |
| `assetId` | tickets with a line for that asset |

`metrics.byStatus` counts the matches per status.

```bash
curl -H "$ADMIN" "$B/assets/tickets?status=pending,approved"
curl -H "$ADMIN" "$B/assets/tickets?courseCode=CS763&section=A1&status=pending,approved,allocated,closed"
curl -H "$ADMIN" "$B/assets/tickets?category=cloud_voucher&project=genomics"
```

**`GET /assets/tickets/{ticket_id}`** returns the ticket with its items, `events` (the lifecycle history), `allocations` and `metrics`. Admins can read any ticket; a faculty requester can read their own ticket while it is `pending`; anyone else gets `404` (students `403`). The metrics are `itemCount`, `unitsRequested`, `creditRequested`, `unitsAllocated`, `creditAllocated`, `keysIssued`, `outstandingPhysicalUnits`, `unitsReturned`, `hoursToReview`, `hoursToAllocation`, `hoursOpen` and `eventCount`.

**`PUT /assets/tickets/{ticket_id}`** does two things:

* Edits contents (`title`, `description`, `projectName`, `priority`, `items`). This works only while the ticket is `pending`, for an admin or the faculty requester.
* Performs a review transition with `status` (plus optional `note`). Transitions are **admin-only** (`403` otherwise); the reviewer is the token's subject:

| From | To | Who | Notes |
|---|---|---|---|
| `pending` | `approved` | `admin` | Inventory is **not** changed; requested assets show `reserved` |
| `pending` / `approved` | `rejected` | `admin` | `rejectionReason` required |
| `allocated` / `rejected` | `closed` | `admin` | `allocated` tickets close only after all physical devices are returned |
| any | `allocated` | n/a | Refused (`409`); use the allocate command |

```bash
T=55555555-0000-4000-8000-000000000001      # seeded pending ticket of epark (CS763)
curl -X PUT $B/assets/tickets/$T -H "Authorization: Bearer $EPARK_TOKEN" -H 'content-type: application/json' -d '{"priority": "urgent"}'
curl -X PUT $B/assets/tickets/$T -H "$ADMIN" -H 'content-type: application/json' \
  -d '{"status": "approved", "note": "Approved for weeks 9-14"}'
```

**`DELETE /assets/tickets/{ticket_id}`** deletes a `pending` request (`204`), by an admin or the faculty requester. Reviewed tickets return `409` to admins (`404` to the requester) so the history stays intact; the deletion itself is recorded in `AuditEvent`.

**`POST /assets/tickets/{ticket_id}/allocate`** is the allocation engine and must be run by an `admin` (the body may hold an optional `note`). It works on an `approved` ticket. In **one database transaction** it:

1. claims the ticket (`approved → allocated`; a concurrent second call gets `409`)
2. atomically deducts each line from its pool, along with credit from the voucher balance
3. creates an allocation for each line, with a generated license key, voucher code or hardware token (encrypted before it is stored) and, for physical items, a due date
4. records the ticket event and one audit row per allocation

If any pool is short, the whole allocation is rolled back. The response is a generic `409` (the requested and available amounts are logged server-side), and the ticket stays `approved`.

```bash
curl -X POST $B/assets/tickets/$T/allocate -H "$ADMIN" -H 'content-type: application/json' \
  -d '{"note": "Collected at IT desk"}'
```

### Full flow (example)

1. Faculty token: `POST /assets/tickets`: the ticket is `pending`.
2. Admin token: `PUT /assets/tickets/{id}` with `{status: "approved"}`: the ticket is `approved` and stock is unchanged.
3. Admin token: `POST /assets/tickets/{id}/allocate`: the ticket is `allocated`, stock is deducted and keys are issued (the requester reads their keys via `GET /assets/allocations`).
4. Admin token: `POST /assets/{asset_id}/return` with `{allocationId}` for each physical line: units go back to the pool.
5. Admin token: `PUT /assets/tickets/{id}` with `{status: "closed"}`: the ticket is `closed`.

---

## Data model

```
Person (role: instructor | faculty_advisor | it_director | admin, sub = token subject)
Course (code, section, term, department) ── instructor → Person
ResearchLab (name, department) ── facultyAdvisor → Person
Asset (category, department, totalStock, availableStock, status,
       checkoutPeriodDays?, creditTotal?, creditBalance?, retiredAt?)
Ticket (status, priority, projectName, requester, requesterSub, course | lab, reviewer, allocator, timestamps)
  ├─ TicketItem (asset, quantity, creditAmount?, loanDays?, justification)
  ├─ TicketEvent (fromStatus → toStatus, actor, actorSub, note, createdAt)   -- lifecycle history, append-only
  └─ Allocation (ticketItem, asset, course | lab, quantity, creditAmount?, token (encrypted), tokenPreview,
                 status: checkedout | overdue | issued | returned, dueAt?, returnedAt?)
AuditEvent (actorSub, actorRole, action, entityType, entityId, details, createdAt)  -- append-only, no FKs
```

The PA3 migration (`prisma/migrations/20261130000000_pa3_security`) adds the token-subject columns, the masked preview, a `CHECK` that refuses cleartext tokens, the `AuditEvent` table and the append-only triggers. The initial migration (`prisma/migrations/20261116000000_init`) also adds `CHECK` constraints, so the database itself refuses a negative stock or credit balance, more available units than total stock, a non-positive line quantity, or a ticket tied to both or neither of a course and a lab.

## Mock data (`mock-data/`)

| File | Contents |
|---|---|
| `people.json` | 3 instructors, 3 faculty advisors, 1 IT director, 2 admins, each with the token subject (`sub`) that links them to the issuer |
| `courses.json` | CS763 A1, CS777 A1, EC544 A1, CS601 O1 (Fall 2026) |
| `labs.json` | Secure Systems Lab, IoT & Edge Computing Lab, Cloud Data Lab |
| `assets.json` | 13 assets: 2 laptop models, 2 IoT node types, 3 hardware items, 3 software licenses, 3 cloud voucher pools |
| `tickets.json` | 10 tickets: 2 pending, 2 approved, 1 rejected, 3 allocated (one with an overdue analyzer), 2 closed (one after allocation and return, one after rejection) |

Ticket timestamps are stored as "days ago" offsets and resolved when the seed runs, so the demo always shows a realistic timeline. One check-out is overdue in the demo. The mock license keys and voucher codes in `tickets.json` are demo values; the seed encrypts them before they reach the database.

## Project layout

```
src/
  app.ts, server.ts         Express app (rate limits, auth, routers), process entry point (fail-fast checks)
  middleware/               authenticate.ts (JWT/JWKS verification), rateLimit.ts
  routes/                   HTTP layer: parse/validate, call a service with the verified caller, send JSON
  services/                 Business rules: access.ts (authorization), audit.ts, lifecycle, allocation engine,
                            returns, metrics, serializers (allow-lists), legacyTokens.ts (one-off encryption)
  repositories/             Prisma data access: caller-scoped filters, atomic stock updates, status refresh
  validation/schemas.ts     Strict Zod schemas for bodies, params, queries
  lib/                      config, prisma client, errors, logger, fieldCrypto (AES-256-GCM), asset kinds
  jobs/overdueJob.ts        Scheduled overdue sweep (the only caller of the sweep)
prisma/                     schema, migrations, seed
keys/                       jwks.json, public.pem (public verification keys); private.pem is git-ignored, tests only
mock-data/                  JSON seed data
tests/                      Vitest + Supertest integration tests
```

---

## Assumptions

These are the interpretations chosen where the specification was ambiguous.

1. **Authentication (PA3).** Identity comes only from the verified bearer token (`sub`, `roles`). The PA2 body fields `requesterId` and `actorId` were removed from every schema and service. The directory `Person.role` column is kept as descriptive data but no longer used for authorization; the token's role is.
2. **Roles (PA3).**
   * Only a `faculty_instructor` who is the course's instructor or the lab's faculty advisor may submit a ticket for that group.
   * Only an `admin` (administrator or IT director) approves, rejects or closes tickets, executes allocations, manages assets and processes returns. Closing by the requester (allowed in PA2) is no longer possible, because a faculty member may act on a ticket only while it is pending.
   * "May read, update, or delete only tickets they submitted, and only while the ticket is pending" is applied to all three verbs: once reviewed, a ticket is no longer visible to its requester through the ticket endpoints. The requester still sees their allocations, including the decrypted keys, through `GET /assets/allocations`.
3. **Assets are pools, not individual serial-numbered units.** `totalStock` and `availableStock` count units: devices, license seats or voucher codes. A ticket line requests `quantity` units of one asset.
4. **Polymorphism by category.** `hardware`, `laptop` and `iot_node` are physical. They have a loan period, a due date, check-out duration tracking and returns. `software_license` issues one alphanumeric key per allocation line covering `quantity` seats; licenses are never returned. `cloud_voucher` pools have both a code count and a credit balance (`creditTotal` / `creditBalance`, 2-decimal currency). A voucher line's `creditAmount` is the total credit for that line and is deducted from the balance, which can never go below zero. That rule is enforced by an atomic conditional update and by a database `CHECK`.
5. **Asset status flag** is derived and kept in sync after every change. In order of precedence:
   * `overdue`: some unit is past its due date
   * `checkedout`: no units are left in the pool
   * `reserved`: an approved ticket is waiting for allocation of this asset
   * `available`: otherwise

   Allocations carry their own status: `checkedout`, `overdue`, `issued` (digital) or `returned`.
6. **Overdue detection** runs in a background sweep every minute (PA3: no longer on reads, so a GET never starts a write transaction). Between sweeps a check-out past its due date still shows `checkedout`, but `tracking.overdueByHours` is computed from `dueAt` on every read.
7. **"Multi-tiered requests"** means a ticket with several lines across asset kinds, plus a priority tier (`low` / `normal` / `high` / `urgent`).
8. **Approval does not reserve stock.** Inventory changes only through the allocate command, as the specification requires. If two approved tickets compete for the same units, the first to be allocated wins and the other gets `409` without any change to the database.
9. **Allocation is all-or-nothing per ticket.** Partial fulfilment is not supported.
10. **Closing.** An `allocated` ticket can be closed only after all of its physical devices are returned. `rejected` tickets can also be closed. The `approved → rejected` transition lets the IT director withdraw an approval before allocation.
11. **Deleting.** Assets are soft-deleted (retired) so ticket and allocation history stays intact. Tickets can be hard-deleted only while `pending`.
12. **"Department program"** filtering uses the asset's `department` field (case-insensitive substring). **"Project"** filtering matches the ticket's `projectName` or the lab name. **"Course section"** filtering uses `courseCode` and `section`.
13. **Ticket listing default.** "All active requests" means `pending`, `approved` and `allocated`. Pass `status` to see `rejected` or `closed` tickets.
14. **`GET /assets/allocations`** without `courseId` or `labId` returns every group the caller may read (all of them for an admin). With one, the response is scoped to that course or lab.
15. **Returns** name the allocation being returned (`allocationId`), because a pool can have several open check-outs. One return closes the whole allocation line.
16. **Logging metrics.** Every request produces one JSON log line on stdout, and lifecycle events (`ticket_submitted`, `ticket_transition`, `ticket_allocated`, `asset_returned`, …) are logged with durations and quantities and the actor's `sub`. Tokens, keys and decrypted values are never logged. Tests silence logs with `LOG_LEVEL=silent`.
17. The outdated root `spec.md` was ignored as instructed.
