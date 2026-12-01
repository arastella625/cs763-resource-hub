-- Stack: TypeScript / Node 24 / Express 5 / Prisma 7 / PostgreSQL
-- Tool: Claude Code (claude-opus-5-5)
-- Prompt Summary: PA3 hardening — token subjects, encrypted allocation tokens with masked previews,
--                 append-only TicketEvent and AuditEvent (database-enforced)
-- AI Contribution: ~100% (generated; table/column DDL produced by `prisma migrate diff`, then extended by hand-written SQL below)
-- Human Modifications: none yet
-- Human Verification Trail: [placeholder: reviewer / date / what was checked]
-- Confidence: pending

-- ---------------------------------------------------------------------------
-- Identity: link people and tickets to verified token subjects
-- ---------------------------------------------------------------------------
ALTER TABLE "Person" ADD COLUMN "sub" TEXT;
CREATE UNIQUE INDEX "Person_sub_key" ON "Person"("sub");

-- Filled for new tickets from the verified token; legacy rows are backfilled by the seed.
ALTER TABLE "Ticket" ADD COLUMN "requesterSub" TEXT;
CREATE INDEX "Ticket_requesterSub_idx" ON "Ticket"("requesterSub");

ALTER TABLE "TicketEvent" ADD COLUMN "actorSub" TEXT;

-- ---------------------------------------------------------------------------
-- Sensitive field: Allocation.token (CWE-312)
-- ---------------------------------------------------------------------------
-- The masked preview is computed here from rows that are still in cleartext. The tokens
-- themselves are encrypted by the application (key from TOKEN_ENCRYPTION_KEY), which the
-- seed and the server startup both do before serving requests.
ALTER TABLE "Allocation" ADD COLUMN "tokenPreview" TEXT;
UPDATE "Allocation" SET "tokenPreview" = split_part("token", '-', 1) || '-****-' || right("token", 4)
  WHERE "token" NOT LIKE 'enc:v1:%';
UPDATE "Allocation" SET "tokenPreview" = '****' WHERE "tokenPreview" IS NULL;
ALTER TABLE "Allocation" ALTER COLUMN "tokenPreview" SET NOT NULL;

-- Every token written from now on must be ciphertext. NOT VALID: legacy rows are only
-- re-encrypted by the application (it holds the key), after which they satisfy it too.
ALTER TABLE "Allocation" ADD CONSTRAINT "Allocation_token_encrypted_check"
  CHECK ("token" LIKE 'enc:v1:%') NOT VALID;

-- ---------------------------------------------------------------------------
-- Audit trail (T1): append-only
-- ---------------------------------------------------------------------------
CREATE TABLE "AuditEvent" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorSub" TEXT NOT NULL,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "details" JSONB,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AuditEvent_entityType_entityId_idx" ON "AuditEvent"("entityType", "entityId");
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");
CREATE INDEX "AuditEvent_actorSub_idx" ON "AuditEvent"("actorSub");

CREATE FUNCTION audit_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditEvent is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "AuditEvent_no_update_delete" BEFORE UPDATE OR DELETE ON "AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();
CREATE TRIGGER "AuditEvent_no_truncate" BEFORE TRUNCATE ON "AuditEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_append_only();

-- TicketEvent: never updated. A row may disappear only through the ON DELETE CASCADE of its
-- ticket (pending tickets can be deleted); that deletion is itself recorded in AuditEvent.
CREATE FUNCTION ticket_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "Ticket" WHERE "id" = OLD."ticketId") THEN
      RETURN OLD;
    END IF;
  END IF;
  RAISE EXCEPTION 'TicketEvent is append-only (% refused)', TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "TicketEvent_no_update_delete" BEFORE UPDATE OR DELETE ON "TicketEvent"
  FOR EACH ROW EXECUTE FUNCTION ticket_event_append_only();
CREATE TRIGGER "TicketEvent_no_truncate" BEFORE TRUNCATE ON "TicketEvent"
  FOR EACH STATEMENT EXECUTE FUNCTION ticket_event_append_only();
