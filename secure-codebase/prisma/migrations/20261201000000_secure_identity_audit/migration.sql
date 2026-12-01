-- PA3: actors become token subs (text), Allocation.token holds ciphertext, append-only audit log.

-- Ticket: requester / reviewer / allocator are token subs, not Person foreign keys.
ALTER TABLE "Ticket" ADD COLUMN "requesterSub" TEXT, ADD COLUMN "reviewedBySub" TEXT, ADD COLUMN "allocatedBySub" TEXT;
UPDATE "Ticket" SET "requesterSub" = "requesterId"::text,
                    "reviewedBySub" = "reviewedById"::text,
                    "allocatedBySub" = "allocatedById"::text;
ALTER TABLE "Ticket" ALTER COLUMN "requesterSub" SET NOT NULL;
ALTER TABLE "Ticket" DROP COLUMN "requesterId", DROP COLUMN "reviewedById", DROP COLUMN "allocatedById";
CREATE INDEX "Ticket_requesterSub_idx" ON "Ticket"("requesterSub");

-- TicketEvent actor.
ALTER TABLE "TicketEvent" ADD COLUMN "actorSub" TEXT;
UPDATE "TicketEvent" SET "actorSub" = "actorId"::text;
ALTER TABLE "TicketEvent" DROP COLUMN "actorId";

-- Allocation: actors, and the token is no longer unique (ciphertext carries a random nonce).
ALTER TABLE "Allocation" ADD COLUMN "allocatedBySub" TEXT, ADD COLUMN "returnedBySub" TEXT;
UPDATE "Allocation" SET "allocatedBySub" = "allocatedById"::text, "returnedBySub" = "returnedById"::text;
ALTER TABLE "Allocation" ALTER COLUMN "allocatedBySub" SET NOT NULL;
ALTER TABLE "Allocation" DROP COLUMN "allocatedById", DROP COLUMN "returnedById";
DROP INDEX "Allocation_token_key";
-- Existing plaintext tokens are encrypted by the application (key never enters SQL):
-- see src/lib/legacyTokens.ts, run at server start and by `npm run db:encrypt-legacy`.

-- Append-only audit log.
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sub" TEXT,
    "action" TEXT NOT NULL,
    "objectType" TEXT,
    "objectId" TEXT,
    "outcome" TEXT NOT NULL,
    "requestId" TEXT,
    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AuditLog_objectId_idx" ON "AuditLog"("objectId");
CREATE INDEX "AuditLog_sub_idx" ON "AuditLog"("sub");

CREATE FUNCTION "AuditLog_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AuditLog_no_update_delete"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "AuditLog_append_only"();
