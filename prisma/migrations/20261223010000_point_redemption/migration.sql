-- One cutover on the shared database, with both writers stopped. No historical
-- receipt becomes redeemable. No account balance, rule or past payment is reset.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout = '5s';

ALTER TABLE "LoyaltyRule" DROP CONSTRAINT "LoyaltyRule_kind_check",
  ADD CONSTRAINT "LoyaltyRule_kind_check"
    CHECK (kind IN ('BASE','GIFT','WEEKLY','DATED','RATE','LIMIT','PROMO','REDEEM','SUPER'));
ALTER TABLE "LoyaltySpend" ADD COLUMN "redeemedPaid" numeric(19,4),
  ADD CONSTRAINT "redemption_excludes_coupon" CHECK ("redeemedPaid" IS NULL OR
    (NOT coupon AND "redeemedPaid" BETWEEN 0 AND "eligiblePaid"));
ALTER TABLE gift_audit ADD COLUMN "receiverTransactionId" text UNIQUE, ADD COLUMN "payerAnonymous" boolean;

-- The paid amount for a base-only award differs from the spend counted
-- towards this Berlin day's threshold. Snapshot both at the posting. Later
-- refunds or changes to membership must not rewrite the original calculation.
CREATE OR REPLACE FUNCTION record_original_loyalty_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."recordedOwner":=NEW."dlmId";
  IF NEW.reason IN ('ORDER','GIFT','CATCH_UP','REVERSAL','DISCOUNT','REDEMPTION_ADJUSTMENT') THEN
    SELECT jsonb_build_object(
      'paid',coalesce(s."redeemedPaid",s."eligiblePaid")::text,'redeemed',s."redeemedPaid" IS NOT NULL,
      'coupon',s.coupon,'awarded',s.awarded::text,'reversed',s.reversed,
      'total',coalesce((SELECT sum(d."eligiblePaid") FROM "LoyaltySpend" d
          WHERE d."dlmId"=s."dlmId" AND d."sourceOwner"=s."sourceOwner" AND d."businessDay"=s."businessDay"
            AND d."weekendEligible" AND NOT d.reversed),0)::text
    ) INTO NEW."postingFacts" FROM "LoyaltySpend" s
    WHERE s."sourceKey"=NEW."sourceKey" AND s."dlmId"=NEW."dlmId";
  END IF;
  RETURN NEW;
END $$;

-- Seed only the two new series. The first effective instant is the cutover,
-- not the beginning of the month or the date an old order was placed.
INSERT INTO "LoyaltyRule"(series,kind,status,name,settings,"startsOn","effectiveAt","updatedAt")
SELECT series,kind,'PUBLISHED',name,settings::jsonb,
  (transaction_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text,transaction_timestamp(),transaction_timestamp()
FROM (VALUES
 ('REDEEM','REDEEM','日常积分抵扣','{"enabled":true,"rate":1000,"minimum":1000,"hours":24}'),
 ('SUPER_MONTHLY','SUPER','超级积分抵扣','{"monthly":true,"scope":"ALL","tiers":[[1000,"1"],[5000,"6"],[10000,"12"],[20000,"25"],[30000,"35"],[40000,"55"],[50000,"65"],[60000,"75"],[70000,"85"],[80000,"120"],[90000,"130"],[100000,"140"]]}')
) AS seed(series,kind,name,settings);

-- Non-midnight scheduled starts and ends are local to Berlin. The next
-- version only replaces its own series, never a separate campaign.
CREATE OR REPLACE VIEW loyalty_calendar AS
WITH versions AS (
  SELECT r.*,coalesce(r."effectiveAt",
    ("startsOn"::date + CASE WHEN kind='SUPER' THEN coalesce((settings->>'startTime')::time,time '00:00') ELSE time '00:00' END)
    AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC') AS lo,
    CASE WHEN kind='SUPER' AND settings ? 'endTime' THEN
      -- Resolve the selected minute before adding its duration. Berlin's
      -- repeated hour must not make 01:59 last sixty-one minutes.
      (("endsOn"::date+(settings->>'endTime')::time) AT TIME ZONE 'Europe/Berlin'
        + interval '1 minute') AT TIME ZONE 'UTC'
    END AS scheduled_end
  FROM "LoyaltyRule" r WHERE status='PUBLISHED'
), boundaries AS (
  SELECT v.*,lead(lo) OVER w AS following,lead("startsOn"::date) OVER w AS following_day
  FROM versions v WINDOW w AS (PARTITION BY series ORDER BY lo,id)
)
SELECT id,series,kind,status,name,settings,"startsOn","endsOn","stopBefore",revision,"basedOn","createdAt","updatedAt",
  least("endsOn"::date,"stopBefore"::date-1,following_day-1)::text AS "lastDay",
  "effectiveAt",lo AS "validFrom",
  least(following,scheduled_end,least("endsOn"::date+1,"stopBefore"::date)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC') AS "validUntil"
FROM boundaries;

-- Preserve the existing per-instant, immutable publication rules. SUPER
-- campaigns can be stopped at the next Berlin midnight just like PROMO.
CREATE OR REPLACE FUNCTION loyalty_protect_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR TG_TABLE_NAME='LoyaltyOperation' OR OLD.status IN ('CANCELLED','DELETED') THEN
    RAISE EXCEPTION 'loyalty_history_locked';
  END IF;
  IF OLD.status='PUBLISHED' AND (
    (to_jsonb(NEW)-ARRAY['status','revision','stopBefore','updatedAt']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','revision','stopBefore','updatedAt']) OR
    (NEW.status <> 'PUBLISHED' AND (NEW.status <> 'CANCELLED' OR
      (OLD."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text AND NOT
        (OLD.kind='SUPER' AND OLD."effectiveAt" IS NULL AND
         (OLD."startsOn"::date+coalesce((OLD.settings->>'startTime')::time,time '00:00'))
           AT TIME ZONE 'Europe/Berlin' > clock_timestamp()))))
    OR (NEW."stopBefore" IS DISTINCT FROM OLD."stopBefore" AND
      (OLD.kind NOT IN ('WEEKLY','DATED','PROMO','SUPER') OR OLD."stopBefore" IS NOT NULL
       OR NEW."stopBefore" IS NULL OR NEW."stopBefore" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text))
  ) THEN RAISE EXCEPTION 'loyalty_published_version_locked'; END IF;
  IF NEW.status='PUBLISHED' AND OLD.status='DRAFT' THEN
    IF NEW."effectiveAt" IS NOT NULL THEN
      -- The client can request immediate publication, but cannot backdate it.
      NEW."effectiveAt" := clock_timestamp() AT TIME ZONE 'UTC';
      IF NEW."startsOn" <> (NEW."effectiveAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin')::date::text THEN
        RAISE EXCEPTION 'loyalty_day_changed';
      END IF;
    ELSIF NEW."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text THEN
      RAISE EXCEPTION 'loyalty_past_date';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE "RedemptionWindow" (
  "sourceKey" text PRIMARY KEY REFERENCES "LoyaltySpend"("sourceKey") ON DELETE RESTRICT,
  "transactionId" text NOT NULL UNIQUE,
  "settledAt" timestamp(3) NOT NULL, "expiresAt" timestamp(3) NOT NULL,
  "baseRule" integer NOT NULL, settings jsonb NOT NULL, campaigns jsonb NOT NULL,
  CHECK ("expiresAt">"settledAt" AND jsonb_typeof(campaigns)='array')
);
CREATE TABLE "PointRedemption" (
  "sourceKey" text PRIMARY KEY REFERENCES "RedemptionWindow"("sourceKey") ON DELETE RESTRICT,
  "ownerAtPayment" text NOT NULL, "campaignId" integer, "refundTransactionId" text UNIQUE NOT NULL,
  gross numeric(19,4) NOT NULL, amount numeric(19,4) NOT NULL, payout numeric(19,4) NOT NULL,
  points numeric(19,4) NOT NULL, "rewardAdjustment" numeric(19,4) NOT NULL,
  "incomeDelta" numeric(19,4) NOT NULL, "bonusDelta" numeric(19,4) NOT NULL, "rechargeDelta" numeric(19,4) NOT NULL,
  "savedReferrals" numeric(19,4) NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "reversedAt" timestamp(3),
  CHECK (points>0 AND amount>0 AND amount<=gross AND "rewardAdjustment"<=0 AND payout>=0 AND "savedReferrals">=0),
  CHECK ("incomeDelta">=0 AND "bonusDelta">=0 AND "rechargeDelta">=0
    AND "incomeDelta"+"bonusDelta"+"rechargeDelta"=amount)
);
CREATE INDEX "PointRedemption_createdAt_sourceKey_idx" ON "PointRedemption"("createdAt","sourceKey");
CREATE INDEX "PointRedemption_reversedAt_idx" ON "PointRedemption"("reversedAt");

-- Reserve both referrals against the original cap without crediting wallets.
-- The immutable parties are DLM owners, never a recycled Discord login.
CREATE TABLE "ReferralHold" (
  id text PRIMARY KEY, "sourceKey" text NOT NULL, kind text NOT NULL CHECK(kind IN ('boss','worker')),
  "orderId" text NOT NULL, "inviterId" text NOT NULL, "inviteeId" text NOT NULL,
  "inviterDlmId" text NOT NULL, "inviteeDlmId" text NOT NULL,
  amount numeric(19,4) NOT NULL CHECK (amount>0),
  "dueAt" timestamp(3) NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','REDEEMED','REVERSED')),
  "paidAt" timestamp(3), "transactionId" text UNIQUE,
  UNIQUE ("sourceKey",kind),
  CHECK ((status='PAID') = ("paidAt" IS NOT NULL AND "transactionId" IS NOT NULL) OR status='REVERSED')
);
CREATE INDEX "ReferralHold_paidAt_idx" ON "ReferralHold"("paidAt");
CREATE INDEX "ReferralHold_status_dueAt_idx" ON "ReferralHold"(status,"dueAt");
CREATE INDEX "ReferralHold_inviteeDlmId_inviterDlmId_status_idx" ON "ReferralHold"("inviteeDlmId","inviterDlmId",status);

-- Snapshot all matching candidates, never stack their benefits. The winner
-- may differ by tier, so the decision is made for each quoted amount.
CREATE FUNCTION capture_redemption_window() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  key text; receipt text; started timestamp; paid_at timestamp; scope text;
  base loyalty_calendar%ROWTYPE; active jsonb; deadline timestamp;
BEGIN
  IF TG_TABLE_NAME='order_audit' THEN
    key:='order:'||NEW."orderId"; receipt:=NEW."hostIndividualTransactionId"; scope:='ORDER';
    SELECT o."createdAt",o."endedAt" INTO started,paid_at FROM "Order" o WHERE o.id=NEW."orderId";
  ELSE
    key:='gift:'||NEW.id; receipt:=NEW."individualTransactionId"; scope:='GIFT';
    paid_at:=NEW."createdAt"; started:=paid_at;
  END IF;
  IF receipt IS NULL OR paid_at IS NULL OR NOT EXISTS
    (SELECT 1 FROM "LoyaltySpend" WHERE "sourceKey"=key AND NOT reversed AND NOT coupon)
    THEN RETURN NEW; END IF;
  SELECT * INTO base FROM loyalty_calendar r WHERE r.kind='REDEEM' AND r."validFrom"<=paid_at
    AND (r."validUntil" IS NULL OR paid_at<r."validUntil");
  IF base.id IS NULL THEN RETURN NEW; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'tiers',r.settings->'tiers') ORDER BY r.id),'[]'::jsonb)
  INTO active FROM loyalty_calendar r
  WHERE r.kind='SUPER' AND (r.settings->>'scope' IN ('ALL',scope)) AND EXISTS (
    SELECT 1 FROM (VALUES (started),(paid_at)) AS t(moment)
    CROSS JOIN LATERAL (SELECT t.moment AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Berlin' AS wall) b
    WHERE r."validFrom"<=t.moment AND (r."validUntil" IS NULL OR t.moment<r."validUntil")
      AND (NOT (r.settings->>'monthly')::boolean OR date_trunc('month',b.wall)<>date_trunc('month',b.wall+interval '3 days'))
  );
  IF NOT (base.settings->>'enabled')::boolean AND active='[]'::jsonb THEN RETURN NEW; END IF;
  deadline:=paid_at+make_interval(hours=>(base.settings->>'hours')::integer);
  INSERT INTO "RedemptionWindow" VALUES (key,receipt,paid_at,deadline,base.id,base.settings,active);
  -- A longer admin window must never pay an inviter while redemption remains open.
  UPDATE "ReferralHold" SET "dueAt"=greatest("dueAt",deadline) WHERE "sourceKey"=key AND status='PENDING';
  RETURN NEW;
END $$;
CREATE TRIGGER order_redemption_window AFTER INSERT ON order_audit FOR EACH ROW EXECUTE FUNCTION capture_redemption_window();
CREATE TRIGGER gift_redemption_window AFTER INSERT ON gift_audit FOR EACH ROW EXECUTE FUNCTION capture_redemption_window();

-- Existing points are one opening lot per owner. Only post-cutover receipts
-- have redemption rights, so every opening point predates every eligible bill.
CREATE TABLE "PointLot" (
  id bigserial PRIMARY KEY, "dlmId" text NOT NULL, "sourceKey" text,
  "ledgerId" bigint UNIQUE REFERENCES "LoyaltyLedger"(id) ON DELETE RESTRICT,
  original numeric(19,4) NOT NULL CHECK(original>0),
  remaining numeric(19,4) NOT NULL CHECK(remaining>=0 AND remaining<=original)
);
CREATE INDEX "PointLot_dlmId_id_idx" ON "PointLot"("dlmId",id) WHERE remaining>0;
CREATE TABLE "PointAllocation" (
  "debitId" bigint NOT NULL REFERENCES "LoyaltyLedger"(id) ON DELETE RESTRICT,
  "lotId" bigint NOT NULL REFERENCES "PointLot"(id) ON DELETE RESTRICT,
  amount numeric(19,4) NOT NULL CHECK(amount>0),
  PRIMARY KEY ("debitId","lotId")
);
LOCK TABLE "DlmUser" IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO "PointLot"("dlmId",original,remaining)
SELECT "dlmId","loyaltyPoints","loyaltyPoints" FROM "DlmUser" WHERE "loyaltyPoints">0 ORDER BY "dlmId";

-- A wallet created with an initial credit does not fire an UPDATE trigger.
CREATE FUNCTION open_loyalty_lot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "PointLot"("dlmId",original,remaining) VALUES (NEW."dlmId",NEW."loyaltyPoints",NEW."loyaltyPoints");
  RETURN NEW;
END $$;
CREATE TRIGGER open_loyalty_lot AFTER INSERT ON "DlmUser" FOR EACH ROW WHEN (NEW."loyaltyPoints">0)
  EXECUTE FUNCTION open_loyalty_lot();

-- The single DLM wallet trigger already records every movement, including
-- shop, farm, manual edits and future earning sources. Never spend a receipt's
-- own awards on that receipt. Corrections first retire its outstanding awards.
CREATE FUNCTION allocate_loyalty_lots() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  needed numeric; take_amount numeric; lot record; original_debit bigint;
BEGIN
  needed:=greatest(NEW."balanceAfter",0)-greatest(NEW."balanceBefore",0);
  IF NEW.reason='REDEMPTION_REVERSAL' THEN
    SELECT id INTO STRICT original_debit FROM "LoyaltyLedger"
      WHERE reason='REDEMPTION' AND "sourceKey"=NEW."sourceKey" AND "dlmId"=NEW."dlmId" AND delta=-NEW.delta;
    -- Credit original batches, preserving their age and receipt exclusions.
    -- Any negative balance is repaid before points become spendable again.
    FOR lot IN SELECT l.id,a.amount FROM "PointAllocation" a JOIN "PointLot" l ON l.id=a."lotId"
      WHERE a."debitId"=original_debit AND l."dlmId"=NEW."dlmId" ORDER BY l.id DESC FOR UPDATE OF l
    LOOP
      EXIT WHEN needed=0;
      take_amount:=least(needed,lot.amount);
      UPDATE "PointLot" SET remaining=remaining+take_amount WHERE id=lot.id;
      needed:=needed-take_amount;
    END LOOP;
    IF needed<>0 THEN RAISE EXCEPTION 'redemption_restore_mismatch'; END IF;
  ELSIF needed>0 THEN
    INSERT INTO "PointLot"("dlmId","sourceKey","ledgerId",original,remaining)
    VALUES (NEW."dlmId",CASE WHEN NEW.reason IN ('ORDER','GIFT','CATCH_UP') THEN NEW."sourceKey" END,NEW.id,needed,needed);
  ELSIF needed<0 THEN
    needed:=-needed;
    FOR lot IN SELECT id,remaining FROM "PointLot" WHERE "dlmId"=NEW."dlmId" AND remaining>0
      AND (NEW.reason<>'REDEMPTION' OR "sourceKey" IS DISTINCT FROM NEW."sourceKey")
      ORDER BY CASE WHEN NEW.reason IN ('REDEMPTION_ADJUSTMENT','DISCOUNT','REVERSAL')
        AND "sourceKey"=NEW."sourceKey" THEN 0 ELSE 1 END,id FOR UPDATE
    LOOP
      take_amount:=least(needed,lot.remaining);
      UPDATE "PointLot" SET remaining=remaining-take_amount WHERE id=lot.id;
      INSERT INTO "PointAllocation" VALUES (NEW.id,lot.id,take_amount);
      needed:=needed-take_amount;
      EXIT WHEN needed=0;
    END LOOP;
    IF needed<>0 THEN RAISE EXCEPTION 'loyalty_lots_insufficient'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loyalty_lots AFTER INSERT ON "LoyaltyLedger"
  FOR EACH ROW EXECUTE FUNCTION allocate_loyalty_lots();

-- A merged negative wallet repays its debt out of the other wallet's oldest
-- lots. MERGE skips the ledger trigger because both histories already moved.
CREATE FUNCTION settle_merged_loyalty_lots() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  excess numeric; lot record;
BEGIN
  SELECT coalesce(sum(remaining),0)-greatest(NEW."loyaltyPoints",0) INTO excess
    FROM "PointLot" WHERE "dlmId"=NEW."dlmId" AND remaining>0;
  IF excess<0 THEN RAISE EXCEPTION 'merged_loyalty_lots_missing'; END IF;
  IF excess>0 THEN
    FOR lot IN SELECT id,remaining FROM "PointLot" WHERE "dlmId"=NEW."dlmId" AND remaining>0 ORDER BY id FOR UPDATE
    LOOP
      UPDATE "PointLot" SET remaining=greatest(0,remaining-excess) WHERE id=lot.id;
      excess:=excess-least(lot.remaining,excess);
      EXIT WHEN excess=0;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER settle_merged_loyalty_lots AFTER UPDATE OF "loyaltyPoints" ON "DlmUser"
  FOR EACH ROW WHEN (current_setting('dlm.loyalty_reason',true)='MERGE')
  EXECUTE FUNCTION settle_merged_loyalty_lots();

-- Keep the approved budget formula and its historic periods. A pending
-- referral is reserved at cost until paid or cancelled. A points refund
-- reduces paid and margin but is never classified as a voucher discount.
ALTER VIEW loyalty_finance RENAME TO loyalty_receipts;
CREATE VIEW loyalty_finance AS
SELECT f.owner,f.posted,f.source,f.paid-coalesce(r.amount,0) AS paid,f.discount,
  f.promotional-coalesce(r."bonusDelta",0) AS promotional,f.payout,
  f.referrals+h.boss+h.worker AS referrals,f.margin-coalesce(r.amount,0)-h.boss-h.worker AS margin,
  f.boss+h.boss AS boss,f.worker+h.worker AS worker,f.complete,f.issue
FROM loyalty_receipts f
LEFT JOIN "PointRedemption" r ON r."sourceKey"=f.source AND r."reversedAt" IS NULL
CROSS JOIN LATERAL (
 SELECT coalesce(sum(amount) FILTER (WHERE kind='boss'),0) AS boss,
        coalesce(sum(amount) FILTER (WHERE kind='worker'),0) AS worker
 FROM "ReferralHold" WHERE "sourceKey"=f.source AND status='PENDING'
) h;

COMMIT;
