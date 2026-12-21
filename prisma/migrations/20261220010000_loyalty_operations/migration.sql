-- Requires 20261219010000_loyalty_wallet. Apply once on the shared database.
-- This migration never replays opening balances or changes any voucher prices.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout='5s';

-- Existing open carts are re-quoted at their first checkout without a charge.
ALTER TABLE "PointShopCartItem" ADD COLUMN "availabilitySnapshot" text;

CREATE TABLE "LoyaltyRule" (
  id serial PRIMARY KEY, series text NOT NULL, kind text NOT NULL,
  status text NOT NULL DEFAULT 'DRAFT', name text NOT NULL, settings jsonb NOT NULL,
  "startsOn" text NOT NULL, "endsOn" text, "stopBefore" text, revision integer NOT NULL DEFAULT 1,
  "basedOn" integer, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" timestamp(3) NOT NULL,
  CHECK (kind IN ('BASE','GIFT','WEEKLY','DATED','RATE','LIMIT','PROMO')),
  CHECK (status IN ('DRAFT','PUBLISHED','CANCELLED','DELETED')),
  CHECK (status <> 'PUBLISHED' OR ("startsOn"::date::text="startsOn" AND
    ("endsOn" IS NULL OR ("endsOn"::date::text="endsOn" AND "endsOn">="startsOn")))),
  CHECK ("stopBefore" IS NULL OR "stopBefore"::date>"startsOn"::date),
  CHECK (jsonb_typeof(settings)='object'),
  CHECK (kind <> 'RATE' OR (series='RATE' AND "endsOn" IS NULL AND "stopBefore" IS NULL
         AND settings ? 'percent' AND (settings->>'percent')::numeric BETWEEN 0 AND 100))
);
CREATE INDEX "LoyaltyRule_status_kind_startsOn_idx" ON "LoyaltyRule"(status,kind,"startsOn");
CREATE INDEX "LoyaltyRule_series_startsOn_idx" ON "LoyaltyRule"(series,"startsOn");
CREATE UNIQUE INDEX loyalty_rule_published_start ON "LoyaltyRule"(series,"startsOn") WHERE status='PUBLISHED';
-- Replacing an existing series truncates its prior period, but cancelling a
-- future replacement always exposes the original schedule, without data loss.
CREATE VIEW loyalty_calendar AS
 SELECT r.*,least("endsOn"::date, "stopBefore"::date-1,
    lead("startsOn"::date) OVER(PARTITION BY series ORDER BY "startsOn")-1)::text AS "lastDay"
 FROM "LoyaltyRule" r WHERE status='PUBLISHED';

CREATE TABLE "LoyaltyOperation" (
  id text PRIMARY KEY, actor text NOT NULL, module text NOT NULL, action text NOT NULL, subject text NOT NULL,
  reason text NOT NULL, status text NOT NULL, fingerprint text NOT NULL, "before" jsonb, "after" jsonb,
  result jsonb NOT NULL, related text, corrects text UNIQUE,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "LoyaltyOperation_createdAt_id_idx" ON "LoyaltyOperation"("createdAt",id);
CREATE INDEX "LoyaltyOperation_module_action_createdAt_idx" ON "LoyaltyOperation"(module,action,"createdAt");
CREATE INDEX "LoyaltyOperation_subject_createdAt_idx" ON "LoyaltyOperation"(subject,"createdAt");

INSERT INTO "LoyaltyRule"(series,kind,status,name,settings,"startsOn","updatedAt") VALUES
('BASE','BASE','PUBLISHED','积分基础设置','{"base":2,"vip":[0,0,0,0,0,10,10,15,15,20,25,30,40]}','1970-01-01',now()),
('GIFT','GIFT','PUBLISHED','打赏积分','{"ordinary":1,"regular":20}','1970-01-01',now()),
('weekend','WEEKLY','PUBLISHED','每周重复','{"days":[5,6,7],"gate":"300","order":20,"special":25}','1970-01-01',now()),
('RATE','RATE','PUBLISHED','个人返利比例','{"percent":"15"}','1970-01-01',now());

CREATE FUNCTION loyalty_protect_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' OR TG_TABLE_NAME='LoyaltyOperation' OR OLD.status IN ('CANCELLED','DELETED') THEN
    RAISE EXCEPTION 'loyalty_history_locked';
  END IF;
  IF OLD.status='PUBLISHED' AND (
    (to_jsonb(NEW)-ARRAY['status','revision','stopBefore','updatedAt']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','revision','stopBefore','updatedAt']) OR
    (NEW.status <> 'PUBLISHED' AND (NEW.status <> 'CANCELLED' OR OLD."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text))
    OR (NEW."stopBefore" IS DISTINCT FROM OLD."stopBefore" AND
      (OLD.kind NOT IN ('WEEKLY','DATED','PROMO') OR OLD."stopBefore" IS NOT NULL
       OR NEW."stopBefore" IS NULL OR NEW."stopBefore" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text))
  ) THEN RAISE EXCEPTION 'loyalty_published_version_locked'; END IF;
  IF NEW.status='PUBLISHED' AND OLD.status='DRAFT' AND NEW."startsOn" <= (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text
    THEN RAISE EXCEPTION 'loyalty_past_date'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER loyalty_rule_history BEFORE UPDATE OR DELETE ON "LoyaltyRule" FOR EACH ROW EXECUTE FUNCTION loyalty_protect_history();
CREATE TRIGGER loyalty_action_history BEFORE UPDATE OR DELETE ON "LoyaltyOperation" FOR EACH ROW EXECUTE FUNCTION loyalty_protect_history();

ALTER TABLE "LoyaltySpend" ADD COLUMN policy jsonb, ADD COLUMN "vipLevel" integer,
  ADD COLUMN "initialPaid" decimal(19,4), ADD COLUMN "firstAward" decimal(19,4), ADD COLUMN "firstCatchUp" decimal(19,4);
-- All pre-existing awards were made by exactly the fixed policy below.
-- Do not infer the original VIP level or the original receipt from today's balance.
UPDATE "LoyaltySpend" SET policy=jsonb_build_object(
 'baseId',1,'giftId',2,'base',2,'ordinary',1,'regular',20,'eventId',
 CASE WHEN extract(isodow FROM "businessDay"::date)>=5 THEN 3 END,
 'gate','300','order',20,'special',25);
ALTER TABLE "LoyaltySpend" ALTER COLUMN policy SET NOT NULL;
CREATE INDEX "LoyaltySpend_businessDay_sourceOwner_idx" ON "LoyaltySpend"("businessDay","sourceOwner");
ALTER TABLE "LoyaltyLedger" ADD COLUMN "recordedOwner" text, ADD COLUMN "postingFacts" jsonb;
UPDATE "LoyaltyLedger" l SET "recordedOwner"=s."sourceOwner" FROM "LoyaltySpend" s WHERE l."sourceKey"=s."sourceKey";
CREATE FUNCTION record_original_loyalty_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."recordedOwner":=NEW."dlmId";
  -- Keep this posting's actual qualification state. The mutable entitlement
  -- can change later with a coupon, a refund, another order or a wallet merge.
  IF NEW.reason IN ('ORDER','GIFT','CATCH_UP','REVERSAL','DISCOUNT') THEN
    SELECT jsonb_build_object(
      'paid',s."eligiblePaid"::text,'coupon',s.coupon,'awarded',s.awarded::text,'reversed',s.reversed,
      'total',coalesce((SELECT sum(d."eligiblePaid") FROM "LoyaltySpend" d
          WHERE d."dlmId"=s."dlmId" AND d."sourceOwner"=s."sourceOwner" AND d."businessDay"=s."businessDay"
            AND d."weekendEligible" AND NOT d.reversed),0)::text
    ) INTO NEW."postingFacts" FROM "LoyaltySpend" s
    WHERE s."sourceKey"=NEW."sourceKey" AND s."dlmId"=NEW."dlmId";
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER original_loyalty_owner BEFORE INSERT ON "LoyaltyLedger" FOR EACH ROW EXECUTE FUNCTION record_original_loyalty_owner();
CREATE INDEX "LoyaltyLedger_createdAt_id_idx" ON "LoyaltyLedger"("createdAt",id);
CREATE INDEX "LoyaltyLedger_sourceKey_idx" ON "LoyaltyLedger"("sourceKey");

-- A null referral is zero only if there was no inviter. Never price an
-- incomplete audit from the member's *current* commission or referral rates.
CREATE VIEW loyalty_finance AS
WITH used_vouchers AS (
  SELECT "orderId","consumeAmount" AS amount FROM "Coupon" WHERE status='USED' AND "orderId" IS NOT NULL
  UNION ALL SELECT "consumeOrderId","consumeAmount" FROM "PointShopGrant" WHERE status='USED' AND "consumeOrderId" IS NOT NULL
  UNION ALL SELECT "consumeOrderId","consumeAmount" FROM "LotteryDraw" WHERE status='USED' AND "consumeOrderId" IS NOT NULL
), historic AS (
  SELECT "orderId",CASE WHEN count(*)=1 AND min(amount)>0 THEN min(amount) END AS amount
  FROM used_vouchers GROUP BY "orderId"
), receipts AS (
  -- Preserve the opening calculation's evidence and owner precedence. A
  -- missing payment is retained for review instead of deleting the audit.
  SELECT coalesce(t."fromDlmId",i."dlmId",a."hostDlmId") AS owner,a."createdAt" AS posted,
    'order:'||a."orderId" AS source,a.gross-coalesce(c.amount,h.amount,0) AS paid,
    coalesce(c.amount,h.amount,0) AS discount,a."hostFromBonus"-coalesce(c."bonusBalanceDelta",0) AS promotional,
    a."netAmount" AS payout,a."bossReferralInviterId",a."workerReferralInviterId",
    a."bossReferralAmount" AS boss,a."workerReferralAmount" AS worker,
    t."Transid" IS NOT NULL AND (c.amount IS NOT NULL OR h."orderId" IS NULL OR h.amount IS NOT NULL) AS original
  FROM order_audit a LEFT JOIN "Transaction" t ON t."Transid"=a."paymentTransactionId"
  LEFT JOIN "IndividualTransaction" i ON i."transactionId"=a."hostIndividualTransactionId"
  LEFT JOIN order_discount_audit c ON c."orderId"=a."orderId"
  LEFT JOIN historic h ON h."orderId"=a."orderId"
  WHERE NOT EXISTS (SELECT 1 FROM revert r WHERE r."originalTransactionId"='ORDER:'||a."orderId" AND r.status='SUCCESS')
  UNION ALL
  SELECT coalesce(t."fromDlmId",i."dlmId",a."giverDlmId"),a."createdAt",'gift:'||a.id,
    a.payable,a.gross-a.payable,a."giverFromBonus",a."netAmount",a."bossReferralInviterId",
    a."workerReferralInviterId",a."bossReferralAmount",a."workerReferralAmount",t."Transid" IS NOT NULL
  FROM gift_audit a LEFT JOIN "Transaction" t ON t."Transid"=a."paymentTransactionId"
  LEFT JOIN "IndividualTransaction" i ON i."transactionId"=a."individualTransactionId"
  WHERE NOT EXISTS (SELECT 1 FROM revert r WHERE r."originalTransactionId"=a."individualTransactionId" AND r.status='SUCCESS')
  UNION ALL
  -- A posting without its corresponding audit remains a valid points entry,
  -- but its cost and any additional allowance are unknown.
  SELECT s."dlmId",s."createdAt",s."sourceKey",NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,false
  FROM "LoyaltySpend" s WHERE NOT s.reversed AND (
    (s."sourceKey" LIKE 'order:%' AND NOT EXISTS (SELECT 1 FROM order_audit a WHERE a."orderId"=substr(s."sourceKey",7)))
    OR (s."sourceKey" LIKE 'gift:%' AND NOT EXISTS (SELECT 1 FROM gift_audit a WHERE a.id=substr(s."sourceKey",6)))
  )
), checked AS (
  SELECT *,CASE
    WHEN NOT original OR owner IS NULL THEN 'original'
    WHEN payout IS NULL OR payout<0 THEN 'payout'
    WHEN (boss IS NULL AND "bossReferralInviterId" IS NOT NULL) OR boss<0 THEN 'boss'
    WHEN (worker IS NULL AND "workerReferralInviterId" IS NOT NULL) OR worker<0 THEN 'worker'
    WHEN (paid>=0 AND discount>=0 AND promotional BETWEEN 0 AND paid) IS NOT TRUE THEN 'payment'
  END AS issue FROM receipts
)
SELECT owner,posted,source,paid,discount,promotional,payout::numeric(19,4) AS payout,
       coalesce(boss,0)+coalesce(worker,0) AS referrals,
       paid-payout-coalesce(boss,0)-coalesce(worker,0) AS margin,
       coalesce(boss,0) AS boss,coalesce(worker,0) AS worker,
       issue IS NULL AS complete,issue
FROM checked;

-- First group postings by their ORIGINAL rate window. Take the running
-- minimum of the two cumulative bases at each boundary, then price only the
-- change. This is intentionally not a per-transaction or per-month minimum.
CREATE FUNCTION loyalty_budget_periods(account_id text, omit_source text DEFAULT NULL)
RETURNS TABLE(version integer, "startsOn" text, percent numeric, paid numeric, promotional numeric,
  payout numeric, referrals numeric, discount numeric, positive numeric, cashback numeric, loss numeric,
  basis numeric, earned numeric, missing bigint) LANGUAGE sql STABLE AS $$
WITH rates AS (
  SELECT id,"startsOn",(settings->>'percent')::numeric AS rate,
         "startsOn"::date::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC' AS lo,
         ("lastDay"::date+1)::timestamp AT TIME ZONE 'Europe/Berlin' AT TIME ZONE 'UTC' AS hi
  FROM loyalty_calendar WHERE kind='RATE' AND "startsOn" <= (statement_timestamp() AT TIME ZONE 'Europe/Berlin')::date::text
), posts AS (
  SELECT a.posted,a.paid,a.promotional,a.payout,a.referrals,a.discount,greatest(0,a.margin) AS positive,
    CASE WHEN a.paid>0 THEN greatest(0,a.margin)*(a.paid-a.promotional)/a.paid ELSE 0 END AS eligible,
    greatest(0,-a.margin) AS loss,0::numeric AS cashback,a.complete AS ok
  FROM loyalty_finance a JOIN "LoyaltyProgram" p ON p.id=1 AND a.posted>=p."historyFrom"
  WHERE a.owner=account_id AND a.source IS DISTINCT FROM omit_source
  UNION ALL
  SELECT i."timeCreatedAt",0,0,0,0,0,0,0,0,greatest(0,i."balanceAfter"-i."balanceBefore"),true
  FROM "IndividualTransaction" i JOIN "LoyaltyProgram" p ON p.id=1 AND i."timeCreatedAt">=p."historyFrom"
  WHERE i."dlmId"=account_id AND i."typeOfTransaction"='充值返现'
), per_rate AS (
  SELECT r.id,r."startsOn",r.rate,
    coalesce(sum(p.paid) FILTER (WHERE p.ok),0) AS paid,
    coalesce(sum(p.promotional) FILTER (WHERE p.ok),0) AS promotional,
    coalesce(sum(p.payout) FILTER (WHERE p.ok),0) AS payout,
    coalesce(sum(p.referrals) FILTER (WHERE p.ok),0) AS referrals,
    coalesce(sum(p.discount) FILTER (WHERE p.ok),0) AS discount,
    coalesce(sum(p.positive) FILTER (WHERE p.ok),0) AS positive,
    coalesce(sum(p.eligible) FILTER (WHERE p.ok),0) AS eligible,
    coalesce(sum(p.loss) FILTER (WHERE p.ok),0) AS loss,
    coalesce(sum(p.cashback) FILTER (WHERE p.ok),0) AS cashback,
    count(*) FILTER (WHERE p.ok IS FALSE) AS missing
  FROM rates r LEFT JOIN posts p ON p.posted>=r.lo AND (r.hi IS NULL OR p.posted<r.hi)
  GROUP BY r.id,r."startsOn",r.rate
), running AS (
  SELECT *,least(sum(positive-cashback) OVER w,sum(eligible) OVER w) AS total_basis
  FROM per_rate WINDOW w AS (ORDER BY "startsOn")
), delta AS (
  SELECT *,total_basis-lag(total_basis,1,0::numeric) OVER (ORDER BY "startsOn") AS change FROM running
)
SELECT id,"startsOn",rate,paid,promotional,payout,referrals,discount,positive,cashback,loss,change,
       change*rate/100,missing
FROM delta ORDER BY "startsOn"
$$;

CREATE OR REPLACE FUNCTION personal_loyalty_budget(account_id text) RETURNS numeric LANGUAGE sql STABLE AS $$
SELECT trunc((SELECT sum(earned-loss) FROM loyalty_budget_periods(account_id)) -
   (SELECT coalesce(sum("subsidyHold"),0) FROM "PointShopGrant"
    WHERE "dlmId"=account_id AND "status"='ACTIVE' AND "deliveryStatus"='DELIVERED' AND "deliveryType"='COUPON'
    AND ("expiresAt" IS NULL OR "expiresAt">statement_timestamp() AT TIME ZONE 'UTC')),4)
$$;
COMMIT;
