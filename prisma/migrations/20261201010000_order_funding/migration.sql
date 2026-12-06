BEGIN;

ALTER TABLE "Order"
  ADD COLUMN "fundingCheckedAt" TIMESTAMP(3),
  ADD COLUMN "fundingStoppedAt" TIMESTAMP(3),
  ADD COLUMN "fundingEventCursor" BIGINT;

CREATE TABLE "OrderFundingBalanceEvent" (
  id BIGSERIAL PRIMARY KEY,
  "dlmId" TEXT,
  "legacyDiscordId" TEXT,
  "occurredAt" TIMESTAMP(3) NOT NULL,
  "balanceBefore" DECIMAL(19,4) NOT NULL,
  "balanceAfter" DECIMAL(19,4) NOT NULL,
  CHECK (("dlmId" IS NULL) <> ("legacyDiscordId" IS NULL))
);
CREATE INDEX "OrderFundingBalanceEvent_dlmId_occurredAt_id_idx"
  ON "OrderFundingBalanceEvent" ("dlmId", "occurredAt", id);
CREATE INDEX "OrderFundingBalanceEvent_legacyDiscordId_occurredAt_id_idx"
  ON "OrderFundingBalanceEvent" ("legacyDiscordId", "occurredAt", id);

-- Bound accounts spend from Member; unbound accounts spend from DlmUser.
-- Observing the authoritative row avoids treating mirror repairs as cash receipts.
CREATE FUNCTION public.record_order_funding_balance() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  payer TEXT;
  discord TEXT;
BEGIN
  discord := NEW."discordUserId";
  IF TG_TABLE_NAME = 'Member' THEN
    SELECT d."dlmId" INTO payer FROM "DlmUser" d WHERE d."discordUserId" = discord;
  ELSE
    IF discord IS NOT NULL AND EXISTS (SELECT 1 FROM "Member" m WHERE m."discordUserId" = discord) THEN
      RETURN NEW;
    END IF;
    payer := NEW."dlmId";
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Order" o WHERE o.status = 'RUNNING' AND
      (o."hostDlmId" = payer OR (o."hostDlmId" IS NULL AND o."hostId" = discord))
  ) THEN
    INSERT INTO "OrderFundingBalanceEvent" ("dlmId", "legacyDiscordId", "occurredAt", "balanceBefore", "balanceAfter")
    VALUES (payer, CASE WHEN payer IS NULL THEN discord END, CASE WHEN current_setting('app.order_funding_payer', true) = payer
              THEN current_setting('app.order_funding_at')::timestamptz AT TIME ZONE 'UTC'
              ELSE date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') END,
            OLD."totalBalance", NEW."totalBalance");
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER order_funding_balance_event
AFTER UPDATE ON "DlmUser"
FOR EACH ROW WHEN (OLD."totalBalance" IS DISTINCT FROM NEW."totalBalance")
EXECUTE FUNCTION public.record_order_funding_balance();
CREATE TRIGGER order_funding_balance_event
AFTER UPDATE ON "Member"
FOR EACH ROW WHEN (OLD."totalBalance" IS DISTINCT FROM NEW."totalBalance")
EXECUTE FUNCTION public.record_order_funding_balance();

-- Settlement and its signed receipt commit together. Reject a new order debit
-- below zero even from an older process. Historical receipts, incoming worker
-- income on a negative wallet, and administrative adjustments remain valid.
CREATE FUNCTION public.reject_unfunded_order_receipt() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'order_charge_exceeds_funded_balance' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER order_receipt_requires_funds
BEFORE INSERT ON "IndividualTransaction"
FOR EACH ROW WHEN (NEW."typeOfTransaction" = '点单' AND NEW."balanceAfter" < 0
                   AND NEW."balanceAfter" < NEW."balanceBefore")
EXECUTE FUNCTION public.reject_unfunded_order_receipt();
COMMIT;
